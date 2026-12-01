# -*- coding: utf-8 -*-
"""Step 1 融合 + 报告：三路四信号 → report_v0

融合口径（v3 §3）：
  d2        = w_a·d2a + w_b·d2b
  d2_disagree = |d2a − d2b|
  fused     = w1·d1' + w2·d2 + w3·d3
  disagree  = max(d1',d2a,d2b,d3) − min(...)
  band      = 人类 / 混合 / 疑似AI / 灰区
文档级三数：
  AI_char_ratio / top_risk / high_frac → 综合分
"""
from __future__ import annotations

import csv
import hashlib
import json
import math
import statistics
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_json(p: Path) -> dict:
    return json.loads(p.read_text(encoding="utf-8"))


def sigmoid(x: float) -> float:
    return 1 / (1 + math.exp(-x))


def pearson(xs: list[float], ys: list[float]) -> float:
    if len(xs) < 3:
        return 0.0
    mx, my = statistics.mean(xs), statistics.mean(ys)
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = math.sqrt(sum((x - mx) ** 2 for x in xs))
    dy = math.sqrt(sum((y - my) ** 2 for y in ys))
    return round(num / (dx * dy), 3) if dx and dy else 0.0


class Fuser:
    def __init__(self, cfg: dict, calib: dict | None):
        self.cfg = cfg
        self.calib = calib or {}
        w = cfg.get("weights", {})
        self.w1 = float(w.get("d1", 0.30))
        self.w2 = float(w.get("d2", 0.40))
        self.w3 = float(w.get("d3", 0.30))
        self.wa = float(w.get("d2a", 0.5))
        self.wb = float(w.get("d2b", 0.5))
        bands = cfg.get("bands", {})
        self.human_max = float(bands.get("human_max", 0.40))
        self.ai_min = float(bands.get("ai_min", 0.60))
        self.gray = float(bands.get("gray_disagree", 0.35))

        fu = self.calib.get("fusion", {})
        calibrated_bands = fu.get("bands", {})
        self.human_max = float(calibrated_bands.get("human_max", self.human_max))
        self.ai_min = float(calibrated_bands.get("ai_min", self.ai_min))
        self.gray = float(calibrated_bands.get("gray_disagree", self.gray))
        if fu.get("weights"):
            self.w1 = float(fu["weights"].get("d1", self.w1))
            self.w2 = float(fu["weights"].get("d2", self.w2))
            self.w3 = float(fu["weights"].get("d3", self.w3))
        self.fusion_logit = fu.get("logistic")
        self.d2_weights = self.calib.get("d2_weights", {})

    # ---- 单通道映射 ----
    def map_d1(self, raw: float) -> float:
        m = self.calib.get("engines", {}).get("d1", {}).get("map")
        if not m:
            return round(min(1.0, max(0.0, raw / 100)), 4)
        if m["kind"] == "logistic":
            a = m["coef"][0] if "coef" in m else m["a"]
            b = m["intercept"] if "intercept" in m else m["b"]
            return round(sigmoid(a * raw + b), 4)
        if m["kind"] == "linear":
            return round(min(1.0, max(0.0, m["a"] * raw + m["b"])), 4)
        return round(min(1.0, max(0.0, raw / 100)), 4)

    def map_d3(self, feat: dict) -> float:
        m = self.calib.get("engines", {}).get("d3", {}).get("map")
        if not m or m.get("kind") != "logistic":
            return float(feat.get("score_0_1", 0.0))
        coefs = m["coef"]
        x = [feat["top10"], feat["top100"], math.log(max(feat["ppl"], 1e-3))]
        if len(coefs) == 4:
            x.append(float(feat.get("curvature_score", feat.get("curvature", 0.0))))
        z = sum(c * v for c, v in zip(coefs, x)) + m["intercept"]
        return round(sigmoid(z), 4)

    def fuse_one(self, pid: str, d1: dict, d2a: dict, d2b: dict, d3: dict) -> dict:
        d1p = self.map_d1(d1["score_0_100"])
        a = float(d2a["score_0_1"])
        b = float(d2b["score_0_1"])
        wa = float(self.d2_weights.get("d2a", self.wa))
        wb = float(self.d2_weights.get("d2b", self.wb))
        s = wa + wb
        d2 = (wa * a + wb * b) / s
        d3s = self.map_d3(d3)
        if self.fusion_logit:
            co = self.fusion_logit["coef"]
            z = co[0] * d1p + co[1] * d2 + co[2] * d3s + self.fusion_logit["intercept"]
            fused = sigmoid(z)
        else:
            fused = self.w1 * d1p + self.w2 * d2 + self.w3 * d3s
        disagree = max(d1p, a, b, d3s) - min(d1p, a, b, d3s)
        if disagree > self.gray:
            band = "灰区"
        elif fused > self.ai_min:
            band = "疑似AI"
        elif fused > self.human_max:
            band = "混合"
        else:
            band = "人类"
        hit = d1["hits"][0]["evidence"] if d1["hits"] else ""
        return {
            "para_id": pid,
            "d1_raw": d1["score_0_100"],
            "d1": round(d1p, 4),
            "d2a": round(a, 4),
            "d2b": round(b, 4),
            "d2": round(d2, 4),
            "d2_disagree": round(abs(a - b), 4),
            "d3": round(d3s, 4),
            "d3_ppl": d3["ppl"],
            "d3_top10": d3["top10"],
            "fused": round(fused, 4),
            "disagree": round(disagree, 4),
            "band": band,
            "primary_hit": hit,
            "d1_hits": d1["hits"],
            "top_sentences": (d2b.get("top_sentences") or d2a.get("top_sentences") or [])[:3],
        }


