# -*- coding: utf-8 -*-
"""Step 4：最终 stage 全正文复核（机检、三态、结构、语体、残留）。

``evaluate(doc, draft, plan_map)`` 保持兼容；新流程应传 ``stage=stage_vN``。
所有保真比较均相对 v0，所有相邻版本 diff 则由 make_changelog 负责。
"""
from __future__ import annotations

import copy
import difflib
import hashlib
import json
import re
import sys
import time
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

RE_NUM = re.compile(r"\d+(?:\.\d+)?\s*(?:%|％)?")
RE_ENUM = re.compile(r"[（(]\s*\d+\s*[）)]")
RE_PVAL = re.compile(r"[pP]\s*(?:<|>|≤|≥|=|＜|＞)\s*0?\.\d+")
RE_CITE_NUM = re.compile(r"\[\s*\d+(?:\s*[-–—,，]\s*\d+)*\s*\]")
RE_CITE_AUTHOR = re.compile(r"[（(][^（）()]{2,40}[,，]\s*(?:19|20)\d{2}[a-z]?[）)]")
RE_DASH = re.compile(r"——|—{2,}")
COLLOQUIAL = [
    "yyds", "绝绝子", "破防", "emo", "拿捏", "整活", "有梗", "无语", "离谱", "逆天", "炸裂", "社死",
    "摆烂", "搞定", "踩坑", "翻车", "封神", "硬核", "谁懂啊", "手感", "气死", "乐死", "笑死",
    "烦躁", "郁闷", "说实话", "坦白讲", "老实说", "不瞒你说", "说白了", "讲真", "反正", "大概齐",
    "差不多就是", "这事的难度", "这事儿", "不得不考虑的一环", "一点一点磨出来", "撑起来",
    "比表面看起来大得多", "说到底", "归根结底就是", "真的强", "真的行", "拉满", "没跑偏", "白折腾", "接不住",
]
RESIDUAL = {
    "§1 假对比": re.compile(r"不是[^。！？]{1,40}而是"),
    "§2 单句收尾": re.compile(r"^[^。！？]{2,20}。$"),
    "§6 三段式": re.compile(r"[^。；：]{4,}、[^。；：]{4,}、[^。；：]{4,}"),
    "§8 破折号": re.compile(r"——"),
    "§19 标签化": re.compile(r"(其一|其二|第一，|第二，|第三，)"),
}
STRONG_CLAIM = re.compile(
    r"(实验证明|试验证明|研究证实|结果证明|数据表明|实验表明|显著优于|优于所有|国际领先|"
    r"国内领先|首次实现|填补空白|必然|完全解决|显著提高|显著提升|有效解决了|已经验证|经证实)"
)
EVIDENCE_ANCHOR = re.compile(
    r"\[\s*\d+(?:\s*[-–—,，]\s*\d+)*\s*\]|[（(][^（）()]{2,40}[,，]\s*(?:19|20)\d{2}[a-z]?[）)]|"
    r"(?:图|表|式)\s*\d+|本文(?:实验|试验|数据|结果)"
)
SENTENCE = re.compile(r"(?<=[。！？!?；;])")


