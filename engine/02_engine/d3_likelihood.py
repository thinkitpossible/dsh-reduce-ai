# -*- coding: utf-8 -*-
"""D3 似然通道：Qwen3-0.6B-Base + 全量 PPL/GLTR + 可选采样曲率。

- token 窗长度为 ``d3_max_len``，步长为 ``max_len-overlap``；重叠区目标只计分一次。
- 长文本的段分由 600/100 字符窗按 median_max 聚合，顶层 PPL/GLTR 始终来自全文。
- ``curvature=true`` 时从各目标位置的条件分布实际采样，计算实验性条件概率曲率。
"""
from __future__ import annotations

import json
import math
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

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
)


class D3Scorer:
    name = "D3"

    def __init__(self, cfg: dict):
        self.cfg = cfg
        mcfg = cfg.get("models", {})
        # 新 key 优先；旧 max_len/window_overlap 仅在新 key 缺失时回退。
        self.max_len = int(mcfg.get("d3_max_len", mcfg.get("max_len", 512)))
        self.overlap = int(mcfg.get("d3_window_overlap", mcfg.get("window_overlap", 64)))
        self.stride = self.max_len - self.overlap
        self.curvature = bool(mcfg.get("curvature", False))
        self.curvature_samples = int(mcfg.get("curvature_samples", 10))
        self.curvature_seed = int(mcfg.get("curvature_seed", 20261128))
        if self.max_len <= 0 or not 0 <= self.overlap < self.max_len:
            raise ValueError("require d3_max_len > 0 and 0 <= d3_window_overlap < d3_max_len")
        if self.curvature_samples <= 0:
            raise ValueError("curvature_samples must be positive")
        path = resolve("d3", cfg)
        t0 = time.time()
        self.tok = AutoTokenizer.from_pretrained(path)
        self.model = (
            AutoModelForCausalLM.from_pretrained(path, torch_dtype=torch.bfloat16)
            .to(device())
            .eval()
        )
        self.load_seconds = round(time.time() - t0, 2)
        self.model_info = model_provenance(path, self.model)

    def _window_spans(self, n: int) -> list[tuple[int, int]]:
        if n <= 0:
            return []
        if n <= self.max_len:
            return [(0, n)]
        spans = []
        start = 0
        while start < n:
            end = min(start + self.max_len, n)
            spans.append((start, end))
            if end >= n:
                break
            start += self.stride
        return spans

    def _windows(self, ids: list[int]) -> list[list[int]]:
        """保留旧辅助接口，窗口内容不做截断外的二次改写。"""
        return [ids[a:b] for a, b in self._window_spans(len(ids))]

    @staticmethod
    def _empty_features() -> dict:
        return {
            "ppl": 0.0,
            "top10": 0.0,
            "top100": 0.0,
            "top1000": 0.0,
            "tail": 1.0,
            "tokens": 0,
            "windows": 0,
            "nll": 0.0,
            "window_details": [],
        }

    @staticmethod
    def _sigmoid(value: float) -> float:
        return 1.0 / (1.0 + math.exp(-max(-60.0, min(60.0, value))))

    def _curvature_output(self, total: float, sq_total: float, tokens: int, draws: int) -> dict:
        if tokens:
            mean = total / tokens
            variance = max(0.0, sq_total / tokens - mean * mean)
            z_score = mean / math.sqrt(variance + 1e-8)
            score = self._sigmoid(z_score)
        else:
            # 没有可预测目标时保持输出模式，但不伪造采样证据或正曲率。
            mean = variance = z_score = score = 0.0
        curvature = {
            "enabled": True,
            "method": "experimental_conditional_token_sampling",
            "samples": tokens,
            "samples_per_token": self.curvature_samples,
            "sample_draws": draws,
            "mean": round(mean, 6),
            "variance": round(variance, 6),
            "z_score": round(z_score, 6),
            "score": round(score, 6),
            "seed": self.curvature_seed,
        }
        return {
            "curvature": curvature,
            "curvature_samples": tokens,
            "curvature_sample_draws": draws,
            "curvature_mean": curvature["mean"],
            "curvature_variance": curvature["variance"],
            "curvature_score": curvature["score"],
        }

    @torch.inference_mode()
    def _features(self, text: str, include_curvature: bool | None = None) -> dict:
        """计算全文唯一目标的 PPL/GLTR，并可选执行真实 token 条件采样。

        每个输入位置都能预测下一个 token，因此完整窗口也保留最后一个 logits：
        它可对下一窗首 token 打分。这样即使 overlap=0，目标序列也没有缺口。
        ``target_start:target_end`` 均为全局半开区间，跨窗严格不重叠。
        """
        ids = self.tok(text, add_special_tokens=True)["input_ids"]
        sample_curvature = self.curvature if include_curvature is None else include_curvature
        if len(ids) < 2:
            result = self._empty_features()
            if sample_curvature:
                result.update(self._curvature_output(0.0, 0.0, 0, 0))
            return result
        spans = self._window_spans(len(ids))
        dev = device()
        generator = None
        if sample_curvature:
            generator = torch.Generator(device=dev)
            generator.manual_seed(self.curvature_seed)

        nll_sum = 0.0
        ntok = 0
        b10 = b100 = b1000 = 0
        next_target = 1  # token 0 没有文内前文，不计为条件似然目标。
        curvature_sum = 0.0
        curvature_sq_sum = 0.0
        curvature_tokens = 0
        curvature_draws = 0
        details = []

        for start, end in spans:
            w = ids[start:end]
            inp = torch.tensor([w], dtype=torch.long, device=dev)
            logits = self.model(inp).logits.float()[0]
            # 本窗可预测全局 start+1..end；此前窗口已经覆盖的目标跳过。
            lo = max(start + 1, next_target)
            hi = min(end, len(ids) - 1)
            if lo > hi:
                continue
            selected = logits[lo - 1 - start:hi - start]
            tgt = torch.tensor(ids[lo:hi + 1], dtype=torch.long, device=dev)
            lp = torch.log_softmax(selected, dim=-1)
            observed = lp.gather(-1, tgt.unsqueeze(-1)).squeeze(-1)
            nll = float(-observed.sum().item())
            nll_sum += nll
            target_logits = selected.gather(-1, tgt.unsqueeze(-1))
            rank = (selected > target_logits).sum(dim=-1) + 1
            count = int(rank.numel())
            ntok += count
            b10 += int((rank <= 10).sum().item())
            b100 += int((rank <= 100).sum().item())
            b1000 += int((rank <= 1000).sum().item())
            details.append({
                "token_start": start,
                "token_end": end,
                "target_start": lo,
                "target_end": hi + 1,
                "target_tokens": count,
                "nll": round(nll, 6),
            })
            next_target = max(next_target, hi + 1)

            if sample_curvature:
                # Fast-DetectGPT 风格的 Monte Carlo 条件分布对照：原 token 的
                # log p 减去同位置独立采样 token 的平均 log p。无需额外模型。
                probs = lp.exp()
                draws = torch.multinomial(
                    probs,
                    self.curvature_samples,
                    replacement=True,
                    generator=generator,
                )
                sampled_lp = lp.gather(-1, draws)
                contrasts = observed.unsqueeze(-1) - sampled_lp.mean(dim=-1)
                curvature_sum += float(contrasts.sum().item())
                curvature_sq_sum += float((contrasts * contrasts).sum().item())
                curvature_tokens += count
                curvature_draws += int(draws.numel())

        if not ntok:
            result = self._empty_features()
            result["windows"] = len(spans)
            return result
        ppl = math.exp(nll_sum / ntok)
        result = {
            "ppl": round(ppl, 3),
            "top10": round(b10 / ntok, 4),
            "top100": round(b100 / ntok, 4),
            "top1000": round(b1000 / ntok, 4),
            "tail": round(1 - b1000 / ntok, 4),
            "tokens": ntok,
            "windows": len(spans),
            "nll": round(nll_sum, 2),
            "window_details": details,
        }
        if sample_curvature:
            result.update(self._curvature_output(
                curvature_sum,
                curvature_sq_sum,
                curvature_tokens,
                curvature_draws,
            ))
        return result

    @staticmethod
    def _add_heuristic_score(features: dict) -> dict:
        # 临时映射（Step 0 标定会用 LogisticRegression 覆盖为 d3_score）。
        gltr = max(0.0, min(1.0, (features["top10"] - 0.35) / 0.30))
        ppl_score = max(0.0, min(1.0, (45 - features["ppl"]) / 30))
        score = 0.75 * gltr + 0.25 * ppl_score if features["tokens"] else 0.0
        features["score_0_1"] = round(score, 4)
        return features

    def _score_segment(self, text: str, include_curvature: bool = False) -> dict:
        return self._add_heuristic_score(self._features(text, include_curvature=include_curvature))

    def _score_text(self, text: str, spans=None) -> dict:
        spans = character_windows(text) if spans is None else spans
        spans = [(int(a), int(b)) for a, b in spans] or [(0, 0)]
        if len(spans) == 1:
            return self._score_segment(text, include_curvature=self.curvature)

        # 顶层 PPL/GLTR 必须按全文 token 去重统计；字符窗仅用于段分，
        # 不把重叠字符窗的局部 NLL 再拼成一个“全文”似然。
        result = self._features(text, include_curvature=self.curvature)
        windows = []
        for a, b in spans:
            window = self._score_segment(text[a:b], include_curvature=False)
            window["char_span"] = [a, b]
            windows.append(window)
        result.update({
            "score_0_1": round(median_max([w["score_0_1"] for w in windows]), 4),
            "char_windows": len(windows),
            "window_scores": [w["score_0_1"] for w in windows],
            "window_aggregation": "(median+max)/2",
            "per_window": windows,
        })
        return result

    def score_paragraph(self, text: str) -> dict:
        return self._score_text(text)

    def score_unit(self, unit: dict) -> dict:
        return self._score_text(unit["text"], unit["windows"])


def run(paras_doc: dict, cfg: dict, out_path: Path | None = None) -> dict:
    scorer = D3Scorer(cfg)
    units = scoring_units(paras_doc)
    t0 = time.time()
    results = [scorer.score_unit(unit) for unit in units]
    res = materialize_scores(units, results)
    elapsed = round(time.time() - t0, 2)
    meta = {
        "engine": "D3",
        "model": "Qwen/Qwen3-0.6B-Base",
        "dtype": "bfloat16",
        "curvature": scorer.curvature,
        "curvature_samples_per_token": scorer.curvature_samples if scorer.curvature else 0,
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
    meta = run(doc, cfg, root / "03_report" / "d3_scores.json")
    print(
        f"D3 {meta['paragraphs']} 段 | 加载 {meta['load_seconds']}s | 推理 {meta['infer_seconds']}s | curvature={meta['curvature']}"
    )
    ranked = sorted(meta["scores"].items(), key=lambda kv: -kv[1]["score_0_1"])
    for pid, s in ranked[:5]:
        print(f"  {pid}  score={s['score_0_1']:.3f} ppl={s['ppl']:.1f} top10={s['top10']:.2%}")


if __name__ == "__main__":
    main()