def _judge_allowed_ids(doc: dict, scope_cfg: dict | None) -> set[str] | None:
    """按配置把“非正文”排除出 AI 率判分范围（封面/声明/摘要/目录/参考文献/致谢）。

    ``body_start`` 之前、``body_end`` 之后（含该标题起）的段一律不计入判分；
    未配置时返回 None，等价于旧的“全段落口径”。

    配置里的标题是「作者本文的写法」（如 ``1 绪论``）。别人用同一份配置跑自己的
    论文时，标题可能写成 ``一、绪论`` / ``第一章 绪论`` / ``绪论``，字面匹配失败会
    把整篇判成“非正文”，综合分直接掉到 0。因此字面匹配不到时退回通用标题正则，
    仍然找不到就从头/到尾算起 —— 宁可多判，也不给出一个假的 0%。
    """
    if not scope_cfg:
        return None
    import re

    start = str(scope_cfg.get("body_start") or "").strip()
    end = str(scope_cfg.get("body_end") or "").strip()
    if not start and not end:
        return None

    start_re = re.compile(r"^(?:绪\s*论|前\s*言|引\s*言|第\s*[一二三四五六七八九十百]+\s*章|\d+(?:\.\d+)*\s+\S|一\s*、)")
    end_re = re.compile(r"^(?:参\s*考\s*文\s*献|致\s*谢|附\s*录|后\s*记|攻读)")

    paras = doc.get("paras", [])

    def locate(exact: str, fallback):
        """Prefer the configured heading; fall back to the generic pattern."""
        fallback_index = None
        for index, paragraph in enumerate(paras):
            if paragraph.get("kind") != "heading":
                continue
            text = str(paragraph.get("text") or "").strip()
            if exact and text.startswith(exact):
                return index
            if fallback is not None and fallback_index is None and fallback.search(text):
                fallback_index = index
        return fallback_index

    start_index = locate(start, start_re) if start else 0
    if start_index is None:
        start_index = 0
    end_index = locate(end, end_re) if end else len(paras)
    if end_index is None:
        end_index = len(paras)

    allowed: set[str] = set()
    for index, paragraph in enumerate(paras):
        if index < start_index or index >= end_index:
            continue
        allowed.add(paragraph["para_id"])
    return allowed


