# -*- coding: utf-8 -*-
"""Step 2：16 类处方的增量计划。

计划只描述本轮 scope；草稿只携带本轮 delta。``protected_spans=[]`` 是合法
输入，只有字段缺失或类型错误才阻止进入 Step 3。灰区默认进入 deferred_items，
但绝对语体问题（动作 13/14）可用确定性规则修复，不做风险导向的泛化改写。
"""
from __future__ import annotations

import hashlib
import json
import re
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

ACTIONS = {
    1: ("句长变异系数 < 0.25", "拆 1 长句 + 合 2 短句，目标 CV 0.35~0.50", "aigc-reduce", "强"),
    2: ("段落长度高度对称", "打破段长（某段压 2 句、某段扩 7 句）", "aigc-reduce", "强"),
    3: ("模板开头/模板句", "换具体事实或数据起句", "aigc_scan", "强"),
    4: ("连接词功能重叠 ≥3", "只留一个表因果，其余换功能或删", "知网模式4", "强"),
    5: ("术语固定在主语位", "不动术语字词，挪句法角色（宾语/定语/话题）", "知网模式3", "中"),
    6: ("三项排比", "减到两项，或第三项补具体限定", "humanizer §6", "强"),
    7: ("空洞结论/展望句", "落到具体指标或删", "aigc-reduce", "强"),
    8: ("模糊归因（无引用）", "补引用，或降级为“本文实验中观察到”", "aigc-reduce", "强"),
    9: ("系词回避（作为/体现/代表 代 是）", "该用“是”就用“是”", "aigc-reduce", "中"),
    10: ("重要性膨胀（至关重要/不可忽视）", "删形容词留事实", "aigc-reduce", "中"),
    11: ("冒号并列 / 嵌套编号", "拆成独立句", "aigc_scan", "中"),
    12: ("被动密集且施事已知", "改主动", "aigc_scan", "中"),
    13: ("破折号 ≥2/段", "压到 ≤1/段", "语体门禁", "强"),
    14: ("口语化/网络用语", "改回书面学术表达", "语体门禁", "强"),
    15: ("词汇丰富度 TTR 过低", "换具体词（不许同义词轮换）", "aigc-reduce 痕迹2", "中"),
    16: ("引用密度异常（下判断却 0 引用）", "补证或降级表述", "paper-skill", "强"),
    17: ("数据主导段（数值枚举 / D2b 锁分 / 受保护覆盖过半）",
         "结构干预：拆 2–3 段、段间插一段解释（口径/条件/读法）、段内重排；数字与引文一字不动",
         "结构改写", "强"),
}

# deterministic=可局部执行；partial=仅安全子集；manual=记录原因并交人工。
ACTION_AUTOMATION = {
    1: ("partial", "仅在明确分号边界拆句；需要合并或重述时交人工"),
    2: ("manual", "跨段扩写/压缩会改变衔接与事实分布，需作者指定相邻段"),
    3: ("partial", "仅删除纯元话语模板；需要新事实/数据起句时标 AUTHOR_INPUT_NEEDED"),
    4: ("manual", "连接词的逻辑功能需逐句判定，自动替换可能改变论证关系"),
    5: ("manual", "术语句法角色调整需句法分析，术语本身保持不动"),
    6: ("manual", "删减排比或补具体限定需要内容依据，不自动补写"),
    7: ("partial", "仅删除独立的空洞收尾句；补具体指标需作者证据"),
    8: ("manual", "无证据时不自动补引用或虚构实验观察"),
    9: ("manual", "系词是否恰当依赖上下文，不做全局替换"),
    10: ("deterministic", "仅做保真书面化强度收敛，不补新事实"),
    11: ("partial", "仅把明确的分号并列边界改为句号；嵌套编号需人工调整"),
    12: ("manual", "施事识别与主动句重构需人工确认"),
    13: ("deterministic", "保留首个破折号，其余改为逗号并检查语体"),
    14: ("deterministic", "仅使用明确的口语到书面语局部映射；未登记词交人工"),
    15: ("manual", "禁止为 TTR 做同义词轮换，需作者补具体语义"),
    16: ("manual", "补证需要真实文献或作者证据，缺证表述标 AUTHOR_INPUT_NEEDED"),
    17: ("manual", "结构改写由模型或作者给出分段与解释句；确定性层只标记，不自动拆段"),
}

