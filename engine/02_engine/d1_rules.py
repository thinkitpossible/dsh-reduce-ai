# -*- coding: utf-8 -*-
"""D1 规则通道：11 维（aigc_scan 原 9 维 + 新增 10/11 维）

输出不是概率，是 0~100 的加权违规度；每维带 evidence 证据串。
规格见 SOP v2 §5.2.1 / v3 §3。
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import statistics
import time
from pathlib import Path

from models_util import ROOT, materialize_scores, median_max, scoring_units

# ---------------- 基础词表 ----------------
RE_SENT_SPLIT = re.compile(r"(?<=[。！？!?；;])")
RE_CLAUSE_SPLIT = re.compile(r"[，、；：,;:]")

# 原 aigc_scan.py 的 9 维规则（逐字保留，见 references / scripts/aigc_scan.py）
TEMPLATE_PATTERNS = [
    r'^(综上所述[，,])',
    r'^(基于.{2,10}(分析|研究|探讨))',
    r'^(通过.{2,15}(验证|实验|研究|测定))',
    r'^(随着.{2,20}(发展|进步|深入))',
    r'^(近年来[，,])',
    r'^(在.{2,20}(背景下|条件下|过程中))',
    r'^(本研究[旨在对通过])',
    r'^(目前[，,])',
    r'^(当前[，,])',
    r'^(因此[，,])',
    r'^(由此可见[，,])',
    r'^(总而言之[，,])',
    r'(此外[，,])',
    r'(另外[，,])',
    r'(与此同时[，,])',
    r'(值得注意的是[，,])',
    r'(需要指出的是[，,])',
    r'(据统计[，,])',
    r'(相关研究表明[，,])',
    r'(一般认为[，,])',
    r'(具有重要的.{2,10}(意义|价值|作用))',
    r'(具有广阔的应用前景)',
    r'(为.{2,20}(提供了|奠定了).{2,10}(基础|依据|参考))',
    r'(不是[^\n。！？!?.]{1,40}而是)',
    r'(但至少)',
    r'(不代表)',
    r'(不等于)',
    r'(不一定[^\n。！？!?.]{1,40}(?:但是|但|却))',
    r'(即使[^\n。！？!?.]{1,40}也)',
]

PASSIVE_MARKERS = [
    r'被.{1,15}(测定|检测|验证|确认|证明|发现|计算)',
    r'由.{1,15}(进行|完成|测定|检测|计算)',
    r'经.{1,15}(测定|检测|计算|分析)',
    r'通过.{1,15}(测定|检测|验证|实验|计算)',
    r'采用.{1,15}(进行|测定|检测)',
]

COLLOQUIAL_TERMS = [
    'yyds', '绝绝子', '破防', 'emo', '拿捏', '整活', '有梗', '无语',
    '离谱', '逆天', '炸裂', '社死', '摆烂', '搞定', '踩坑', '翻车',
    '封神', '硬核', '谁懂啊', '手感',
    '气死', '乐死', '笑死', '烦躁', '郁闷',
    '说实话', '坦白讲', '老实说', '不瞒你说', '说白了', '讲真', '反正',
    '大概齐', '差不多就是', '这事的难度', '这事儿', '不得不考虑的一环',
    '一点一点磨出来', '撑起来', '比表面看起来大得多', '说到底', '归根结底就是',
    '真的强', '真的行', '拉满', '没跑偏',
]

PASSIVE_RX = re.compile(r"(被|受到|遭到|予以|加以|得以|为[^。；]{0,12}所)")
NESTED_RX = [
    re.compile(r"（[一二三四五六七八九十]+）"),
    re.compile(r"（\d+）|\(\d+\)"),
    re.compile(r"[①②③④⑤⑥⑦⑧⑨⑩]"),
    re.compile(r"\d+[）)]"),
    re.compile(r"[a-zA-Z][.)]"),
]
COLON_PARALLEL_RX = re.compile(r"：[^。；\n]{6,}；[^。；\n]{6,}(?:；[^。；\n]{6,})?")
DASH_RX = re.compile(r"——|—{2,}")
ELLIPSIS_RX = re.compile(r"……|\.\.\.")

# 通用模板句（在 yaml 之外补充）
EXTRA_TEMPLATES = [
    re.compile(r"不仅.{2,20}而且"),
    re.compile(r"一方面.{2,30}另一方面"),
    re.compile(r"首先.{2,40}其次"),
    re.compile(r"值得注意的是"),
    re.compile(r"需要指出的是"),
    re.compile(r"从.{2,8}的角度(?:看|来说)"),
    re.compile(r"在.{2,12}中(?:发挥|扮演)着?.{0,8}作用"),
    re.compile(r"为.{2,12}提供(?:了)?.{0,10}(?:支撑|基础|保障)"),
]

WEIGHTS = {
    1: 0.14,   # 模板句式密度
    2: 0.10,   # 被动语态
    3: 0.14,   # 句长 CV
    4: 0.08,   # 段落长度对称性
    5: 0.06,   # 嵌套编号
    6: 0.06,   # 冒号并列
    7: 0.08,   # 标点规律性
    8: 0.06,   # 口语化（刹车）
    9: 0.06,   # 破折号（刹车）
    10: 0.12,  # 术语句法位置
    11: 0.10,  # 连接词功能重叠
}


def clamp(x: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, x))


def sentences(text: str) -> list[str]:
    return [s.strip() for s in RE_SENT_SPLIT.split(text) if s.strip()]


def clauses(text: str) -> list[str]:
    return [c.strip() for c in RE_CLAUSE_SPLIT.split(text) if c.strip()]


def load_terms(path: Path) -> list[str]:
    if not path.exists():
        return []
    return [l.strip() for l in path.read_text(encoding="utf-8").splitlines() if l.strip() and not l.startswith("#")]


def term_positions(text: str, term: str) -> list[str]:
    """粗略判定术语在句中的语法角色：subject / object / attributive。"""
    roles = []
    for m in re.finditer(re.escape(term), text):
        i, j = m.start(), m.end()
        prev = text[max(0, i - 4):i]
        nxt = text[j:j + 4]
        if nxt.startswith("的"):
            roles.append("attributive")
        elif re.match(r"^[是在作为体现代表通过能够可以将使让负责承担包括涵盖属于]", nxt):
            roles.append("subject")
        elif re.search(r"[对将把为于向给用采用使用实现设计完成构建提出研究开发]", prev[-2:]):
            roles.append("object")
        elif i == 0 or text[max(0, i - 1)] in "。！？；\n":
            roles.append("subject")
        else:
            roles.append("object")
    return roles


class D1Scorer:
    def __init__(self, cfg: dict, root: str | Path | None = None):
        self.cfg = cfg
        self.root = Path(root) if root is not None else ROOT
        d1 = cfg.get("d1", {})
        self.template_rx = (
            [re.compile(p) for p in TEMPLATE_PATTERNS]
            + EXTRA_TEMPLATES
            + [re.compile(p) for p in d1.get("template_openers", [])]
        )
        self.passive_markers = [re.compile(p) for p in PASSIVE_MARKERS]
        self.colloquial = sorted(set(COLLOQUIAL_TERMS + d1.get("colloquial", [])))
        self.connectors = d1.get("connectors", ["因此", "从而", "进而", "由此"])
        self.caveman = d1.get("caveman", [])
        self.terms = load_terms(self.root / d1.get("terms_file", "00_config/terms.txt"))

    # ---- 逐维 ----
    def dim1_template(self, text: str):
        hits = []
        for rx in self.template_rx:
            for m in rx.finditer(text):
                hits.append(m.group(0))
        for w in self.caveman:
            if w in text:
                hits.append(w)
        density = len(hits) / max(1.0, len(text) / 100.0)
        return clamp(density / 2.0), hits, f"模板/膨胀词命中 {len(hits)} 处/百字：{'、'.join(hits[:4])}" if hits else "无模板句"

    def dim2_passive(self, text: str):
        sents = sentences(text)
        if not sents:
            return 0.0, [], "无句子"
        n_marker = sum(len(rx.findall(text)) for rx in self.passive_markers)
        passive = [s for s in sents if PASSIVE_RX.search(s) or any(rx.search(s) for rx in self.passive_markers)]
        ratio = len(passive) / len(sents)
        per_sent = n_marker / len(sents)
        score = clamp(max((ratio - 0.12) / 0.33, (per_sent - 0.15) / 0.45))
        return score, passive, f"被动句 {len(passive)}/{len(sents)}（{ratio:.0%}），被动标记 {n_marker} 处（{per_sent:.2f}/句）"

    def dim3_cv(self, text: str):
        sents = sentences(text)
        lens = [len(s) for s in sents if len(s) > 1]
        if len(lens) < 3:
            return 0.0, [], "句数不足（<3）不判 burstiness"
        mean = statistics.mean(lens)
        cv = statistics.pstdev(lens) / mean if mean else 0
        score = clamp((0.32 - cv) / 0.32)
        return score, lens, f"句长 {('/'.join(map(str, lens)))}，CV={cv:.2f}"

    def dim4_symmetry(self, text: str, ctx: dict):
        lens = ctx.get("body_lengths", [])
        if not lens or len(lens) < 5:
            return 0.0, [], "文档段数不足"
        med = statistics.median(lens)
        spread = statistics.pstdev(lens) / statistics.mean(lens) if statistics.mean(lens) else 1
        # 窗口评分时仍使用原评分单元长度，避免 600 字窗取代真实段长。
        text_len = int(ctx.get("text_chars", len(text)))
        near = abs(text_len - med) / max(1, med)
        score = clamp((0.5 - near) / 0.5) * clamp((0.45 - spread) / 0.45)
        return score, [text_len, med, round(spread, 2)], f"段长 {text_len} / 中位 {med:.0f} / 全文段长离散度 {spread:.2f}"

    def dim5_nested(self, text: str):
        hits = []
        levels = 0
        for rx in NESTED_RX:
            ms = rx.findall(text)
            if ms:
                levels += 1
                hits.extend(ms[:4])
        return clamp(levels / 3.0), hits, f"嵌套编号 {levels} 层：{'、'.join(hits[:6])}" if hits else "无嵌套编号"

    def dim6_colon(self, text: str):
        ms = COLON_PARALLEL_RX.findall(text)
        return clamp(len(ms) / 2.0), ms, f"冒号并列结构 {len(ms)} 处" if ms else "无冒号并列"

    def dim7_punct(self, text: str):
        cls = clauses(text)
        lens = [len(c) for c in cls if len(c) > 1]
        if len(lens) < 4:
            return 0.0, [], "分句不足"
        mean = statistics.mean(lens)
        cv = statistics.pstdev(lens) / mean if mean else 1
        score = clamp((0.45 - cv) / 0.45)
        return score, lens, f"分句长 {('/'.join(map(str, lens[:8])))}，CV={cv:.2f}"

    def dim8_colloquial(self, text: str):
        hits = [w for w in self.colloquial if w in text]
        return clamp(len(hits) / 3.0), hits, f"口语化命中：{'、'.join(hits)}" if hits else "无口语化"

    def dim9_dash(self, text: str):
        n = len(DASH_RX.findall(text))
        return clamp((n - 1) / 3.0), [n], f"破折号 {n} 处"

    def dim10_term_position(self, text: str):
        roles = []
        used = []
        for t in self.terms:
            r = term_positions(text, t)
            if r:
                roles.extend(r)
                used.append(t)
        if len(roles) < 3:
            return 0.0, [], "术语出现 <3 次，不判位置分布"
        counts = {k: roles.count(k) for k in ("subject", "object", "attributive")}
        total = sum(counts.values())
        probs = [v / total for v in counts.values() if v > 0]
        ent = -sum(p * math.log(p) for p in probs) / math.log(3)
        subj_ratio = counts["subject"] / total
        score = clamp((subj_ratio - 0.55) / 0.45) * clamp(1 - ent, 0.2, 1)
        ev = f"术语 {len(used)} 个共 {total} 次：主语位 {counts['subject']} / 宾语位 {counts['object']} / 定语位 {counts['attributive']}（主语占比 {subj_ratio:.0%}）"
        return score, counts, ev

    def dim11_connector(self, text: str):
        hits = []
        for c in self.connectors:
            n = text.count(c)
            if n:
                hits.extend([c] * n)
        if not hits:
            return 0.0, [], "无连接词堆叠"
        # 同功能替换率：≥3 个因果类连接词即视为功能重叠
        score = clamp((len(hits) - 1) / 3.0)
        return score, hits, f"连接词 {len(hits)} 处：{'、'.join(hits[:8])}"

    def score(self, text: str, ctx: dict | None = None) -> dict:
        ctx = ctx or {}
        table = {
            1: self.dim1_template(text),
            2: self.dim2_passive(text),
            3: self.dim3_cv(text),
            4: self.dim4_symmetry(text, ctx),
            5: self.dim5_nested(text),
            6: self.dim6_colon(text),
            7: self.dim7_punct(text),
            8: self.dim8_colloquial(text),
            9: self.dim9_dash(text),
            10: self.dim10_term_position(text),
            11: self.dim11_connector(text),
        }
        dims, hits = {}, []
        total = 0.0
        for k, (s, ev, desc) in table.items():
            s = round(float(s), 4)
            dims[str(k)] = {"sub": s, "weight": WEIGHTS[k], "evidence": desc}
            total += s * WEIGHTS[k]
            if s >= 0.35:
                hits.append({"dim": k, "value": s, "evidence": desc, "weight": WEIGHTS[k]})
        hits.sort(key=lambda h: -h["value"] * h["weight"])
        return {"score_0_100": round(total * 100, 2), "dims": dims, "hits": hits}


def _score_unit(scorer: D1Scorer, unit: dict, ctx: dict) -> dict:
    windows = []
    for a, b in unit["windows"]:
        window_ctx = dict(ctx, text_chars=unit["chars"])
        windows.append(scorer.score(unit["text"][a:b], window_ctx))
    if len(windows) == 1:
        return windows[0]

    # 段分严格使用 (median + max) / 2；维度分同样聚合以保留可解释命中。
    dims = {}
    hits = []
    for key in windows[0]["dims"]:
        sub = round(median_max([w["dims"][key]["sub"] for w in windows]), 4)
        weight = windows[0]["dims"][key]["weight"]
        best = max(windows, key=lambda w: w["dims"][key]["sub"])
        dims[key] = {"sub": sub, "weight": weight, "evidence": best["dims"][key]["evidence"]}
        if sub >= 0.35:
            hits.append({"dim": int(key), "value": sub, "evidence": dims[key]["evidence"], "weight": weight})
    hits.sort(key=lambda h: -h["value"] * h["weight"])
    return {
        "score_0_100": round(median_max([w["score_0_100"] for w in windows]), 2),
        "dims": dims,
        "hits": hits,
        "char_windows": len(windows),
        "window_scores": [w["score_0_100"] for w in windows],
        "window_aggregation": "(median+max)/2",
        "per_window": windows,
    }


def score_all(paras_doc: dict, cfg: dict, root: str | Path | None = None) -> dict:
    scorer = D1Scorer(cfg) if root is None else D1Scorer(cfg, root=root)
    body = [p for p in paras_doc["paras"] if p["kind"] == "body"]
    # 第 4 维共享当前文档全体正文段长，而不是各窗口或各标定批次。
    ctx = {"body_lengths": [p["chars"] for p in body]}
    units = scoring_units(paras_doc)
    results = [_score_unit(scorer, unit, ctx) for unit in units]
    return materialize_scores(units, results)


def run(paras_doc: dict, cfg: dict, out_path: Path | None = None) -> dict:
    """D1 文件入口；score_all 的纯 dict 返回契约保持不变。"""
    t0 = time.time()
    scores = score_all(paras_doc, cfg)
    terms_path = ROOT / cfg.get("d1", {}).get("terms_file", "00_config/terms.txt")
    meta = {
        "engine": "D1",
        "dimensions": 11,
        "paragraphs": len(scores),
        "scoring_units": len(scoring_units(paras_doc)),
        "infer_seconds": round(time.time() - t0, 4),
        "provenance": {
            "code": str(Path(__file__).resolve()),
            "code_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "terms_file": str(terms_path),
            "terms_sha256": hashlib.sha256(terms_path.read_bytes()).hexdigest() if terms_path.exists() else None,
        },
        "scores": scores,
    }
    if out_path:
        out_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    return meta


def main():
    import yaml

    cfg = yaml.safe_load((ROOT / "00_config" / "sop.yaml").read_text(encoding="utf-8"))
    doc = json.loads((ROOT / "01_input" / "paras.json").read_text(encoding="utf-8"))
    (ROOT / "03_report").mkdir(exist_ok=True)
    meta = run(doc, cfg)
    res = meta["scores"]
    # 旧接口仍是纯 para_id→分数映射；provenance 独立保存，避免污染段数/迭代。
    (ROOT / "03_report" / "d1_scores.json").write_text(
        json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    (ROOT / "03_report" / "d1_meta.json").write_text(
        json.dumps({k: v for k, v in meta.items() if k != "scores"}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    ranked = sorted(res.items(), key=lambda kv: -kv[1]["score_0_100"])
    print(f"D1 scored {len(res)} paragraphs")
    for pid, s in ranked[:8]:
        print(f"  {pid}  {s['score_0_100']:5.1f}  {s['hits'][0]['evidence'][:70] if s['hits'] else ''}")


if __name__ == "__main__":
    main()