def build_report(cfg: dict, run_id: str | None = None, tag: str = "v0") -> dict:
    paras_path = ROOT / "01_input" / ("paras.json" if tag == "v0" else f"stage_{tag}.json")
    pref = "d1_scores" if tag == "v0" else f"{tag}_d1"
    doc = load_json(paras_path)
    d1 = load_json(ROOT / "03_report" / f"{pref}.json")
    d2a_meta = load_json(ROOT / "03_report" / ("d2a_scores.json" if tag == "v0" else f"{tag}_d2a.json"))
    d2b_meta = load_json(ROOT / "03_report" / ("d2b_scores.json" if tag == "v0" else f"{tag}_d2b.json"))
    d3_meta = load_json(ROOT / "03_report" / ("d3_scores.json" if tag == "v0" else f"{tag}_d3.json"))
    d2a, d2b, d3 = d2a_meta["scores"], d2b_meta["scores"], d3_meta["scores"]
    calib_path = ROOT / "00_config" / "calibration.json"
    calib = load_json(calib_path) if calib_path.exists() else None
    fuser = Fuser(cfg, calib)

    body = [p for p in doc["paras"] if p["kind"] == "body"]
    rows = []
    for p in body:
        pid = p["para_id"]
        protected = bool(p.get("protected") or p.get("skip"))
        if protected or pid not in d1 or pid not in d2a or pid not in d2b or pid not in d3:
            row = {"para_id": pid, "d1_raw": 0.0, "d1": 0.0, "d2a": 0.0, "d2b": 0.0,
                   "d2": 0.0, "d2_disagree": 0.0, "d3": 0.0, "d3_ppl": 0.0,
                   "d3_top10": 0.0, "fused": 0.0, "disagree": 0.0,
                   "band": "protected" if protected else "missing", "primary_hit": "",
                   "d1_hits": [], "top_sentences": []}
        else:
            row = fuser.fuse_one(pid, d1[pid], d2a[pid], d2b[pid], d3[pid])
        row["chars"] = p["chars"]
        row["text"] = p["text"]
        row["merge_into"] = p.get("merge_into")
        row["r6"] = bool(p.get("r6"))
        row["r6_reason"] = p.get("r6_reason")
        row["protected"] = protected
        row["skip"] = bool(p.get("skip"))
        row["scoring_group"] = p.get("scoring_group")
        rows.append(row)

    judge_allowed = _judge_allowed_ids(doc, cfg.get("judge_scope"))
    judgeable = [r for r in rows if not r["r6"] and not r["protected"] and not r["skip"]
                 and r["band"] != "missing"
                 and (judge_allowed is None or r["para_id"] in judge_allowed)]
    out_of_scope = [r for r in rows if judge_allowed is not None and r["para_id"] not in judge_allowed
                    and not r["protected"] and not r["skip"] and r["band"] != "missing"]
    missing_rows = [r["para_id"] for r in rows if r["band"] == "missing"]
    r6_rows = [r for r in rows if r["r6"]]
    total_chars = sum(r["chars"] for r in judgeable)
    ai_char_ratio = sum(r["fused"] * r["chars"] for r in judgeable) / max(total_chars, 1)
    topn = max(1, math.ceil(len(judgeable) * 0.2)) if judgeable else 0
    top_rows = sorted(judgeable, key=lambda r: -r["fused"])[:topn]
    top_chars = sum(r["chars"] for r in top_rows)
    top_risk = sum(r["fused"] * r["chars"] for r in top_rows) / max(top_chars, 1) if top_rows else 0.0
    high = [r for r in judgeable if r["fused"] > fuser.ai_min]
    high_frac = sum(r["chars"] for r in high) / max(total_chars, 1)
    mean_disagree = statistics.mean(r["disagree"] for r in judgeable) if judgeable else 0.0
    d2_dis = [r["d2_disagree"] for r in judgeable]
    d2_dis_frac = sum(1 for v in d2_dis if v > 0.35) / max(1, len(judgeable))
    composite = 0.55 * ai_char_ratio + 0.30 * top_risk + 0.15 * min(1, high_frac * 3)
    max_row = max(judgeable, key=lambda r: r["fused"]) if judgeable else {"fused": 0.0, "para_id": None}

    gray = [r for r in judgeable if r["band"] == "灰区"]
    if mean_disagree <= 0.20 and d2_dis_frac <= 0.20:
        reliability = "高"
    elif mean_disagree <= 0.30 and d2_dis_frac <= 0.30:
        reliability = "中"
    else:
        reliability = "低"

    lineage_payload = json.dumps({
        "tag": tag,
        "paras": [{"para_id": p["para_id"], "text": p.get("text", "")} for p in doc.get("paras", [])],
        "config": cfg,
        "calibration_sha256": hashlib.sha256(calib_path.read_bytes()).hexdigest() if calib_path.exists() else None,
    }, ensure_ascii=False, sort_keys=True)
    input_sha256 = hashlib.sha256(lineage_payload.encode("utf-8")).hexdigest()
    if not run_id:
        run_id = f"{tag}-{input_sha256[:16]}-r{tag.lstrip('v')}"
    from models_util import runtime_info
    provenance = {
        "d2a": d2a_meta.get("provenance") or d2a_meta.get("model_provenance"),
        "d2b": d2b_meta.get("provenance") or d2b_meta.get("model_provenance"),
        "d3": d3_meta.get("provenance") or d3_meta.get("model_provenance"),
    }
    report = {
        "run_id": run_id,
        "input_sha256": input_sha256,
        "tag": tag,
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "source": doc["source"],
        "runtime": runtime_info(),
        "model_provenance": provenance,
        # 封面口径：chars 是整篇非空段落字数（验收 #1），judgeable_chars 是实际判分字数
        "chars": doc["chars"],
        "judgeable_chars": total_chars,
        "paragraphs_body": len(rows),
        "paragraphs_total": doc["paragraphs_nonempty"],
        "calibration": "full" if calib else "none",
        "models": {
            "d1": "aigc_scan 11 维（规则）",
            "d2a": "Hello-SimpleAI/chatgpt-detector-roberta-chinese fp16",
            "d2b": "AnxForever/chinese-ai-detector-bert fp16 (T=0.8165)",
            "d3": "Qwen/Qwen3-0.6B-Base bf16",
        },
        "metrics": {
            "AI_char_ratio": round(ai_char_ratio, 4),
            "top_risk": round(top_risk, 4),
            "max_para": round(max_row["fused"], 4),
            "max_para_id": max_row["para_id"],
            "high_frac": round(high_frac, 4),
            "mean_disagree": round(mean_disagree, 4),
            "d2_disagree_frac": round(d2_dis_frac, 4),
            "composite": round(composite, 4),
            "high_paras": len(high),
            "gray_paras": len(gray),
            "reliability": reliability,
            "judgeable_paras": len(judgeable),
            "judgeable_chars": total_chars,
            "r6_paras": len(r6_rows),
            "r6_chars": sum(r["chars"] for r in r6_rows),
            "missing_paras": missing_rows,
            "missing_para_count": len(missing_rows),
            "body_chars": sum(r["chars"] for r in rows),
            "doc_chars": doc["chars"],
            "scope": "正文口径（非正文不计）" if judge_allowed is not None else "全段落口径",
            "out_of_scope_paras": len(out_of_scope),
            "out_of_scope_chars": sum(r["chars"] for r in out_of_scope),
        },
        "correlations": {
            "d1_d2": pearson([r["d1"] for r in rows], [r["d2"] for r in rows]),
            "d1_d3": pearson([r["d1"] for r in rows], [r["d3"] for r in rows]),
            "d2_d3": pearson([r["d2"] for r in rows], [r["d3"] for r in rows]),
        },
        "thresholds": {
            "human_max": fuser.human_max,
            "ai_min": fuser.ai_min,
            "gray_disagree": fuser.gray,
        },
        "calibration_thresholds": {k: v.get("threshold") for k, v in calib.get("engines", {}).items()} if calib else {},
        "rows": rows,
    }
    return report