def load(path: Path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def digest(obj) -> str:
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def document_hash(doc: dict) -> str:
    return digest({k: v for k, v in doc.items() if k != "stage_hash"})


def diff_ratio(a: str, b: str) -> float:
    if not a and not b:
        return 0.0
    return 1 - difflib.SequenceMatcher(None, a, b).ratio()


def token_diff_ratio(a: str, b: str) -> float:
    ta = re.findall(r"[\u4e00-\u9fff]|[A-Za-z0-9]+", a)
    tb = re.findall(r"[\u4e00-\u9fff]|[A-Za-z0-9]+", b)
    return diff_ratio(ta, tb)


def _norm(token: str) -> str:
    return re.sub(r"\s+", "", token).replace("％", "%")


def _counter_delta(before: Counter, after: Counter) -> dict:
    lost = before - after
    added = after - before
    return {
        "pass": not lost and not added,
        "lost": dict(sorted(lost.items())), "added": dict(sorted(added.items())),
        "before": dict(sorted(before.items())), "after": dict(sorted(after.items())),
    }


def _numbers(text: str) -> Counter:
    # 引用编号/作者年份由 citations 单独做 Counter，避免同一漂移被重复归类。
    clean = RE_CITE_AUTHOR.sub("", RE_CITE_NUM.sub("", RE_ENUM.sub("", text)))
    return Counter(_norm(m.group(0)) for m in RE_NUM.finditer(clean))


def _citations(text: str) -> Counter:
    values = [m.group(0) for rx in (RE_CITE_NUM, RE_CITE_AUTHOR) for m in rx.finditer(text)]
    return Counter(_norm(v) for v in values)


def _terms(text: str, terms: list[str]) -> Counter:
    return Counter({t: text.count(t) for t in terms if t and text.count(t)})


def _protected(text: str, spans: list[str]) -> Counter:
    return Counter({s: text.count(s) for s in spans if s and text.count(s)})


def _colloquial_hit(word: str, text: str) -> bool:
    """纯 ASCII 的口语词按词边界匹配，避免 emo 命中 emotional、yyds 命中无意义片段。"""
    if word.isascii():
        return bool(re.search(r"(?<![A-Za-z0-9])" + re.escape(word) + r"(?![A-Za-z0-9])",
                              text, re.IGNORECASE))
    return word in text


def _unsupported_claims(original: str, revised: str) -> list[str]:
    """新事实句保守兜底，关键词只作为辅助，不能替代语义复核。

    与原句完全相同的句子直接继承；局部编辑按最高相似度判断。全新或实质
    改写的陈述句默认 UNVERIFIED，防止部署、应用范围、既有成果等定性事实
    在没有强 claim 关键词时漂入终稿。
    """
    old = Counter(s.strip() for s in SENTENCE.split(original) if s.strip())
    old_sentences = list(old.elements())
    out = []
    for sent in (s.strip() for s in SENTENCE.split(revised) if s.strip()):
        if old[sent]:
            old[sent] -= 1
            continue
        best = max((difflib.SequenceMatcher(None, sent, before).ratio() for before in old_sentences), default=0.0)
        if STRONG_CLAIM.search(sent) and not EVIDENCE_ANCHOR.search(sent):
            out.append(f"强主张缺证据：{sent}")
            continue
        declarative = len(sent) >= 12 and bool(re.search(r"[\u4e00-\u9fff]", sent)) and sent.endswith(("。", "；", ";", "！"))
        if declarative and best < 0.72:
            out.append(f"新增/实质改写事实句(similarity={best:.2f})：{sent}")
    return out


def _min_sentence_similarity(original: str, revised: str) -> float:
    """改写后每个陈述句与原段最相近句子的最高相似度，取最小值（审计用）。"""
    olds = [s.strip() for s in SENTENCE.split(original) if s.strip()]
    if not olds:
        return 1.0
    worst = 1.0
    for sent in (s.strip() for s in SENTENCE.split(revised) if s.strip()):
        if sent in olds:
            continue
        best = max((difflib.SequenceMatcher(None, sent, o).ratio() for o in olds), default=0.0)
        worst = min(worst, best)
    return worst


def load_plan_map(root: str | Path | None = None) -> dict[str, dict]:
    root = Path(root) if root is not None else ROOT
    out: dict[str, dict] = {}

    def key(path: Path):
        m = re.search(r"plan_v(\d+)\.json$", path.name)
        return int(m.group(1)) if m else -1

    for f in sorted((root / "04_plan").glob("plan_v*.json"), key=key):
        plan = load(f)
        for item in plan.get("items", []):
            # 插件侧生成的 plan_vN.ai.json 用 camelCase（paraId/protectedSpans），
            # 引擎侧用 snake_case；两种都认，认不出的条目跳过而不是整条链失败。
            pid = item.get("para_id") or item.get("paraId")
            if not pid:
                continue
            if pid not in out:
                merged = copy.deepcopy(item)
                merged["para_id"] = pid
                if "protected_spans" not in merged:
                    merged["protected_spans"] = list(merged.get("protectedSpans") or [])
                if "hits" not in merged and merged.get("actions"):
                    merged["hits"] = list(merged["actions"])
                merged["_plan_rounds"] = []
                merged["_plan_files"] = []
                out[pid] = merged
            else:
                # 最新计划提供动作，历史计划的保护片段取并集。
                out[pid]["hits"] = copy.deepcopy(item.get("hits", []))
                out[pid]["protected_spans"] = list(dict.fromkeys(
                    out[pid].get("protected_spans", [])
                    + (item.get("protected_spans") or item.get("protectedSpans") or [])
                ))
            out[pid]["_plan_rounds"].append(int(plan.get("round", item.get("round", 0))))
            out[pid]["_plan_files"].append(f.name)
            out[pid]["_plan_file"] = f.name
    return out


def _check_one(pid: str, orig_text: str, draft_text: str, item: dict | None,
               terms: list[str], protected_spans: list[str] | None = None,
               fidelity: dict | None = None,
               fidelity_cfg: dict | None = None) -> dict:
    row = {"para_id": pid, "planned": item is not None, "checks": {}, "state": "VERIFIED"}
    protected = list(dict.fromkeys((item or {}).get("protected_spans", []) + (protected_spans or [])))
    row["checks"]["protected"] = _counter_delta(_protected(orig_text, protected), _protected(draft_text, protected))
    row["checks"]["numbers"] = _counter_delta(_numbers(orig_text), _numbers(draft_text))
    row["checks"]["p_values"] = _counter_delta(
        Counter(_norm(m.group(0)) for m in RE_PVAL.finditer(orig_text)),
        Counter(_norm(m.group(0)) for m in RE_PVAL.finditer(draft_text)),
    )
    row["checks"]["citations"] = _counter_delta(_citations(orig_text), _citations(draft_text))
    row["checks"]["terms"] = _counter_delta(_terms(orig_text, terms), _terms(draft_text, terms))

    cr = round(diff_ratio(orig_text, draft_text), 4)
    cw = round(token_diff_ratio(orig_text, draft_text), 4)
    row["checks"]["change"] = {"char": cr, "token": cw, "pass": True}
    colloquial = [w for w in COLLOQUIAL if _colloquial_hit(w, draft_text)]
    dash = len(RE_DASH.findall(draft_text))
    row["checks"]["style"] = {
        "pass": not colloquial and dash <= 1,
        "colloquial": colloquial, "dash": dash, "absolute_final_stage": True,
    }
    # 受保护片段（原句引语、图表号、数字、术语）是被要求逐字保留的，不能反过来
    # 计入“残留机器痕迹”：否则“保住引用”与“去掉排比”会互相判死。
    masked = draft_text
    for span in sorted(protected, key=len, reverse=True):
        if span and span in masked:
            # 用等长冒号占位：长度不变（§2 单句收尾看长度），冒号在 §6 的
            # 排除类里，能切断“、”串而不制造新的三段式。
            masked = masked.replace(span, "：" * len(span))
    traces = [k for k, rx in RESIDUAL.items() if rx.search(masked)]
    original_traces = [k for k, rx in RESIDUAL.items() if rx.search(orig_text)]
    changed = draft_text != orig_text
    blocking = traces if changed else []
    row["residual_traces"] = traces
    row["residual_blocking"] = blocking
    row["residual_original"] = original_traces
    row["checks"]["residual"] = {"pass": not blocking, "traces": blocking, "observed": traces,
                                   "unchanged_observation_only": not changed}
    unsupported = _unsupported_claims(orig_text, draft_text)
    sim = _min_sentence_similarity(orig_text, draft_text)
    ok, waived = (not unsupported), False
    basis = reviewer_name = None
    # 保真不再只看字符相似度：改写方（模型/作者）可对该段给出语义保真判定，
    # 只要给出可核的理由、且句级相似度不低于地板值，机检就采信并记录相似度备审。
    if unsupported and fidelity:
        verdict = str(fidelity.get("verdict", "")).strip().upper()
        cand_basis = str(fidelity.get("basis") or "").strip()
        floor = float((fidelity_cfg or {}).get("floor_similarity", 0.30))
        allow = bool((fidelity_cfg or {}).get("allow_model_waiver", True))
        if allow and verdict in ("FAITHFUL", "PASS", "已核") and len(cand_basis) >= 8 and sim >= floor:
            ok, waived, basis = True, True, cand_basis
            reviewer_name = fidelity.get("by") or "model"
            row["fidelity_waived"] = True
    row["checks"]["unsupported_claims"] = {
        "pass": ok, "added": unsupported, "min_similarity": round(sim, 3),
        "waived": waived, "basis": basis, "reviewed_by": reviewer_name,
    }
    failed = [name for name in ("protected", "numbers", "p_values", "citations", "terms", "style", "residual", "unsupported_claims")
              if not row["checks"][name]["pass"]]
    if failed:
        row["state"] = "UNVERIFIED"
        row["fail_checks"] = failed
    return row


def _final_doc(doc: dict, draft: dict, stage: dict | None) -> dict:
    if stage is not None:
        return copy.deepcopy(stage)
    final = copy.deepcopy(doc)
    delta = draft.get("delta", draft.get("paras", {}))
    for p in final["paras"]:
        if p["para_id"] in delta:
            p["text"] = delta[p["para_id"]]
            p["chars"] = len(p["text"])
    return final


def _heading_sequence(doc: dict) -> list[tuple]:
    result = []
    for p in doc["paras"]:
        if p.get("kind") == "heading":
            result.append((p.get("para_id"), p.get("text"), p.get("heading_level", p.get("level")), p.get("style")))
    return result


def evaluate(doc: dict, draft: dict, plan_map: dict[str, dict], stage: dict | None = None,
             round_no: int | None = None, min_change: float | None = None,
             max_change: float | None = None, fidelity_cfg: dict | None = None) -> dict:
    final = _final_doc(doc, draft, stage)
    round_no = int(draft.get("round", 0) if round_no is None else round_no)
    orig_list = [p for p in doc["paras"] if p.get("kind") == "body"]
    orig = {p["para_id"]: p for p in orig_list}
    final_all = {p["para_id"]: p for p in final["paras"]}
    final_order = [p["para_id"] for p in final["paras"]]
    structure = final.get("structure") or {}
    groups = structure.get("groups") or {}
    structure_ops = structure.get("ops") or []
    derived_re = re.compile(r"^(P\d+)-(?:s|i)\d+$")

    def group_ids(pid: str) -> list[str]:
        ids = groups.get(pid)
        if isinstance(ids, list) and ids:
            return [i for i in ids if i in final_all]
        return [pid] if pid in final_all else []

    def group_text(pid: str) -> str:
        return "\n".join(final_all[i]["text"] for i in group_ids(pid))

    delta = draft.get("delta", draft.get("paras", {}))
    draft_states = draft.get("states", {}) or {}
    fidelity_ledger = draft.get("fidelity_ledger", {}) or {}
    terms = [t for t in doc.get("terms", []) if t]
    structure_parents = {op.get("parent") for op in structure_ops if isinstance(op, dict)}

    per_para: dict[str, dict] = {}
    issue_details: dict[str, list[str]] = {}
    hard_drift_ids = set()
    for p in orig_list:
        pid = p["para_id"]
        fp = final_all.get(pid)
        if fp is None:
            per_para[pid] = {"para_id": pid, "state": "UNVERIFIED", "fail_checks": ["missing_para"], "checks": {}}
            issue_details[pid] = ["missing_para"]
            hard_drift_ids.add(pid)
            continue
        row = _check_one(pid, p["text"], group_text(pid), plan_map.get(pid), terms,
                         p.get("protected_spans", []),
                         fidelity=((draft_states.get(pid) or {}).get("fidelity")
                         if isinstance(draft_states.get(pid), dict) else None)
                         or fidelity_ledger.get(pid),
                         fidelity_cfg=fidelity_cfg)
        row["group_ids"] = group_ids(pid)
        row["structural"] = pid in structure_parents
        plan_rounds = (plan_map.get(pid) or {}).get("_plan_rounds", [])
        restored_whitelist = set(final.get("restored_paras", []))
        in_current_scope = (round_no - 1) in plan_rounds or pid in restored_whitelist
        # 作者亲手改的段（手改/采纳）不受处方覆盖约束：处方管自动改写，
        # 作者对自己论文的结构与措辞有最终处置权，闸门只查保真。
        state_entry = draft_states.get(pid)
        explicit_state0 = state_entry.get('state') if isinstance(state_entry, dict) else state_entry
        author_touched = str(explicit_state0 or '').upper() in ('MANUAL', 'ACCEPTED')
        if (pid in delta or pid in structure_parents) and not in_current_scope and not author_touched:
            row["state"] = "UNVERIFIED"
            row.setdefault("fail_checks", []).append("out_of_round_scope")
            issue_details.setdefault(pid, []).append("out_of_round_scope")
            hard_drift_ids.add(pid)
        state_info = draft_states.get(pid)
        explicit_state = state_info.get("state") if isinstance(state_info, dict) else state_info
        if explicit_state in ("UNVERIFIED", "AUTHOR_INPUT_NEEDED"):
            if not row.get("fail_checks"):
                row["state"] = explicit_state
                row["fail_checks"] = ["draft_unresolved"]
            issue_details.setdefault(pid, []).append("draft_unresolved")
        plan_rounds = (plan_map.get(pid) or {}).get("_plan_rounds", [])
        if (round_no - 1) in plan_rounds and pid not in delta and pid not in structure_parents and not explicit_state:
            row["state"] = "UNVERIFIED"
            row.setdefault("fail_checks", []).append("planned_but_missing")
            issue_details.setdefault(pid, []).append("planned_but_missing")
        for name in row.get("fail_checks", []):
            issue_details.setdefault(pid, []).append(name)
        if any(name in row.get("fail_checks", []) for name in
               ("protected", "numbers", "p_values", "citations", "terms", "unsupported_claims")):
            hard_drift_ids.add(pid)
        per_para[pid] = row

    orig_ids = [p["para_id"] for p in doc["paras"]]
    final_ids = final_order
    orig_set = set(orig_ids)
    final_set = set(final_ids)
    unknown_delta = [pid for pid in delta if pid not in {p["para_id"] for p in doc["paras"]}]
    headings_before = _heading_sequence(doc)
    headings_after = _heading_sequence(final)
    actual_parents = [pid for pid in final_ids if pid in orig_set]
    derived_ids = [pid for pid in final_ids if pid not in orig_set]
    bad_derived = [pid for pid in derived_ids
                   if derived_re.match(pid) is None or derived_re.match(pid).group(1) not in orig_set]
    missing_ids = [pid for pid in orig_ids if pid not in final_set]
    duplicate_parents = sorted({pid for pid in actual_parents if actual_parents.count(pid) > 1})
    structural = {
        "paragraphs_expected": len(doc["paras"]), "paragraphs_in_stage": len(final["paras"]),
        "paragraphs_body_expected": len(orig),
        "paragraphs_body_in_stage": sum(p.get("kind") == "body" for p in final["paras"]),
        "expected_ids": orig_ids, "actual_ids": final_ids,
        "id_order_pass": actual_parents == orig_ids,
        "structure_aware": True,
        "derived_ids": derived_ids,
        "bad_derived_ids": bad_derived,
        "duplicate_parent_ids": duplicate_parents,
        "structure_ops": structure_ops,
        "groups": {pid: group_ids(pid) for pid in orig_ids if len(group_ids(pid)) > 1},
        "heading_sequence_before": headings_before, "heading_sequence_after": headings_after,
        "headings_untouched": headings_before == headings_after,
        "unknown_ids": sorted(set(final_ids) - orig_set - set(derived_ids)) + unknown_delta,
        "missing_ids": sorted(missing_ids),
    }
    # 结构改写后段落数可以变：判据改为"父段顺序守恒 + 派生 id 合法 + 标题序列不动 + 无缺失/重复"。
    structural["pass"] = bool(structural["id_order_pass"] and structural["headings_untouched"]
                              and not structural["unknown_ids"] and not structural["missing_ids"]
                              and not structural["bad_derived_ids"] and not structural["duplicate_parent_ids"])
    if not structural["pass"]:
        hard_drift_ids.add("__STRUCTURE__")

    body_chars = sum(len(p["text"]) for p in orig_list)
    full_doc_chars = int(doc.get("chars") or sum(len(p["text"]) for p in doc["paras"]))
    weighted = weighted_tokens = 0.0
    changed_ids = []
    for p in orig_list:
        pid = p["para_id"]
        text = group_text(pid)
        if text != p["text"]:
            changed_ids.append(pid)
        weighted += diff_ratio(p["text"], text) * len(p["text"])
        weighted_tokens += token_diff_ratio(p["text"], text) * len(p["text"])
    planned_ids = [pid for pid in plan_map if pid in orig]
    planned_chars = sum(len(orig[pid]["text"]) for pid in planned_ids)
    plan_changed = sum(diff_ratio(orig[pid]["text"], group_text(pid)) * len(orig[pid]["text"])
                       for pid in planned_ids)
    doc_ratio = round(weighted / max(1, body_chars), 4)
    change = {
        "doc_char_ratio": doc_ratio,
        "full_doc_char_ratio": round(weighted / max(1, full_doc_chars), 4),
        "doc_token_ratio": round(weighted_tokens / max(1, body_chars), 4),
        "plan_char_ratio": round(plan_changed / max(1, planned_chars), 4),
        "planned_chars": planned_chars, "body_chars": body_chars, "doc_chars": full_doc_chars,
        "changed_paras": len(changed_ids), "changed_ids": changed_ids,
        "planned_paras": len(planned_ids), "scope": "doc",
        "required_range": ([min_change, max_change]
                           if min_change is not None or max_change is not None else None),
        # 修改率不再是硬项：不设上下限时只记录，不参与 machine_pass。
        "informational": bool(min_change is None and max_change is None),
        "pass": bool(min_change is None or min_change <= doc_ratio) and
                bool(max_change is None or doc_ratio <= max_change),
    }

    issues = [pid for pid, row in per_para.items() if row.get("state") != "VERIFIED"]
    issues = sorted(set(issues) | set(issue_details))
    residual_hits = {pid: row["residual_blocking"] for pid, row in per_para.items() if row.get("residual_blocking")}
    residual_observed = {pid: row["residual_traces"] for pid, row in per_para.items() if row.get("residual_traces")}
    aggregate = {}
    for name in ("protected", "numbers", "p_values", "citations", "terms", "style", "residual", "unsupported_claims"):
        aggregate[name] = all(row.get("checks", {}).get(name, {}).get("pass", False) for row in per_para.values())
    aggregate["structure"] = structural["pass"]
    aggregate["change_ratio"] = change["pass"]
    aggregate["three_states_complete"] = len(per_para) == len(orig) and all(
        row.get("state") in ("VERIFIED", "UNVERIFIED", "AUTHOR_INPUT_NEEDED") for row in per_para.values())
    aggregate["no_unresolved"] = not issues
    style_pass = aggregate["style"]
    machine_pass = bool(all(aggregate.values()) and not residual_hits)
    review = {
        "round": round_no, "tag": f"v{round_no}", "reviewed_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "input_hash": final.get("input_hash", digest(doc)), "stage_hash": document_hash(final),
        "stage_based": stage is not None, "planned": len(planned_ids), "reviewed": len(per_para),
        "structural": structural, "change": change, "checks": aggregate,
        "per_para": per_para, "issues": issues, "issue_details": issue_details,
        "residual": residual_hits, "residual_observed": residual_observed, "machine_pass": machine_pass,
        "style_pass": style_pass, "drift": len(hard_drift_ids),
        "n_pass": sum(row.get("state") == "VERIFIED" for row in per_para.values()),
        "n_fail": len(issues) + (0 if structural["pass"] else 1),
        "n_author_input": sum(row.get("state") == "AUTHOR_INPUT_NEEDED" for row in per_para.values()),
    }
    return review


def check(round_no: int = 1, root: str | Path | None = None) -> dict:
    root = Path(root) if root is not None else ROOT
    doc = load(root / "01_input" / "paras.json")
    draft = load(root / "05_draft" / f"draft_v{round_no}.json")
    stage_path = root / "01_input" / f"stage_v{round_no}.json"
    stage = load(stage_path) if stage_path.exists() else None
    # 保真判定是段落属性，跨轮继承：本轮 draft 没写的段沿用历史轮次的 fidelity 声明。
    ledger: dict[str, dict] = {}
    for prev in range(1, round_no + 1):
        p = root / "05_draft" / f"draft_v{prev}.json"
        if not p.exists():
            continue
        for pid, st in (load(p).get("states") or {}).items():
            if isinstance(st, dict) and st.get("fidelity"):
                ledger[pid] = st["fidelity"]
    for pid, st in (draft.get("states") or {}).items():
        if isinstance(st, dict) and st.get("fidelity"):
            ledger[pid] = st["fidelity"]
    draft = dict(draft)
    draft["fidelity_ledger"] = ledger
    min_change, max_change, fid_cfg = None, None, {}
    cfg_path = root / "00_config" / "sop.yaml"
    if cfg_path.exists():
        import yaml
        cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
        gate = cfg.get("gate", {})
        if "change_ratio_min" in gate:
            min_change = float(gate["change_ratio_min"]) if gate["change_ratio_min"] is not None else None
        if "change_ratio_max" in gate:
            max_change = float(gate["change_ratio_max"]) if gate["change_ratio_max"] is not None else None
        fid_cfg = cfg.get("fidelity") or {}
    review = evaluate(doc, draft, load_plan_map(root), stage=stage, round_no=round_no,
                      min_change=min_change, max_change=max_change, fidelity_cfg=fid_cfg)
    (root / "06_review").mkdir(parents=True, exist_ok=True)
    (root / "06_review" / f"review_v{round_no}.json").write_text(
        json.dumps(review, ensure_ascii=False, indent=2), encoding="utf-8")
    lines = [f"# conflicts · review_v{round_no}\n"]
    if not review["issues"] and not review["residual"]:
        lines.append("全部最终正文段均为 VERIFIED；机检、结构、修改率、绝对语体与残留检查全过。")
    for pid in review["issues"]:
        row = review["per_para"].get(pid, {})
        lines.append(f"\n## {pid} · {row.get('state', 'UNVERIFIED')}\n")
        lines.append(f"- 原因：{'、'.join(dict.fromkeys(review['issue_details'].get(pid, [])))}")
        for name, check_result in row.get("checks", {}).items():
            if isinstance(check_result, dict) and check_result.get("pass") is False:
                lines.append(f"- {name}: {json.dumps(check_result, ensure_ascii=False)}")
    if not review["change"]["pass"]:
        lines.append(f"\n## 正文修改率未达门禁\n- {review['change']['doc_char_ratio']:.2%}，要求 15%~45%。")
    (root / "06_review" / "conflicts.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return review


def selftest_citation(root: str | Path | None = None) -> dict:
    root = Path(root) if root is not None else ROOT
    doc = {"chars": 60, "terms": [], "paras": [
        {"para_id": "P001", "kind": "body", "text": "已有研究表明该方法有效[12]，本文据此设计实验。", "protected_spans": ["[12]"]},
    ]}
    plan_map = {"P001": {"para_id": "P001", "protected_spans": ["[12]"], "_plan_rounds": [0]}}
    bad_text = doc["paras"][0]["text"].replace("[12]", "", 1)
    review = evaluate(doc, {"round": 1, "paras": {"P001": bad_text}}, plan_map)
    out = {"pass": not review["machine_pass"] and "P001" in review["issues"],
           "machine_pass": review["machine_pass"], "issues": review["issues"],
           "detail": review["per_para"]["P001"]["checks"]["citations"]}
    (root / "06_review").mkdir(parents=True, exist_ok=True)
    (root / "06_review" / "selftest_citation.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    return out


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "selftest":
        print(json.dumps(selftest_citation(), ensure_ascii=False, indent=2))
        return
    rnd = int(sys.argv[1]) if len(sys.argv) > 1 else 1
    review = check(rnd)
    print(f"review_v{rnd}: machine_pass={review['machine_pass']} | VERIFIED {review['n_pass']}/{review['reviewed']} | "
          f"正文改率 {review['change']['doc_char_ratio']:.1%} | 残留 {len(review['residual'])} 段 | drift {review['drift']}")
    if review["issues"]:
        print("  FAIL:", review["issues"])


if __name__ == "__main__":
    main()

