# -*- coding: utf-8 -*-
"""D2a：Hello-SimpleAI/chatgpt-detector-roberta-chinese（HC3 中文对照语料）

句级批推理（batch=64, max_len=256），段分 = 句概率按句长加权均值。
标签方向：config 写死 {0: Human, 1: ChatGPT}。
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import torch

from models_util import (
    ROOT,
    batch_iter,
    clear_cuda,
    device,
    materialize_scores,
    median_max,
    model_provenance,
    resolve,
    runtime_info,
    scoring_units,
    split_sentences,
)


class D2aScorer:
    name = "D2a"

    def __init__(self, cfg: dict):
        # 延迟到真实模型实例化时导入，纯规则/单元测试无需加载 transformers 栈。
        from transformers import AutoModelForSequenceClassification, AutoTokenizer

        self.cfg = cfg
        mcfg = cfg.get("models", {})
        self.max_len = int(mcfg.get("max_len", 256))
        self.bs = int(mcfg.get("batch_size", 64))
        self.temp = float(mcfg.get("d2a_temperature", 1.0))
        path = resolve("d2a", cfg)
        t0 = time.time()
        self.tok = AutoTokenizer.from_pretrained(path)
        self.model = (
            AutoModelForSequenceClassification.from_pretrained(path, torch_dtype=torch.float16)
            .to(device())
            .eval()
        )
        self.load_seconds = round(time.time() - t0, 2)
        self.model_info = model_provenance(path, self.model)

    @torch.inference_mode()
    def score_sentences(self, sents: list[str]) -> tuple[list[float], list[float]]:
        probs_out: list[float] = []
        margins: list[float] = []
        dev = device()
        for chunk in batch_iter(sents, self.bs):
            enc = self.tok(
                chunk, padding=True, truncation=True, max_length=self.max_len, return_tensors="pt"
            ).to(dev)
            logits = self.model(**enc).logits.float()
            probs = torch.softmax(logits / self.temp, dim=-1)[:, 1]
            probs_out.extend(probs.cpu().tolist())
            margins.extend((logits[:, 1] - logits[:, 0]).cpu().tolist())
        return probs_out, margins

    def score_paragraph(self, text: str) -> dict:
        sents = split_sentences(text)
        if not sents:
            return {"score_0_1": 0.0, "margin": 0.0, "per_sentence": [], "top_sentences": []}
        probs, margins = self.score_sentences(sents)
        weights = [len(s) for s in sents]
        total = sum(weights)
        score = sum(p * w for p, w in zip(probs, weights)) / total
        margin = sum(m * w for m, w in zip(margins, weights)) / total
        pairs = sorted(zip(sents, probs), key=lambda x: -x[1])
        return {
            "score_0_1": round(score, 4),
            "margin": round(margin, 4),
            "n_sentences": len(sents),
            "per_sentence": [{"text": s, "p": round(p, 4)} for s, p in zip(sents, probs)],
            "top_sentences": [{"text": s, "p": round(p, 4)} for s, p in pairs[:3]],
        }

    def score_unit(self, unit: dict) -> dict:
        """消费 prep 的 600/100 字符窗口，并按规定聚合段分。"""
        windows = [self.score_paragraph(unit["text"][a:b]) for a, b in unit["windows"]]
        if len(windows) == 1:
            return windows[0]
        by_text = {}
        for window in windows:
            for sentence in window["per_sentence"]:
                old = by_text.get(sentence["text"])
                if old is None or sentence["p"] > old["p"]:
                    by_text[sentence["text"]] = sentence
        sentences = list(by_text.values())
        top = sorted(sentences, key=lambda x: -x["p"])[:3]
        return {
            "score_0_1": round(median_max([w["score_0_1"] for w in windows]), 4),
            "margin": round(median_max([w["margin"] for w in windows]), 4),
            "n_sentences": len(sentences),
            "per_sentence": sentences,
            "top_sentences": top,
            "char_windows": len(windows),
            "window_scores": [w["score_0_1"] for w in windows],
            "window_aggregation": "(median+max)/2",
            "per_window": windows,
        }


def run(paras_doc: dict, cfg: dict, out_path: Path | None = None) -> dict:
    scorer = D2aScorer(cfg)
    units = scoring_units(paras_doc)
    t0 = time.time()
    results = [scorer.score_unit(unit) for unit in units]
    res = materialize_scores(units, results)
    elapsed = round(time.time() - t0, 2)
    meta = {
        "engine": "D2a",
        "model": "Hello-SimpleAI/chatgpt-detector-roberta-chinese",
        "labels": {"0": "Human", "1": "ChatGPT"},
        "provenance": scorer.model_info,
        "model_info": scorer.model_info,
        "runtime": runtime_info(),
        "load_seconds": scorer.load_seconds,
        "infer_seconds": elapsed,
        "paragraphs": len(res),
        "scoring_units": len(units),
        "merged_paragraphs": sum(1 for v in res.values() if v["merged"]),
        "windowed_units": sum(1 for unit in units if len(unit["windows"]) > 1),
        "sentences": sum(v["n_sentences"] for v in res.values()),
        "scores": res,
    }
    if out_path:
        out_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    del scorer
    clear_cuda()
    return meta


def main():
    import yaml

    cfg = yaml.safe_load((ROOT / "00_config" / "sop.yaml").read_text(encoding="utf-8"))
    doc = json.loads((ROOT / "01_input" / "paras.json").read_text(encoding="utf-8"))
    meta = run(doc, cfg, ROOT / "03_report" / "d2a_scores.json")
    print(
        f"D2a {meta['paragraphs']} 段 / {meta['sentences']} 句 | 加载 {meta['load_seconds']}s | 推理 {meta['infer_seconds']}s"
    )
    ranked = sorted(meta["scores"].items(), key=lambda kv: -kv[1]["score_0_1"])
    for pid, s in ranked[:5]:
        print(f"  {pid}  p_ai={s['score_0_1']:.3f}")


if __name__ == "__main__":
    main()