def write_md(report: dict, cfg: dict) -> str:
    m = report["metrics"]
    gate = cfg.get("gate", {})
    rows = report["rows"]
    judgeable = [r for r in rows if not r.get("r6") and not r.get("protected") and not r.get("skip")]
    lines = []
    lines.append(f"# report_{report.get('tag', 'v0')} · {Path(report['source']).name}\n")
    lines.append("## 1. 封面\n")
    lines.append(f"- 文件：`{report['source']}`")
    lines.append(
        f"- 字数：**{report['chars']}**（判分正文 {report['judgeable_chars']} 字 / 正文段 {report['paragraphs_body']} 段；非空段 {report['paragraphs_total']} 段）"
    )
    lines.append(f"- run_id：`{report['run_id']}`")
    lines.append(f"- 检测时间：{report['generated_at']}")
    lines.append(f"- CALIBRATION：**{report['calibration']}**")
    runtime = report.get("runtime", {})
    lines.append(f"- GPU/运行时：{runtime.get('gpu', 'CPU')} ｜ CUDA {runtime.get('cuda_runtime')} ｜ torch {runtime.get('torch')}")
    lines.append(f"- 输入哈希：`{report.get('input_sha256', '')}`")
    lines.append("- 引擎：" + " ｜ ".join(f"{k}={v}" for k, v in report["models"].items()))
    for name, prov in report.get("model_provenance", {}).items():
        if prov:
            lines.append(f"- {name} revision：`{prov.get('revision')}` ｜ config：`{str(prov.get('config_sha256', ''))[:16]}`")
    if m.get("missing_para_count"):
        lines.append(f"- ⚠️ 检测通道缺失：{m['missing_paras']}；这些段落不参与评分，门禁必须失败。")
    lines.append("")
    lines.append("## 2. 结论\n")
    grade = "通过" if m["composite"] <= gate.get("T1_ai_ratio", 0.2) else "未过"
    lines.append(
        f"**综合分 {m['composite']:.1%}**（门禁 ≤{gate.get('T1_ai_ratio', 0.2):.0%}，当前 **{grade}**）｜"
        f"高风险段 {m['high_paras']} 段（字数占比 {m['high_frac']:.1%}）｜结论可靠性 **{m['reliability']}**"
    )
    top5 = sorted(judgeable, key=lambda r: -r["fused"])[:5]
    if top5 and top5[0]["fused"] > 0.45:
        names = "、".join(r["para_id"] for r in top5 if r["fused"] > 0.45)
        lines.append(f"\n全文以人写/混合为主，`{names}` 存在成规模的模板化或高可预测痕迹。")
    else:
        lines.append("\n全文以人写为主，未发现成规模的 AI 化段落；剩余风险集中在个别固定表述与列表段。")
    lines.append("")
    lines.append("## 3. 三通道分项\n")
    ai_min = float(report.get("thresholds", {}).get("ai_min", 0.60))
    lines.append(f"| 通道 | 段落均值 | 高分段落(>{ai_min:.2f}) | 备注 |")
    lines.append("|---|---|---|---|")
    for ch, desc in (("d1", "规则 11 维"), ("d2", "判别器合成"), ("d3", "似然 GLTR")):
        vals = [r[ch] for r in judgeable]
        avg = statistics.mean(vals) if vals else 0.0
        lines.append(f"| {ch} | {avg:.3f} | {sum(1 for v in vals if v > ai_min)} | {desc} |")
    d2a_avg = statistics.mean([r['d2a'] for r in judgeable]) if judgeable else 0.0
    d2b_avg = statistics.mean([r['d2b'] for r in judgeable]) if judgeable else 0.0
    lines.append(f"| d2a | {d2a_avg:.3f} | {sum(1 for r in judgeable if r['d2a'] > ai_min)} | HC3 基线 |")
    lines.append(f"| d2b | {d2b_avg:.3f} | {sum(1 for r in judgeable if r['d2b'] > ai_min)} | 2026 论文域 |")
    c = report["correlations"]
    lines.append(f"\n通道相关：d1~d2 **{c['d1_d2']}** ｜ d1~d3 **{c['d1_d3']}** ｜ d2~d3 **{c['d2_d3']}**")
    lines.append("")
    lines.append("## 4. 一致性\n")
    lines.append(f"- 三通道平均分歧：**{m['mean_disagree']:.3f}**（门禁 ≤{gate.get('T3_mean_disagree', 0.3)}）")
    lines.append(f"- 双判别器分歧 >0.35 的段落占比：**{m['d2_disagree_frac']:.1%}**（门禁 ≤{gate.get('T5_d2_disagree', 0.35)}）")
    lines.append(f"- 灰区段数：**{m['gray_paras']}**")
    lines.append(f"- 结论可靠性：**{m['reliability']}**")
    if m["d2_disagree_frac"] > 0.30:
        lines.append("\n> ⚠️ 判别器分歧过大，结论降级：D2 两模型结论不一致的段落不直接进修改清单。")
    lines.append("")
    lines.append("## 5. 段落热力表\n")
    lines.append("| para | 字长 | d1 | d2a | d2b | d2 | d3 | fused | band | 首要命中 |")
    lines.append("|---|---|---|---|---|---|---|---|---|---|")
    for r in sorted(rows, key=lambda x: -x["fused"]):
        lines.append(
            f"| {r['para_id']} | {r['chars']} | {r['d1']:.2f} | {r['d2a']:.2f} | {r['d2b']:.2f} | {r['d2']:.2f} | "
            f"{r['d3']:.2f} | **{r['fused']:.2f}** | {r['band']} | {r['primary_hit'][:38]} |"
        )
    lines.append("")
    lines.append("## 6. 最可疑 Top5\n")
    for i, r in enumerate(sorted(judgeable, key=lambda x: -x["fused"])[:5], 1):
        lines.append(f"**{i}. {r['para_id']}**（fused {r['fused']:.2f} / {r['band']}，{r['chars']} 字）")
        lines.append(f"> {r['text'][:80]}…")
        why = [f"{h['evidence']}" for h in r["d1_hits"][:2]]
        lines.append(f"命中：{'；'.join(why) if why else '判别器/似然为主'}")
        lines.append("")
    lines.append("## 7. 句级 Top20 高风险句\n")
    sents = []
    for r in rows:
        for s in r.get("top_sentences", []):
            sents.append((s["p"], r["para_id"], s["text"]))
    sents.sort(key=lambda x: -x[0])
    lines.append("| # | para | p | 句子 |")
    lines.append("|---|---|---|---|")
    for i, (p, pid, t) in enumerate(sents[:20], 1):
        lines.append(f"| {i} | {pid} | {p:.3f} | {t[:46]} |")
    lines.append("")
    lines.append("## 8. 用法与免责\n")
    lines.append(
        "- 本报告是**本地代理指标**，不是知网/万方外审结果，不做任何外审承诺。\n"
        "- 唯一合法用法：**同一篇文档的版本间比较**（v0 vs v1 vs final），看趋势不看绝对值。\n"
        "- 绝对值门槛来自本机标定集（FPR≤10%），换机器、换语料需要重标。"
    )
    return "\n".join(lines) + "\n"


