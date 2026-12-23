#!/usr/bin/env python3
"""Resident local Nemotron embedding worker.

The process loads the model once, announces readiness on stdout and serves
line-delimited JSON requests until its stdin closes or the parent stops it.
Request: {"id": "...", "input": "embedding-*.jsonl", "output": "*.f32"}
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

import numpy as np  # noqa: E402
import torch  # noqa: E402
import torch.nn.functional as F  # noqa: E402
from transformers import AutoModel, AutoTokenizer  # noqa: E402

MODEL_ID = "Nemotron-3-Embed-1B-BF16"
MODEL_DIM = 2048


def emit(value: dict) -> None:
    print(json.dumps(value, ensure_ascii=False), flush=True)


def embed_file(model, tokenizer, pad_id, dim, input_path: str, output_path: str,
               max_length: int, batch_size: int) -> int:
    items: list[tuple[str, str]] = []
    with open(input_path, "r", encoding="utf-8") as handle:
        for line_no, line in enumerate(handle, 1):
            if not line.strip():
                continue
            item = json.loads(line)
            text = item.get("text")
            if not isinstance(text, str) or not text.strip():
                raise ValueError(f"input line {line_no}: text is empty")
            items.append((str(item.get("id", len(items))), text.replace("\x00", "")))
    if not items:
        raise ValueError("no texts to embed")

    vectors = np.empty((len(items), dim), dtype=np.float32)
    # Sort a small tokenization group by character length to reduce padding.
    order = sorted(range(len(items)), key=lambda i: len(items[i][1]))
    group_size = max(32, batch_size * 16)
    for group_start in range(0, len(order), group_size):
        group = order[group_start:group_start + group_size]
        encoded = tokenizer(
            [items[i][1] for i in group], add_special_tokens=True,
            truncation=True, max_length=max_length, padding=False,
            return_attention_mask=False,
        )["input_ids"]
        rows = sorted(zip(group, encoded), key=lambda row: (len(row[1]), row[0]))
        for start in range(0, len(rows), batch_size):
            batch = rows[start:start + batch_size]
            width = max(len(seq) for _, seq in batch)
            input_ids = torch.full((len(batch), width), pad_id, dtype=torch.long)
            attention_mask = torch.zeros((len(batch), width), dtype=torch.long)
            for row, (_, seq) in enumerate(batch):
                if seq:
                    input_ids[row, :len(seq)] = torch.tensor(seq, dtype=torch.long)
                    attention_mask[row, :len(seq)] = 1
            input_ids = input_ids.to("cuda", non_blocking=True)
            attention_mask = attention_mask.to("cuda", non_blocking=True)
            with torch.inference_mode():
                hidden = model(input_ids=input_ids, attention_mask=attention_mask, use_cache=False).last_hidden_state
                mask = attention_mask.unsqueeze(-1).to(dtype=hidden.dtype)
                pooled = (hidden * mask).sum(dim=1) / mask.sum(dim=1).clamp_min(1)
                normalized = F.normalize(pooled.float(), p=2, dim=-1)
            values = normalized.to("cpu").numpy().astype(np.float32, copy=False)
            for row, (original_index, _) in enumerate(batch):
                vectors[original_index] = values[row]
            del input_ids, attention_mask, hidden, pooled, normalized, values
        del encoded, rows

    out_path = Path(output_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_name(out_path.name + f".tmp-{os.getpid()}")
    with open(tmp, "wb") as handle:
        handle.write(np.ascontiguousarray(vectors, dtype="<f4").tobytes())
    os.replace(tmp, out_path)
    return len(items)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--max-length", type=int, default=2048)
    parser.add_argument("--batch-size", type=int, default=2)
    args = parser.parse_args()
    started = time.time()
    max_length = max(32, int(args.max_length))
    batch_size = max(1, int(args.batch_size))
    model_dir = Path(args.model_dir)
    if not (model_dir / "config.json").is_file() or not (model_dir / "tokenizer.json").is_file() or not (model_dir / "model.safetensors").is_file():
        raise FileNotFoundError(f"Nemotron embedding model is incomplete: {model_dir}")
    if not torch.cuda.is_available():
        raise RuntimeError("Nemotron embedding service requires a CUDA GPU")
    tokenizer = AutoTokenizer.from_pretrained(str(model_dir), use_fast=True, trust_remote_code=True, local_files_only=True)
    tokenizer.padding_side = "right"
    pad_id = tokenizer.pad_token_id if tokenizer.pad_token_id is not None else tokenizer.eos_token_id
    if pad_id is None:
        pad_id = 0
    model = AutoModel.from_pretrained(str(model_dir), dtype=torch.bfloat16, trust_remote_code=True, local_files_only=True)
    model = model.to("cuda").eval()
    dim = int(model.config.hidden_size)
    if dim != MODEL_DIM:
        raise RuntimeError(f"unexpected Nemotron embedding dimension: {dim}")
    # Warm CUDA kernels once so the first query does not pay initialization.
    with torch.inference_mode():
        warm = torch.ones((1, 1), dtype=torch.long, device="cuda")
        model(input_ids=warm, attention_mask=warm, use_cache=False)
    torch.cuda.synchronize()
    emit({"type": "ready", "model_id": MODEL_ID, "dim": dim, "pid": os.getpid(), "load_ms": round((time.time() - started) * 1000)})

    for line in sys.stdin:
        if not line.strip():
            continue
        request_id = None
        request_started = time.time()
        try:
            request = json.loads(line)
            request_id = request.get("id")
            input_path = str(request["input"])
            output_path = str(request["output"])
            count = embed_file(model, tokenizer, pad_id, dim, input_path, output_path, max_length, batch_size)
            emit({"type": "result", "id": request_id, "ok": True, "count": count,
                  "dim": dim, "provider": "torch-cuda-bf16", "elapsed_ms": round((time.time() - request_started) * 1000)})
        except Exception as exc:
            emit({"type": "result", "id": request_id, "ok": False, "error": f"{type(exc).__name__}: {exc}"})


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"type": "fatal", "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False), flush=True)
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        sys.exit(1)
