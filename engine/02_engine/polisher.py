# -*- coding: utf-8 -*-
"""Step 3：确定性、保真、书面化的局部改写。

输入 plan_v{R}，输出 draft_v{R+1}。草稿同时提供 ``paras``（兼容旧接口）和
``delta``（显式新契约），二者都只含本轮真实改动，不复制历史段。任何需要新
证据、跨段语义判断或上下文重写的工作进入 unresolved，而不是凑修改率。
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import re
import time
from collections import Counter
from pathlib import Path

from planner import ACTION_AUTOMATION

ROOT = Path(__file__).resolve().parents[1]

FORMAL_MAP = {
    "接不住": "难以承接", "搞定": "完成", "踩坑": "遇到问题", "翻车": "出现失效",
    "白折腾": "形成无效投入", "撑起来": "提供支撑", "真的强": "表现较强",
    "拉满": "充分发挥", "这事儿": "该事项", "说白了": "具体而言",
    "讲真": "客观而言", "无语": "难以理解", "离谱": "明显异常",
    "摆烂": "消极应对", "拿捏": "准确掌握", "整活": "刻意设计",
}
INFLATION_MAP = {
    "至关重要": "重要", "极其重要": "重要", "不可忽视": "应予关注",
    "不可或缺": "必要",
}
TEMPLATE_DELETE = ("综上所述，", "综上所述,", "总而言之，", "总而言之,",
                   "值得注意的是，", "需要指出的是，")
EMPTY_END = re.compile(
    r"(?:具有广阔的应用前景|具有重要的意义|意义重大|值得(?:深入)?(?:探讨|研究))。"
)
CITATION = re.compile(
    r"\[\s*\d+(?:\s*[-–—,，]\s*\d+)*\s*\]|[（(][^（）()]{2,40}[,，]\s*(?:19|20)\d{2}[a-z]?[）)]"
)
NUMBER = re.compile(r"\d+(?:\.\d+)?\s*(?:%|％)?")
DASH = re.compile(r"——|—{2,}")


def load(path: Path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def digest(obj) -> str:
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _spans(text: str, protected: list[str], terms: list[str]) -> list[str]:
    candidates = [s for s in protected if isinstance(s, str) and s]
    candidates += [m.group(0) for m in CITATION.finditer(text)]
    candidates += [m.group(0) for m in NUMBER.finditer(text)]
    candidates += [t for t in terms if t and t in text]
    # 同时保护所有重复出现的位置，重叠时优先较长片段。
    occurrences = []
    for span in set(candidates):
        for m in re.finditer(re.escape(span), text):
            occurrences.append((m.start(), m.end(), span))
    occurrences.sort(key=lambda x: (x[0], -(x[1] - x[0])))
    accepted, end = [], -1
    for start, stop, span in occurrences:
        if start >= end:
            accepted.append(span)
            end = stop
    return accepted


def _mask(text: str, protected: list[str], terms: list[str]) -> tuple[str, dict[str, str]]:
    spans = _spans(text, protected, terms)
    occurrences = []
    for span in spans:
        for m in re.finditer(re.escape(span), text):
            occurrences.append((m.start(), m.end(), span))
    occurrences.sort(key=lambda x: (x[0], -(x[1] - x[0])))
    mapping, out, cursor = {}, [], 0
    for i, (start, end, span) in enumerate(occurrences):
        if start < cursor:
            continue
        token = f"\ue000{i}\ue001"
        out.append(text[cursor:start])
        out.append(token)
        mapping[token] = span
        cursor = end
    out.append(text[cursor:])
    return "".join(out), mapping


def _restore(text: str, mapping: dict[str, str]) -> str:
    for token, span in mapping.items():
        text = text.replace(token, span)
    if "\ue000" in text or "\ue001" in text:
        raise ValueError("protected placeholder was not restored")
    return text


def _split_semicolon(text: str) -> tuple[str, bool]:
    parts = text.split("；")
    if len(parts) < 2:
        return text, False
    # 只在两侧都是完整、非极短分句时改标点，不重排内容。
    if not all(len(p.strip("。！？，, ")) >= 8 for p in parts):
        return text, False
    return "。".join(p.rstrip("。") for p in parts[:-1]) + "。" + parts[-1], True


def _apply_action(text: str, aid: int) -> tuple[str, bool]:
    if aid in (1, 11):
        return _split_semicolon(text)
    if aid == 3:
        new = text
        for phrase in TEMPLATE_DELETE:
            new = new.replace(phrase, "")
        return new, new != text
    if aid == 7:
        new = EMPTY_END.sub("", text)
        return new, new != text
    if aid == 10:
        new = text
        for old, new_word in INFLATION_MAP.items():
            new = new.replace(old, new_word)
        return new, new != text
    if aid == 13:
        matches = list(DASH.finditer(text))
        if len(matches) < 2:
            return text, False
        out, cursor = [], 0
        for i, m in enumerate(matches):
            out.append(text[cursor:m.start()])
            out.append(m.group(0) if i == 0 else "，")
            cursor = m.end()
        out.append(text[cursor:])
        new = re.sub(r"，{2,}", "，", "".join(out))
        return new, new != text
    if aid == 14:
        new = text
        for old, new_word in FORMAL_MAP.items():
            new = new.replace(old, new_word)
        return new, new != text
    return text, False


def _counter_delta(before: str, after: str, rx: re.Pattern) -> bool:
    return Counter(m.group(0) for m in rx.finditer(before)) == Counter(m.group(0) for m in rx.finditer(after))


def build(plan_round: int, base_tag: str | None = None, root: str | Path | None = None) -> dict:
    root = Path(root) if root is not None else ROOT
    base_tag = base_tag or f"v{plan_round}"
    round_no = plan_round + 1
    tag = f"v{round_no}"
    plan = load(root / "04_plan" / f"plan_v{plan_round}.json")
    if plan.get("base_tag", base_tag) != base_tag:
        raise ValueError(f"base_tag mismatch: plan={plan.get('base_tag')} arg={base_tag}")
    original = load(root / "01_input" / "paras.json")
    base = original if base_tag == "v0" else load(root / "01_input" / f"stage_{base_tag}.json")
    orig_map = {p["para_id"]: p for p in original["paras"]}
    base_map = {p["para_id"]: p for p in base["paras"]}
    terms = list(original.get("terms", []))

    delta: dict[str, str] = {}
    states: dict[str, dict] = {}
    unresolved: list[dict] = []
    executions: list[dict] = []
    restored = [it["para_id"] for it in plan.get("items", []) if it.get("rollback_to_v0")]

    for item in plan.get("items", []):
        pid = item["para_id"]
        if pid not in base_map or pid not in orig_map:
            unresolved.append({"para_id": pid, "state": "UNVERIFIED", "reason": "unknown_para_id", "action_ids": []})
            continue
        source_para = orig_map[pid] if item.get("rollback_to_v0") else base_map[pid]
        before = source_para["text"]
        masked, mapping = _mask(before, item.get("protected_spans", []), terms)
        working = masked
        applied, item_unresolved = [], []
        for hit in item.get("hits", []):
            aid = int(hit["action_id"])
            working, changed = _apply_action(working, aid)
            mode, reason = ACTION_AUTOMATION.get(aid, ("manual", "未登记自动动作"))
            executions.append({
                "para_id": pid, "action_id": aid, "mode": mode,
                "status": "applied" if changed else "deferred", "reason": None if changed else reason,
            })
            if changed:
                applied.append(aid)
            else:
                state = "AUTHOR_INPUT_NEEDED" if aid in (2, 3, 6, 7, 8, 15, 16) else "UNVERIFIED"
                item_unresolved.append({
                    "para_id": pid, "action_id": aid, "state": state,
                    "reason": reason,
                })
        after = _restore(working, mapping)
        # 恢复后再次核对数字、引用和显式保护片段；任何破坏都退回原文并标问题。
        safe = _counter_delta(before, after, NUMBER) and _counter_delta(before, after, CITATION)
        missing = [s for s in item.get("protected_spans", []) if before.count(s) != after.count(s)]
        if not safe or missing:
            after = before
            applied = []
            item_unresolved.append({
                "para_id": pid, "action_id": None, "state": "UNVERIFIED",
                "reason": f"自动保真自检失败，已放弃本轮局部改写：missing={missing}",
            })
        if after != before:
            delta[pid] = after
        unresolved.extend(item_unresolved)
        if any(x["state"] == "AUTHOR_INPUT_NEEDED" for x in item_unresolved):
            state = "AUTHOR_INPUT_NEEDED"
        elif item_unresolved:
            state = "UNVERIFIED"
        else:
            state = "VERIFIED"
        states[pid] = {
            "state": state, "changed": after != before, "applied_actions": applied,
            "rollback_to_v0": bool(item.get("rollback_to_v0")),
        }

    draft = {
        "round": round_no, "plan_round": plan_round, "base_tag": base_tag, "tag": tag,
        "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "editor": "deterministic-local-polisher-v1 (protected-span safe subset)",
        "input_hash": digest(base), "run_id": f"{digest(base)[:16]}-r{round_no}",
        "paras": delta, "delta": delta, "changed": sorted(delta),
        "states": states, "unresolved": unresolved, "executions": executions,
        "restored_paras": restored,
    }
    out = root / "05_draft" / f"draft_{tag}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(draft, ensure_ascii=False, indent=2), encoding="utf-8")
    return draft


def main():
    parser = argparse.ArgumentParser(description="deterministic SOP polisher")
    parser.add_argument("plan_round", type=int)
    parser.add_argument("--base-tag", default=None)
    args = parser.parse_args()
    draft = build(args.plan_round, args.base_tag)
    print(json.dumps({
        "draft": f"draft_v{draft['round']}.json", "delta": sorted(draft["delta"]),
        "unresolved": len(draft["unresolved"]), "states": draft["states"],
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