def write_csv(report: dict, path: Path) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["para_id", "chars", "d1", "d2a", "d2b", "d2", "d2_disagree", "d3", "fused", "disagree", "band", "primary_hit"])
        for r in sorted(report["rows"], key=lambda x: x["para_id"]):
            w.writerow([r["para_id"], r["chars"], r["d1"], r["d2a"], r["d2b"], r["d2"], r["d2_disagree"], r["d3"], r["fused"], r["disagree"], r["band"], r["primary_hit"]])


def main():
    import sys

    import yaml

    tag = sys.argv[1] if len(sys.argv) > 1 else "v0"
    cfg = yaml.safe_load((ROOT / "00_config" / "sop.yaml").read_text(encoding="utf-8"))
    report = build_report(cfg, None, tag=tag)
    (ROOT / "03_report" / f"report_{tag}.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    (ROOT / "03_report" / f"report_{tag}.md").write_text(write_md(report, cfg), encoding="utf-8")
    write_csv(report, ROOT / "03_report" / f"heatmap_{tag}.csv")
    m = report["metrics"]
    print(f"report_{tag}: 综合 {m['composite']:.1%} | AI_char {m['AI_char_ratio']:.1%} | top_risk {m['top_risk']:.1%} | high {m['high_paras']} 段 | 分歧 {m['mean_disagree']:.3f} | d2分歧 {m['d2_disagree_frac']:.1%}")
    print(f"-> 03_report/report_{tag}.md")


if __name__ == "__main__":
    main()