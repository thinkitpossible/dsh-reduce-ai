# -*- coding: utf-8 -*-
"""在 review 之后生成台账：紧邻前版 diff、change_log 与全文 draft 视图。"""
from __future__ import annotations

import difflib
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load(path: Path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def digest(obj) -> str:
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def document_hash(doc: dict) -> str:
    return digest({k: v for k, v in doc.items() if k != "stage_hash"})


def ratio(before: str, after: str) -> float:
    if not before and not after:
        return 0.0
    return round(1 - difflib.SequenceMatcher(None, before, after).ratio(), 4)


def build(round_no: int, root: str | Path | None = None) -> dict:
    root = Path(root) if root is not None else ROOT
    tag = f"v{round_no}"
    prev_tag = "v0" if round_no == 1 else f"v{round_no - 1}"
    stage_path = root / "01_input" / f"stage_{tag}.json"
    if not stage_path.exists():
        raise FileNotFoundError(f"缺少最终全文 stage：{stage_path}")
    current = load(stage_path)
    previous = load(root / "01_input" / "paras.json") if prev_tag == "v0" else load(root / "01_input" / f"stage_{prev_tag}.json")
    draft = load(root / "05_draft" / f"draft_{tag}.json")
    review_path = root / "06_review" / f"review_v{round_no}.json"
    if not review_path.exists():
        raise FileNotFoundError(f"台账必须先复核：{review_path}")
    review = load(review_path)
    if int(review.get("round", -1)) != round_no:
        raise ValueError(f"review 轮次陈旧：{review.get('round')} != {round_no}")
    if review.get("stage_hash") not in (None, document_hash(current)):
        raise ValueError("review.stage_hash 与本轮最终 stage 不一致，拒绝生成台账")
    if review.get("input_hash") not in (None, current.get("input_hash")):
        raise ValueError("review.input_hash 与本轮 stage 不一致")
    plan = load(root / "04_plan" / f"plan_v{round_no - 1}.json")
    pmap = {item["para_id"]: item for item in plan.get("items", [])}
    gate_path = root / "07_gate" / f"gate_round{round_no - 1}.json"
    prior_gate = load(gate_path) if round_no > 1 and gate_path.exists() else {}

    prev = {p["para_id"]: p for p in previous["paras"]}
    curr = {p["para_id"]: p for p in current["paras"]}
    if list(prev) != list(curr):
        raise ValueError("相邻 stage 的段落 ID/顺序不一致")
    entries = []
    for pid in prev:
        before, after = prev[pid]["text"], curr[pid]["text"]
        if before == after:
            continue
        sm = difflib.SequenceMatcher(None, before, after)
        ops = [(op, before[i1:i2], after[j1:j2]) for op, i1, i2, j1, j2 in sm.get_opcodes() if op != "equal"]
        item = pmap.get(pid)
        restored = pid in prior_gate.get("regressed_paras", []) or pid in current.get("restored_paras", [])
        reason = "；".join(f"action {h['action_id']} {h['pattern']}" for h in (item or {}).get("hits", []))
        if restored:
            reason = "先恢复 v0，再应用本轮 delta" + (f"；{reason}" if reason else "")
        if not reason:
            reason = "未立项或回滚产生的真实相邻版本差异（应回 Step 2）"
        entries.append({
            "para_id": pid, "round": round_no, "base_tag": prev_tag, "tag": tag,
            "planned": item is not None, "plan_ref": f"plan_v{round_no - 1}.json" if item else None,
            "original": before, "revised": after, "restored_from_v0": restored,
            "changed_chars": sum(max(len(a), len(b)) for _, a, b in ops),
            "change_ratio": ratio(before, after), "reason": reason,
            "evidence_affected": [f"{s} 多重集未动" for s in (item or {}).get("protected_spans", [])],
            "state": review.get("per_para", {}).get(pid, {}).get("state", "UNVERIFIED"),
            "ops": [{"op": op, "from": a, "to": b} for op, a, b in ops],
        })

    log = {
        "round": round_no, "tag": tag, "base_tag": prev_tag,
        "input_hash": current.get("input_hash"), "stage_hash": document_hash(current),
        "run_id": f"{current.get('input_hash', digest(current))[:16]}-r{round_no}",
        "entries": entries, "total_changed_chars": sum(e["changed_chars"] for e in entries),
        "changed_ids": [e["para_id"] for e in entries],
    }
    out_dir = root / "05_draft"
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / f"change_log_v{round_no}.json").write_text(json.dumps(log, ensure_ascii=False, indent=2), encoding="utf-8")
    (out_dir / "change_log.json").write_text(json.dumps(log, ensure_ascii=False, indent=2), encoding="utf-8")

    lines = [f"# diff {prev_tag} → {tag}（紧邻前版）\n"]
    for entry in entries:
        lines.append(f"## {entry['para_id']}（改 {entry['change_ratio']:.1%} · {entry['state']}）\n")
        lines.append("```diff")
        for op in entry["ops"]:
            if op["from"]:
                lines.append(f"- {op['from']}")
            if op["to"]:
                lines.append(f"+ {op['to']}")
        lines.append("```\n")
        lines.append(f"- 依据：{entry['reason']}")
        lines.append(f"- 受保护片段：{' / '.join(entry['evidence_affected']) or '（无）'}\n")
    (out_dir / f"diff_{prev_tag}_{tag}.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    outlines = [f"# draft_{tag} · 最终 stage 全文视图\n"]
    changed = set(log["changed_ids"])
    for p in current["paras"]:
        if p.get("kind") == "heading":
            outlines.append(f"\n## {p['text']}")
        else:
            mark = " [改]" if p["para_id"] in changed else ""
            outlines.append(f"\n<!-- {p['para_id']} {p['kind']} {len(p['text'])}字{mark} -->")
            outlines.append(p["text"])
    (out_dir / f"draft_{tag}.md").write_text("\n".join(outlines) + "\n", encoding="utf-8")
    return log


def main():
    round_no = int(sys.argv[1]) if len(sys.argv) > 1 else 1
    log = build(round_no)
    print(f"change_log: {len(log['entries'])} 段真实 delta / {log['total_changed_chars']} 字；diff={log['base_tag']}→{log['tag']}")


if __name__ == "__main__":
    main()
