#!/usr/bin/env python3
"""Official Qwen3-Reranker-0.6B scorer for dsh-workspace-library.

Input is JSON {"query": str, "documents": [{"id": str, "text": str}, ...]}.
Uses the same instruction, chat template, yes/no logits and left padding as
the frozen reranking benchmark.  Output is a JSON file with a score for every
input id.  Model and tokenizer are loaded from the workspace only.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import time

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

import torch  # noqa: E402
from transformers import AutoModelForCausalLM, AutoTokenizer  # noqa: E402

MODEL_ID = "Qwen3-Reranker-0.6B"
INSTRUCTION = "Given a web search query, retrieve relevant passages that answer the query"
SYSTEM_PROMPT = (
    "Judge whether the Document meets the requirements based on the Query and "
    'the Instruct provided. Note that the answer can only be "yes" or "no".'
)
PREFIX = f"<|im_start|>system\n{SYSTEM_PROMPT}<|im_end|>\n<|im_start|>user\n"
SUFFIX = "<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, help="JSON with query/documents")
    parser.add_argument("--output", required=True, help="JSON scores output")
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--max-length", type=int, default=4096)
    parser.add_argument("--batch-size", type=int, default=8)
    args = parser.parse_args()

    started = time.time()
    max_length = max(128, int(args.max_length))
    batch_size = max(1, int(args.batch_size))
    payload = json.loads(Path(args.input).read_text(encoding="utf-8"))
    query = payload.get("query")
    documents = payload.get("documents")
    if not isinstance(query, str) or not query.strip():
        raise ValueError("query is empty")
    if not isinstance(documents, list) or not documents:
        raise ValueError("documents is empty")
    model_dir = Path(args.model_dir)
    if not (model_dir / "model.safetensors").is_file() or not (model_dir / "config.json").is_file():
        raise FileNotFoundError(f"Qwen3 reranker model is incomplete: {model_dir}")
    if not torch.cuda.is_available():
        raise RuntimeError("Qwen3 reranker worker requires a CUDA GPU")

    tokenizer = AutoTokenizer.from_pretrained(str(model_dir), local_files_only=True, padding_side="left")
    prefix_ids = tokenizer.encode(PREFIX, add_special_tokens=False)
    suffix_ids = tokenizer.encode(SUFFIX, add_special_tokens=False)
    yes_id = tokenizer.convert_tokens_to_ids("yes")
    no_id = tokenizer.convert_tokens_to_ids("no")
    logit_cfg = json.loads((model_dir / "1_LogitScore" / "config.json").read_text(encoding="utf-8"))
    if yes_id != logit_cfg["true_token_id"] or no_id != logit_cfg["false_token_id"]:
        raise RuntimeError("tokenizer yes/no ids do not match the official 1_LogitScore config")
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token
    pad_id = tokenizer.pad_token_id
    content_limit = max_length - len(prefix_ids) - len(suffix_ids)
    if content_limit < 64:
        raise ValueError("max_length leaves too little room for document text")

    prepared = []
    for position, document in enumerate(documents):
        doc_id = str(document.get("id", position))
        text = document.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ValueError(f"document {doc_id}: text is empty")
        body = (
            f"<Instruct>: {INSTRUCTION}\n"
            f"<Query>: {query}\n"
            f"<Document>: {text.replace(chr(0), '')}"
        )
        body_ids = tokenizer.encode(body, add_special_tokens=False)
        truncated = len(body_ids) > content_limit
        ids = prefix_ids + body_ids[:content_limit] + suffix_ids
        prepared.append((position, doc_id, ids, truncated))

    model = AutoModelForCausalLM.from_pretrained(
        str(model_dir), local_files_only=True, torch_dtype=torch.bfloat16, attn_implementation="sdpa"
    )
    model = model.to("cuda").eval()
    scores = [None] * len(prepared)
    ordered = sorted(prepared, key=lambda row: (len(row[2]), row[0]))
    for start in range(0, len(ordered), batch_size):
        batch = ordered[start:start + batch_size]
        width = max(len(row[2]) for row in batch)
        input_ids = torch.full((len(batch), width), pad_id, dtype=torch.long, device="cuda")
        attention_mask = torch.zeros((len(batch), width), dtype=torch.long, device="cuda")
        for row, (_, _, ids, _) in enumerate(batch):
            input_ids[row, width - len(ids):] = torch.tensor(ids, dtype=torch.long, device="cuda")
            attention_mask[row, width - len(ids):] = 1
        with torch.inference_mode():
            logits = model(
                input_ids=input_ids, attention_mask=attention_mask, use_cache=False, logits_to_keep=1
            ).logits.squeeze(1)
            yes_logits = logits[:, yes_id].float()
            no_logits = logits[:, no_id].float()
            probabilities = torch.log_softmax(torch.stack([no_logits, yes_logits], dim=1), dim=1)[:, 1].exp()
            diffs = (yes_logits - no_logits).cpu().tolist()
            probs = probabilities.cpu().tolist()
        for row, (position, doc_id, _, truncated) in enumerate(batch):
            scores[position] = {
                "id": doc_id,
                "logit": float(diffs[row]),
                "prob": float(probs[row]),
                "truncated": bool(truncated),
            }
        del input_ids, attention_mask, logits, yes_logits, no_logits, probabilities
    if any(score is None for score in scores):
        raise RuntimeError("some candidate scores were not produced")

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_name(out_path.name + f".tmp-{os.getpid()}")
    result = {
        "ok": True,
        "scores": scores,
        "model_id": MODEL_ID,
        "max_length": max_length,
        "batch_size": batch_size,
        "truncated": sum(1 for score in scores if score["truncated"]),
        "elapsed_ms": round((time.time() - started) * 1000),
    }
    tmp.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, out_path)
    print("RESULT " + json.dumps({key: value for key, value in result.items() if key != "scores"}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        sys.exit(1)
