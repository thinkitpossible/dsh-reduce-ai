# -*- coding: utf-8 -*-
"""D2b：AnxForever/chinese-ai-detector-bert（2026 论文域 + 自带温度标定）

- ``max_len`` 包含每窗重新添加的 CLS/SEP；内容窗按 ``max_len-overlap`` 前进。
- token 窗重叠部分只在首次出现时长加权；长字符窗段分使用 median_max。
- probs = softmax(logits / 0.8165)，p_ai = probs[1]。
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import torch
from transformers import AutoModelForSequenceClassification, AutoTokenizer

import models_util
from models_util import (
    character_windows,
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


class D2bScorer:
    name = "D2b"

    def __init__(self, cfg: dict):
        self.cfg = cfg
        mcfg = cfg.get("models", {})
        self.max_len = int(mcfg.get("max_len", 256))
        self.overlap = int(mcfg.get("window_overlap", 64))
        self.stride = self.max_len - self.overlap
        self.temp = float(mcfg.get("d2b_temperature", 0.8165))
        self.bs = int(mcfg.get("batch_size", 64))
        if self.max_len <= 0 or not 0 <= self.overlap < self.max_len:
            raise ValueError("require max_len > 0 and 0 <= window_overlap < max_len")
        path = resolve("d2b", cfg)
        t0 = time.time()
        self.tok = AutoTokenizer.from_pretrained(path)
        self.special_tokens = int(self.tok.num_special_tokens_to_add(pair=False))
        if self.max_len <= self.special_tokens:
            raise ValueError("max_len must include special tokens and at least one content token")
        # 规定的 stride 大于内容容量会跳过内容；正常 256/64 配置不会进入此分支。
        if self.stride > self.max_len - self.special_tokens:
            raise ValueError("window_overlap must cover the per-window special-token overhead")
        self.model = (
            AutoModelForSequenceClassification.from_pretrained(path, torch_dtype=torch.float16)
            .to(device())
            .eval()
        )
        self.load_seconds = round(time.time() - t0, 2)
        self.id2label = {int(k): v for k, v in self.model.config.id2label.items()}
        self.model_info = model_provenance(path, self.model)

    def _p_ai(self, windows: list[list[int]]) -> tuple[list[float], list[int], list[float]]:
        out, lens, margins = [], [], []
        dev = device()
        with torch.inference_mode():
            for i in range(0, len(windows), self.bs):
                chunk = windows[i:i + self.bs]
                maxlen = max(len(w) for w in chunk)
                ids = torch.full((len(chunk), maxlen), self.tok.pad_token_id or 0, dtype=torch.long)
                att = torch.zeros_like(ids)
                for j, w in enumerate(chunk):
                    ids[j, :len(w)] = torch.tensor(w, dtype=torch.long)
                    att[j, : len(w)] = 1
                enc = {"input_ids": ids.to(dev), "attention_mask": att.to(dev)}
                logits = self.model(**enc).logits.float()
                probs = torch.softmax(logits / self.temp, dim=-1)[:, 1]
                out.extend(probs.cpu().tolist())
                lens.extend([len(w) for w in chunk])
                margins.extend((logits[:, 1] - logits[:, 0]).cpu().tolist())
        return out, lens, margins

    def _token_windows(self, ids: list[int]) -> list[dict]:
        """由纯内容 id 构造模型输入，并记录每窗首次贡献的内容区间。

        ``scored_start:scored_end`` 是半开区间；相邻窗的该区间不重叠，
        因而 CLS/SEP 与重叠内容都不会参与重复加权。
        """
        if not ids:
            return []
        capacity = self.max_len - self.special_tokens
        if capacity <= 0 or self.stride <= 0 or self.stride > capacity:
            raise ValueError("invalid max_len/overlap/special-token combination")
        windows = []
        start = 0
        covered = 0
        while start < len(ids):
            end = min(start + capacity, len(ids))
            model_ids = self.tok.build_inputs_with_special_tokens(ids[start:end])
            if len(model_ids) > self.max_len:
                raise ValueError("tokenizer added more special tokens than max_len allows")
            scored_start = max(start, covered)
            windows.append({
                "input_ids": model_ids,
                "token_start": start,
                "token_end": end,
                "scored_start": scored_start,
                "scored_end": end,
                "weight": max(0, end - scored_start),
            })
            covered = max(covered, end)
            if end >= len(ids):
                break
            start += self.stride
        return windows

    def _windows_for_ids(self, ids: list[int]) -> list[list[int]]:
        """保留旧辅助接口；输入为内容 id，输出为逐窗补全 special tokens 的 id。"""
        return [w["input_ids"] for w in self._token_windows(ids)]

    def _score_segment(self, text: str, with_sentences: bool = False) -> dict:
        ids = self.tok(text, add_special_tokens=False)["input_ids"]
        specs = self._token_windows(ids)
        ps, lens, margins = self._p_ai([w["input_ids"] for w in specs])
        weights = [w["weight"] for w in specs]
        total = sum(weights)
        score = sum(p * w for p, w in zip(ps, weights)) / total if total else 0.0
        margin = sum(m * w for m, w in zip(margins, weights)) / total if total else 0.0
        token_details = []
        for spec, p, margin_value, input_len in zip(specs, ps, margins, lens):
            token_details.append({
                "token_start": spec["token_start"],
                "token_end": spec["token_end"],
                "scored_start": spec["scored_start"],
                "scored_end": spec["scored_end"],
                "weight": spec["weight"],
                "input_length": input_len,
                "score_0_1": round(p, 6),
                "margin": round(margin_value, 6),
            })
        result = {
            "score_0_1": round(score, 4),
            "margin": round(margin, 4),
            "windows": len(specs),
            "temperature": self.temp,
            "token_windows": token_details,
        }
        if with_sentences:
            sent_scores = []
            for sentence in split_sentences(text):
                sent = self._score_text(sentence)
                sent_scores.append((sentence, sent["score_0_1"]))
            top = sorted(sent_scores, key=lambda x: -x[1])[:3]
            result.update({
                "n_sentences": len(sent_scores),
                "per_sentence": [{"text": s, "p": round(p, 4)} for s, p in sent_scores],
                "top_sentences": [{"text": s, "p": round(p, 4)} for s, p in top],
            })
        return result

    def _score_text(self, text: str, spans=None, with_sentences: bool = False) -> dict:
        spans = character_windows(text) if spans is None else spans
        spans = [(int(a), int(b)) for a, b in spans] or [(0, 0)]
        windows = []
        for a, b in spans:
            result = self._score_segment(text[a:b], with_sentences=with_sentences)
            result["char_span"] = [a, b]
            windows.append(result)
        if len(windows) == 1:
            return windows[0]

        result = {
            "score_0_1": round(median_max([w["score_0_1"] for w in windows]), 4),
            "margin": round(median_max([w["margin"] for w in windows]), 4),
            "windows": sum(w["windows"] for w in windows),
            "temperature": self.temp,
            "char_windows": len(windows),
            "window_scores": [w["score_0_1"] for w in windows],
            "window_aggregation": "(median+max)/2",
            "per_window": windows,
        }
        if with_sentences:
            # 字符窗按句优先且相互重叠；同一句只展示一次，保留最高分证据。
            by_text = {}
            for window in windows:
                for sentence in window["per_sentence"]:
                    old = by_text.get(sentence["text"])
                    if old is None or sentence["p"] > old["p"]:
                        by_text[sentence["text"]] = sentence
            sentences = list(by_text.values())
            result.update({
                "n_sentences": len(sentences),
                "per_sentence": sentences,
                "top_sentences": sorted(sentences, key=lambda x: -x["p"])[:3],
            })
        return result

    def score_text(self, text: str) -> tuple[float, int, float]:
        """保留旧三元组接口。"""
        result = self._score_text(text)
        return result["score_0_1"], result["windows"], result["margin"]

    def score_paragraph(self, text: str) -> dict:
        return self._score_text(text, with_sentences=True)

    def score_unit(self, unit: dict) -> dict:
        return self._score_text(unit["text"], unit["windows"], with_sentences=True)


def run(paras_doc: dict, cfg: dict, out_path: Path | None = None) -> dict:
    scorer = D2bScorer(cfg)
    units = scoring_units(paras_doc)
    t0 = time.time()
    results = [scorer.score_unit(unit) for unit in units]
    res = materialize_scores(units, results)
    elapsed = round(time.time() - t0, 2)
    meta = {
        "engine": "D2b",
        "model": "AnxForever/chinese-ai-detector-bert",
        "id2label": {str(k): v for k, v in scorer.id2label.items()},
        "temperature": scorer.temp,
        "provenance": scorer.model_info,
        "model_info": scorer.model_info,
        "runtime": runtime_info(),
        "load_seconds": scorer.load_seconds,
        "infer_seconds": elapsed,
        "paragraphs": len(res),
        "scoring_units": len(units),
        "merged_paragraphs": sum(1 for v in res.values() if v["merged"]),
        "windowed_units": sum(1 for unit in units if len(unit["windows"]) > 1),
        "windows_total": sum(v["windows"] for v in results),
        "scores": res,
    }
    if out_path:
        out_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    del scorer
    clear_cuda()
    return meta


def main():
    import yaml

    root = models_util.ROOT
    cfg = yaml.safe_load((root / "00_config" / "sop.yaml").read_text(encoding="utf-8"))
    doc = json.loads((root / "01_input" / "paras.json").read_text(encoding="utf-8"))
    meta = run(doc, cfg, root / "03_report" / "d2b_scores.json")
    print(
        f"D2b {meta['paragraphs']} 段 / 窗 {meta['windows_total']} 个 | 加载 {meta['load_seconds']}s | 推理 {meta['infer_seconds']}s | T={meta['temperature']}"
    )
    ranked = sorted(meta["scores"].items(), key=lambda kv: -kv[1]["score_0_1"])
    for pid, s in ranked[:5]:
        print(f"  {pid}  p_ai={s['score_0_1']:.3f}")


if __name__ == "__main__":
    main()
