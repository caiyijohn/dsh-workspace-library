#!/usr/bin/env python3
"""Local-only Qwen3-Embedding ONNX worker for dsh-workspace-library.

Reads JSONL ({"id": ..., "text": ...}), writes little-endian float32 vectors.
The model and tokenizer are read from the path passed by the plugin (normally
the copy in the workspace); nothing is sent over the network and the Cherry
Studio database is never opened.
"""
import argparse
import json
import os
from pathlib import Path
import sys
import time

HERE = Path(__file__).resolve().parent
DEPS = HERE.parent / ".pydeps"
DML_DEPS = HERE.parent / ".pydeps-dml"


def _requested_provider(argv):
    """Read --provider before importing onnxruntime, so the right runtime is loaded."""
    for index, token in enumerate(argv):
        if token == "--provider" and index + 1 < len(argv):
            return argv[index + 1].strip().lower()
        if token.startswith("--provider="):
            return token.split("=", 1)[1].strip().lower()
    return "cpu"


PROVIDER = _requested_provider(sys.argv[1:])
if DEPS.is_dir():
    sys.path.insert(0, str(DEPS))
if PROVIDER == "dml":
    # This separate folder is the optional DirectML distribution of ONNX
    # Runtime (a drop-in speedup on Windows GPUs). It must shadow the CPU
    # onnxruntime in .pydeps before the import below.
    if not DML_DEPS.is_dir():
        raise FileNotFoundError(
            "DirectML 嵌入运行时不存在：请把 onnxruntime-directml 安装到 "
            f"{DML_DEPS}，或把 embeddingProvider 设为 cpu。"
        )
    sys.path.insert(0, str(DML_DEPS))

import numpy as np  # noqa: E402
import onnxruntime as ort  # noqa: E402
from tokenizers import Tokenizer  # noqa: E402


def default_model_dir():
    appdata = os.environ.get("APPDATA") or os.environ.get("LOCALAPPDATA") or str(Path.home())
    return Path(appdata) / "CherryStudio" / "Runtime" / "models" / "qwen3-embedding" / "onnx-community" / "Qwen3-Embedding-0.6B-ONNX"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, help="JSONL with id/text objects")
    parser.add_argument("--output", required=True, help="raw little-endian float32 vectors")
    parser.add_argument("--model-dir", default=str(default_model_dir()))
    parser.add_argument("--max-length", type=int, default=768)
    parser.add_argument("--batch-size", type=int, default=4)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--provider", choices=["cpu", "dml"], default="cpu")
    args = parser.parse_args()

    started = time.time()
    model_dir = Path(args.model_dir)
    model_path = model_dir / "onnx" / "model_quantized.onnx"
    tokenizer_path = model_dir / "tokenizer.json"
    if not model_path.is_file() or not tokenizer_path.is_file():
        raise FileNotFoundError(f"本地 Qwen3-Embedding 模型不完整：{model_dir}")

    items = []
    with open(args.input, "r", encoding="utf-8") as handle:
        for line_no, line in enumerate(handle, 1):
            if not line.strip():
                continue
            item = json.loads(line)
            text = item.get("text")
            if not isinstance(text, str) or not text.strip():
                raise ValueError(f"input line {line_no}: text 不能为空")
            items.append((str(item.get("id", len(items))), text.replace("\x00", "")))
    if not items:
        raise ValueError("没有待嵌入的文本")

    tokenizer = Tokenizer.from_file(str(tokenizer_path))
    tokenizer.enable_truncation(max_length=max(32, args.max_length))
    # The Qwen3 tokenizer config uses <|endoftext|> as its pad token.
    pad_id = tokenizer.token_to_id("<|endoftext|>")
    if pad_id is None:
        pad_id = 0
    options = ort.SessionOptions()
    try:
        options.intra_op_num_threads = max(1, args.threads)
    except Exception:
        pass
    provider_name = "DmlExecutionProvider" if args.provider == "dml" else "CPUExecutionProvider"
    session = ort.InferenceSession(str(model_path), sess_options=options, providers=[provider_name])
    meta = session.get_modelmeta().custom_metadata_map or {}
    dim = session.get_outputs()[0].shape[-1]
    if not isinstance(dim, int):
        dim = 1024
    past_shapes = []
    for value in session.get_inputs():
        if value.name.startswith("past_key_values."):
            past_shapes.append((value.name, value.shape))

    vectors = np.empty((len(items), int(dim)), dtype=np.float32)
    batch_size = max(1, args.batch_size)
    # Tokenize and embed only a small working set at a time. A full-index run
    # can contain tens of thousands of chunks; tokenizing all of them upfront
    # made the Python/ONNX process grow to tens of gigabytes of committed
    # memory (and Windows grew its pagefile accordingly). The final matrix is
    # still written atomically, but peak memory now depends on one small group.
    ordered = sorted(range(len(items)), key=lambda i: len(items[i][1]))
    done = 0
    group_size = batch_size * 4
    for group_start in range(0, len(ordered), group_size):
        group = ordered[group_start:group_start + group_size]
        encodings = tokenizer.encode_batch([items[i][1] for i in group])
        lengths = [len(enc.ids) for enc in encodings]
        if any(n == 0 for n in lengths):
            raise ValueError("分词后存在空序列")
        records = sorted(zip(group, encodings, lengths), key=lambda record: record[2])
        for start in range(0, len(records), batch_size):
            batch = records[start:start + batch_size]
            indexes = [record[0] for record in batch]
            width = max(record[2] for record in batch)
            ids = np.full((len(indexes), width), pad_id, dtype=np.int64)
            mask = np.zeros_like(ids)
            for row, record in enumerate(batch):
                seq = record[1].ids
                ids[row, :len(seq)] = seq
                mask[row, :len(seq)] = 1
            position_ids = np.maximum(mask.cumsum(axis=1) - 1, 0).astype(np.int64)
            feed = {"input_ids": ids, "attention_mask": mask, "position_ids": position_ids}
            for name, shape in past_shapes:
                # The exported graph exposes an empty KV cache by default.
                static = [d if isinstance(d, int) else None for d in shape]
                static[0] = len(indexes)
                static[2] = 0
                filled = [d if d is not None else (128 if index == 3 else 1) for index, d in enumerate(static)]
                feed[name] = np.zeros(tuple(filled), dtype=np.float32)
            hidden = session.run(["last_hidden_state"], feed)[0]
            last_index = mask.sum(axis=1) - 1
            selected = hidden[np.arange(len(indexes)), last_index].astype(np.float32)
            norms = np.linalg.norm(selected, axis=1, keepdims=True)
            selected = selected / np.maximum(norms, 1e-12)
            for row, i in enumerate(indexes):
                vectors[i] = selected[row]
            done += len(indexes)
            if done % 32 == 0 or done == len(items):
                print(f"embedded {done}/{len(items)}", flush=True)
        # Drop Encoding objects for this small group before tokenizing the next.
        del encodings, lengths, records

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_name(out_path.name + f".tmp-{os.getpid()}")
    with open(tmp, "wb") as handle:
        handle.write(np.ascontiguousarray(vectors, dtype="<f4").tobytes())
    os.replace(tmp, out_path)
    result = {
        "ok": True,
        "count": len(items),
        "dim": int(dim),
        "model_id": Path(args.model_dir).name,
        "max_length": args.max_length,
        "elapsed_ms": round((time.time() - started) * 1000),
        "pipeline": meta.get("pipeline_tag", ""),
        "provider": args.provider,
    }
    print("RESULT " + json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # concise error for the Node parent
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        sys.exit(1)