VAGUE_ATTRIB = re.compile(r"(有研究表明|研究表明|相关研究(指出|表明)|一般认为|据统计|业内普遍认为)")
COPULA_AVOID = re.compile(r"(作为|体现|代表|标志着|构成了|形成了)")
INFLATION = re.compile(r"(至关重要|不可忽视|不可或缺|极其重要|意义重大|广阔的应用前景|全面提升|有效提升|大幅提升|发挥重要作用|扮演重要角色)")
PARALLEL3 = re.compile(r"[^。；：]{4,}、[^。；：]{4,}、[^。；：]{4,}")
CAVEMAN_END = re.compile(r"(具有(?:重要|广阔)的?[^。]{0,12}(?:意义|价值|前景)|值得(?:深入)?(?:探讨|研究)|为[^。]{0,12}提供(?:了)?[^。]{0,10}(?:参考|支撑|保障))")
DASH = re.compile(r"——|—{2,}")


def load(path: Path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def digest(obj) -> str:
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def ttr(text: str) -> float:
    bigrams = [text[i:i + 2] for i in range(len(text) - 1)]
    return len(set(bigrams)) / max(1, len(bigrams))


def _protected_coverage(para: dict) -> float:
    """受保护字段覆盖率：数值/引文/术语/引号原话 + protected_spans，区间并集。"""
    text = para.get("text", "")
    if not text:
        return 0.0
    spans = [str(s) for s in (para.get("protected_spans") or []) if str(s).strip()]
    intervals: list[tuple[int, int]] = []
    for needle in spans:
        start = 0
        while start <= len(text) - len(needle):
            at = text.find(needle, start)
            if at < 0:
                break
            intervals.append((at, at + len(needle)))
            start = at + len(needle)
    for pattern in (r"\d+(?:\.\d+)?%?", r"\[\d+(?:[-,，]\d+)*\]",
                    r"[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*",
                    r"[“\"「『《][^”\"」』》]{1,40}[”\"」』》]"):
        for match in re.finditer(pattern, text):
            intervals.append((match.start(), match.end()))
    intervals.sort()
    covered, cursor = 0, -1
    for start, end in intervals:
        begin = max(start, cursor)
        if end > begin:
            covered += end - begin
        cursor = max(cursor, end)
    return covered / len(text)


def detect(para: dict, row: dict, d1: dict) -> list[dict]:
    text = para["text"]
    hits: list[dict] = []
    dims = d1.get("dims", {})

    def sub(dim: str) -> float:
        return float(dims.get(dim, {}).get("sub", 0.0))

    def evidence(dim: str) -> str:
        return str(dims.get(dim, {}).get("evidence", "无维度证据"))

    def add(aid: int, pattern: str, ev: str):
        name, action, src, strength = ACTIONS[aid]
        mode, reason = ACTION_AUTOMATION[aid]
        hits.append({
            "action_id": aid, "pattern": pattern, "evidence": ev,
            "action": action, "source": src, "strength": strength,
            "automation": {"mode": mode, "reason": reason},
        })

    if sub("3") >= 0.25:
        add(1, "burstiness_cv", evidence("3"))
    if sub("4") >= 0.45:
        add(2, "段落长度对称", evidence("4"))
    if sub("1") >= 0.25:
        add(3, "模板句式密度", evidence("1"))
    if sub("11") >= 0.45:
        add(4, "连接词功能重叠", evidence("11"))
    if sub("10") >= 0.30:
        add(5, "术语句法位置", evidence("10"))
    p3 = PARALLEL3.findall(text)
    if p3:
        add(6, "三项排比", f"『{p3[0][:28]}…』")
    cav = CAVEMAN_END.findall(text)
    if cav:
        add(7, "空洞收尾", f"『{cav[0][:24]}』")
    vague = VAGUE_ATTRIB.findall(text)
    if vague:
        add(8, "模糊归因", f"『{vague[0]}』未挂引用")
    cop = COPULA_AVOID.findall(text)
    if len(cop) >= 2:
        add(9, "系词回避", f"{'、'.join(cop[:3])} 代替“是”")
    infl = INFLATION.findall(text)
    if infl:
        add(10, "重要性膨胀", f"『{'、'.join(infl[:3])}』")
    if sub("5") >= 0.30 or sub("6") >= 0.35:
        add(11, "并列结构", evidence("6") + " / " + evidence("5"))
    if sub("2") >= 0.30:
        add(12, "被动密集", evidence("2"))
    # D1 对恰好两个破折号给出 1/3；直接计数避免阈值把该情况漏掉。
    if sub("9") > 0 or len(DASH.findall(text)) >= 2:
        add(13, "破折号密度", evidence("9") if dims else f"破折号 {len(DASH.findall(text))} 处")
    if sub("8") > 0:
        add(14, "口语化", evidence("8"))
    t = ttr(text)
    if t < 0.72:
        add(15, "词汇丰富度", f"二元组 TTR={t:.2f}（<0.72）")
    if float(row.get("d2", 0.0)) > 0.5 and not re.findall(r"\[\d+\]", text) and len(text) > 120:
        add(16, "引用密度异常", f"判定段 {len(text)} 字但 0 条编号引用")
    # 结构干预：数据主导段。数值枚举、D2b 锁分、受保护覆盖过半的段落，
    # 换措辞压不动（实测反升），只能动结构——拆段 / 段间插解释 / 段内重排。
    digits = len(re.findall(r"\d+(?:\.\d+)?", text))
    coverage = _protected_coverage(para)
    d2b = float(row.get("d2b", 0.0))
    if digits >= 8 or d2b >= 0.95 or coverage >= 0.5:
        add(17, "数据主导段（结构可改）",
            f"数值 {digits} 个 / D2b {d2b:.2f} / 受保护覆盖 {coverage:.0%}")
    return hits


def filter_strength(hits: list[dict]) -> list[dict]:
    strong = [h for h in hits if h["strength"] == "强"]
    medium = [h for h in hits if h["strength"] != "强"]
    keep = strong + (medium if len(medium) >= 2 else [])
    return sorted(keep, key=lambda h: h["action_id"])


def build_plan(cfg: dict, plan_round: int = 0, base_tag: str = "v0",
               scope: list[str] | None = None, root: str | Path | None = None) -> dict:
    root = Path(root) if root is not None else ROOT
    paras_name = "paras.json" if base_tag == "v0" else f"stage_{base_tag}.json"
    doc = load(root / "01_input" / paras_name)
    report = load(root / "03_report" / f"report_{base_tag}.json")
    d1_name = "d1_scores.json" if base_tag == "v0" else f"{base_tag}_d1.json"
    d1s = load(root / "03_report" / d1_name)
    paras = {p["para_id"]: p for p in doc["paras"]}
    rows = {r["para_id"]: r for r in report["rows"]}
    scope_set = set(scope) if scope is not None else None

    plan_cfg = cfg.get("plan", {})
    risk_thr = float(plan_cfg.get("risk_threshold", 0.20))
    d1_thr = float(plan_cfg.get("d1_threshold", 85))
    target = float(plan_cfg.get("target", 0.40))
    gray_policy = str(plan_cfg.get("gray_policy", "defer")).lower()
    gate_path = root / "07_gate" / f"gate_round{plan_round}.json"
    prior_gate = load(gate_path) if plan_round > 0 and gate_path.exists() else {}
    regressed = [pid for pid in prior_gate.get("regressed_paras", []) if pid in paras]

    items, deferred, excluded, skipped_r6 = [], [], [], []
    for pid, row in rows.items():
        if scope_set is not None and pid not in scope_set:
            continue
        para = paras.get(pid)
        if para is None:
            excluded.append({"para_id": pid, "reason": "unknown_para_id"})
            continue
        if para.get("r6"):
            skipped_r6.append(pid)
            excluded.append({"para_id": pid, "reason": para.get("r6_reason") or "R6"})
            continue
        # 显式 scope 或绝对语体信号均可越过AI风险阈值；灰区仅延迟风险改写。
        dims = d1s.get(pid, {}).get("dims", {})
        style_signal = dims.get("8", {}).get("sub", 0) > 0 or dims.get("9", {}).get("sub", 0) > 0
        if scope_set is None and float(row["fused"]) < risk_thr and float(row["d1_raw"]) < d1_thr and not style_signal:
            continue
        raw_hits = detect(para, row, d1s.get(pid, {}))
        hits = filter_strength(raw_hits)
        if not hits and scope_set is None:
            excluded.append({"para_id": pid, "reason": "no_action_hit"})
            continue
        # 显式范围（作者逐段点名处理）允许规则未命中的段落进入处方：
        # D1 规则是十一个结构性维度，覆盖率有限，语义级红区改写不依赖它。
        # 这里不伪造规则证据，hits 留空，selection_reason 标明来源。
        if "protected_spans" not in para or not isinstance(para["protected_spans"], list):
            excluded.append({"para_id": pid, "reason": "protected_spans_missing_or_not_list"})
            continue
        prot = para["protected_spans"]
        if row.get("band") == "灰区" and gray_policy == "defer":
            style_hits = [h for h in hits if h["action_id"] in (13, 14)]
            other_hits = [h for h in hits if h["action_id"] not in (13, 14)]
            if other_hits or not style_hits:
                deferred.append({
                    "para_id": pid, "risk_before": row["fused"], "band": row["band"],
                    "hits": other_hits or hits, "protected_spans": prot,
                    "reason": "灰区不进入风险导向自动修改前排，需人工复核",
                })
            if not style_hits:
                continue
            # 绝对语体硬门禁只做确定性修复，不夹带灰区的其他改写动作。
            hits = style_hits
        item = {
            "para_id": pid, "round": plan_round, "risk_before": row["fused"],
            "band": row["band"], "chars": row["chars"], "hits": hits,
            "protected_spans": prot,
            "forbid": ["新增数据", "替换术语", "删引用", "口语化", "改动段落数", "同义词轮换"],
            "expected_delta": -0.25, "target": f"fused ≤ {target}",
            "rollback_to_v0": pid in regressed,
            "selection_reason": "explicit_scope" if scope_set is not None else "risk_threshold",
        }
        items.append(item)

    items.sort(key=lambda x: (-x["risk_before"], x["para_id"]))
    return {
        "round": plan_round, "base_tag": base_tag,
        "run_id": f"{digest(doc)[:16]}-r{plan_round}",
        "input_hash": digest(doc), "scope_filter": scope,
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "risk_threshold": risk_thr, "d1_threshold": d1_thr,
        "target": target, "target_value": target,
        "planned": len(items), "planned_chars": sum(i["chars"] for i in items),
        "r6_skipped": skipped_r6, "regressed_paras": regressed,
        "items": items, "deferred_items": deferred, "excluded": excluded,
    }


def write_md(plan: dict) -> str:
    lines = [f"# plan_v{plan['round']}\n"]
    lines.append(
        f"- 生成：{plan['generated_at']}｜基线 {plan.get('base_tag', 'v0')}｜"
        f"计划改 {plan['planned']} 段 / {plan['planned_chars']} 字｜目标 {plan['target']}"
    )
    if plan.get("scope_filter") is not None:
        lines.append(f"- 限定范围：{'、'.join(plan['scope_filter']) or '（空）'}（不携带历史段）")
    if plan.get("regressed_paras"):
        lines.append(f"- 先回滚 v0 再应用 delta：{'、'.join(plan['regressed_paras'])}")
    lines.append("")
    for it in plan["items"]:
        lines.append(f"## {it['para_id']}（risk_before {it['risk_before']:.2f} · {it['band']} · {it['chars']} 字）\n")
        for h in it["hits"]:
            a = h["automation"]
            lines.append(f"- **动作 {h['action_id']}**〔{h['strength']}｜{h['source']}｜{a['mode']}〕{h['pattern']} → {h['action']}")
            lines.append(f"  - 证据：{h['evidence']}；自动执行边界：{a['reason']}")
        lines.append(f"- 受保护片段：{' / '.join(it['protected_spans']) or '（空列表，允许）'}")
        lines.append("")
    if plan.get("deferred_items"):
        lines.append("## 灰区/人工队列\n")
        for it in plan["deferred_items"]:
            lines.append(f"- {it['para_id']}：{it['reason']}；动作 {[h['action_id'] for h in it['hits']]}")
    if plan.get("excluded"):
        lines.append("\n## 排除原因\n")
        for it in plan["excluded"]:
            lines.append(f"- {it['para_id']}：{it['reason']}")
    return "\n".join(lines) + "\n"


def build(cfg: dict, plan_round: int = 0, base_tag: str = "v0",
          scope: list[str] | None = None, root: str | Path | None = None) -> dict:
    return build_plan(cfg, plan_round, base_tag, scope, root)


def main():
    import sys
    import yaml

    rnd = int(sys.argv[1]) if len(sys.argv) > 1 else 0
    scope = sys.argv[2].split(",") if len(sys.argv) > 2 and sys.argv[2] else None
    base_tag = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else ("v0" if rnd == 0 else f"v{rnd - 1}")
    cfg = yaml.safe_load((ROOT / "00_config" / "sop.yaml").read_text(encoding="utf-8"))
    plan = build_plan(cfg, rnd, base_tag=base_tag, scope=scope)
    (ROOT / "04_plan").mkdir(parents=True, exist_ok=True)
    (ROOT / "04_plan" / f"plan_v{rnd}.json").write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")
    (ROOT / "04_plan" / f"plan_v{rnd}.md").write_text(write_md(plan), encoding="utf-8")
    print(f"plan_v{rnd}: {plan['planned']} 段 / {plan['planned_chars']} 字；灰区/人工 {len(plan['deferred_items'])} 段")
    for it in plan["items"]:
        print(f"  {it['para_id']} risk={it['risk_before']:.2f} hits={[h['action_id'] for h in it['hits']]}")


if __name__ == "__main__":
    main()
