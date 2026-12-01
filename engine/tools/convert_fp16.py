# -*- coding: utf-8 -*-
"""构建期 fp16 转换：D2a RoBERTa-zh / D2b BERT-zh（fp32 → fp16，磁盘减半）

产物：
  models/raw/d2a_roberta_fp16/   ← Hello-SimpleAI/chatgpt-detector-roberta-chinese
  models/raw/d2b_bert_fp16/      ← AnxForever/chinese-ai-detector-bert
"""
import os
import sys
import time
from pathlib import Path

import torch
from transformers import AutoModelForSequenceClassification, AutoTokenizer

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "models" / "raw"

JOBS = [
    (str(RAW / "d2a_roberta"), RAW / "d2a_roberta_fp16"),
    (str(RAW / "d2b_bert"), RAW / "d2b_bert_fp16"),
]


def size_mb(p: Path) -> float:
    return round(sum(f.stat().st_size for f in p.rglob("*") if f.is_file()) / 1024 / 1024, 1)


def main():
    for src, dst in JOBS:
        if dst.exists() and any(dst.glob("*.safetensors")):
            print(f"[skip] {dst.name} 已有 fp16 权重 ({size_mb(dst)} MB)")
            continue
        t0 = time.time()
        print(f"[load] {src}")
        tok = AutoTokenizer.from_pretrained(src)
        model = AutoModelForSequenceClassification.from_pretrained(src, torch_dtype=torch.float16)
        model = model.half()
        dst.mkdir(parents=True, exist_ok=True)
        model.save_pretrained(dst, safe_serialization=True)
        tok.save_pretrained(dst)
        print(f"[ok] {dst}  {size_mb(dst)} MB  {time.time() - t0:.1f}s")
    print("CONVERT DONE")


if __name__ == "__main__":
    main()