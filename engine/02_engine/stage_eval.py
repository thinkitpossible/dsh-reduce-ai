# -*- coding: utf-8 -*-
"""由紧邻前版 stage + 本轮真实 delta 生成全文 stage 与增量检测报告。

D1 可全量重算；D2a/D2b/D3 只重算最终文本相对紧邻前版发生变化的段。回归段
先恢复 v0，再应用本轮 delta；回滚本身造成文本变化时也属于真实重算集合。
"""
from __future__ import annotations

import copy
import hashlib
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

ROOT = Path(__file__).resolve().parents[1]
CHANNELS = ("d2a", "d2b", "d3")


def load(path: Path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def save(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")


def digest(obj) -> str:
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def document_hash(doc: dict) -> str:
    core = {k: v for k, v in doc.items() if k != "stage_hash"}
    return digest(core)


def text_hash(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:16]


def _round(tag: str) -> int:
    if not tag.startswith("v") or not tag[1:].isdigit():
        raise ValueError(f"invalid tag: {tag}")
    return int(tag[1:])


def materialize(original: dict, previous: dict, draft: dict,
                regressed: list[str] | None = None,
                structure_cfg: dict | None = None) -> tuple[dict, dict]:
    """返回全文 stage 与血缘信息；不读取任何历史 draft。

    除逐段文本 delta 外，还接受结构改写（draft.structure）：
      split  {pid: [text, ...]}   一段拆成 2–3 段，派生 id 为 ``Pxxx-s2``…
      insert [{after: pid, text}] 在段组末尾插入解释性自然段，id 为 ``Pxxx-i1``…
      merge  [{into: pid, from: [...]}] 合并相邻段（默认关闭）
    派生段与父段一起构成"段组"（stage.structure.groups），字符层面的保真按组校验。
    """
    scfg = structure_cfg or {}
    stage = copy.deepcopy(previous)
    orig_map = {p["para_id"]: p for p in original["paras"]}
    prev_map = {p["para_id"]: p for p in previous["paras"]}
    # 上一版可能已经含结构派生段（Pxxx-s2/-i1），原始段仍是它的子序列。
    prev_parents = [pid for pid in prev_map if pid in orig_map]
    if list(orig_map) != prev_parents:
        raise ValueError("previous stage paragraph ID/order differs from v0")
    restored = sorted(set(regressed if regressed is not None else draft.get("restored_paras", [])))
    unknown_restored = [pid for pid in restored if pid not in orig_map]
    if unknown_restored:
        raise ValueError(f"unknown regressed IDs: {unknown_restored}")

    for i, p in enumerate(stage["paras"]):
        pid = p["para_id"]
        if pid in restored:
            stage["paras"][i] = copy.deepcopy(orig_map[pid])

    delta = draft.get("delta", draft.get("paras", {}))
    if not isinstance(delta, dict):
        raise TypeError("draft delta/paras must be an object")
    unknown_delta = [pid for pid in delta if pid not in orig_map]
    base_after_restore = {p["para_id"]: p["text"] for p in stage["paras"]}
    for p in stage["paras"]:
        pid = p["para_id"]
        if pid in delta:
            if not isinstance(delta[pid], str):
                raise TypeError(f"delta {pid} must be text")
            p["text"] = delta[pid]

    structure = draft.get("structure") or {}
    split_parts = structure.get("split") or {}
    insert_ops = structure.get("insert") or []
    merge_ops = structure.get("merge") or []
    structure_ops: list[dict] = []
    groups: dict[str, list[str]] = {}
    if structure:
        if scfg.get("allow", False) is not True:
            raise ValueError("draft 带结构改写，但 00_config/sop.yaml 的 structure.allow 不是 true")
        if not scfg.get("allow_split", True) and split_parts:
            raise ValueError("配置禁止拆段（structure.allow_split=false）")
        if not scfg.get("allow_insert", True) and insert_ops:
            raise ValueError("配置禁止插段（structure.allow_insert=false）")
        max_parts = int(scfg.get("max_parts", 3))
        min_chars = int(scfg.get("min_part_chars", 40))
        insert_max = int(scfg.get("insert_max_chars", 150))
        changed_parents = set(split_parts) | {op.get("after") for op in insert_ops if isinstance(op, dict)}
        limit = int(scfg.get("max_changed_paragraphs", 20))
        if len(changed_parents) > limit:
            raise ValueError(f"单轮结构改写超上限：{len(changed_parents)} > {limit}")

        rebuilt: list[dict] = []
        op_parents = set(split_parts)
        for p in stage["paras"]:
            pid = p["para_id"]
            # 上一版已经派生过（Pxxx-s2 / Pxxx-i1）的段落，如果父段这轮又动了结构，
            # 旧的派生段必须丢掉重生成，否则会留下过期碎片。
            derived_match = re.match(r"^(P\d+)-(?:s|i)\d+$", pid)
            if derived_match is not None and derived_match.group(1) in op_parents:
                continue
            parts = split_parts.get(pid)
            if parts is not None:
                if p.get("kind") != "body":
                    raise ValueError(f"只允许拆正文段：{pid} kind={p.get('kind')}")
                if not isinstance(parts, list) or len(parts) < 2 or len(parts) > max_parts:
                    raise ValueError(f"{pid} 拆段数不合法：{len(parts) if isinstance(parts, list) else 'n/a'}（2–{max_parts}）")
                texts = [str(t) for t in parts]
                if any(len(t.strip()) < min_chars for t in texts):
                    raise ValueError(f"{pid} 拆出的段太短（< {min_chars} 字）")
                ids = [pid] + [f"{pid}-s{i + 1}" for i in range(1, len(texts))]
                for k, text in enumerate(texts):
                    q = copy.deepcopy(p)
                    q["para_id"] = ids[k]
                    q["text"] = text
                    q["protected_spans"] = [] if k else list(p.get("protected_spans") or [])
                    q["merge_into"] = None
                    q["scoring_members"] = []
                    rebuilt.append(q)
                groups[pid] = list(ids)
                structure_ops.append({"op": "split", "parent": pid, "ids": list(ids),
                                      "chars": [len(t) for t in texts]})
            else:
                rebuilt.append(p)
                groups[pid] = [pid]

            inserts = [op for op in insert_ops if isinstance(op, dict) and op.get("after") == pid]
            for n, op in enumerate(inserts, start=1):
                text = str(op.get("text") or "")
                if not text.strip():
                    raise ValueError(f"{pid} 的插段没有正文")
                if len(text) > insert_max:
                    raise ValueError(f"{pid} 的插段 {len(text)} 字超过上限 {insert_max}")
                q = copy.deepcopy(p)
                q["para_id"] = f"{pid}-i{n}"
                q["text"] = text
                q["protected_spans"] = []
                q["merge_into"] = None
                q["scoring_members"] = []
                rebuilt.append(q)
                groups.setdefault(pid, [pid]).append(q["para_id"])
                structure_ops.append({"op": "insert", "parent": pid, "ids": [q["para_id"]],
                                      "chars": [len(text)]})

        for op in merge_ops:
            if not isinstance(op, dict):
                continue
            into, froms = op.get("into"), op.get("from") or []
            if not scfg.get("allow_merge", False):
                raise ValueError("配置禁止合并段（structure.allow_merge=false）")
            by_id = {p["para_id"]: p for p in rebuilt}
            if into not in by_id:
                raise ValueError(f"merge 目标不存在：{into}")
            add = []
            for src in froms:
                if src in by_id:
                    add.append(by_id[src]["text"])
                    rebuilt = [p for p in rebuilt if p["para_id"] != src]
                    groups.pop(src, None)
            by_id[into]["text"] = by_id[into]["text"] + "".join(add)
            structure_ops.append({"op": "merge", "parent": into, "from": list(froms)})

        stage["paras"] = rebuilt

    cursor = 0
    for p in stage["paras"]:
        p["chars"] = len(p["text"])
        p["char_span"] = [cursor, cursor + p["chars"]]
        p["text_hash"] = text_hash(p["text"])
        cursor += p["chars"]
    stage["chars"] = sum(p["chars"] for p in stage["paras"] if p.get("kind") != "empty")
    stage["paragraphs_nonempty"] = len(stage["paras"])
    stage["paragraphs_body"] = sum(p.get("kind") == "body" for p in stage["paras"])
    if structure_ops:
        # 结构一变，相邻短段的合并关系必须重建，否则评分单元仍指向旧成员。
        from prep import assign_scoring_groups
        assign_scoring_groups(stage["paras"])
    stage["structure"] = {"ops": structure_ops, "groups": groups}

    changed = [p["para_id"] for p in stage["paras"]
               if p.get("kind") == "body" and (
                   p["para_id"] not in prev_map or p["text"] != prev_map[p["para_id"]]["text"])]
    delta_ids = [pid for pid, text in delta.items()
                 if pid in base_after_restore and text != base_after_restore[pid]]
    lineage = {
        "rescored_ids": changed,
        "restored_paras": restored,
        "delta_ids": delta_ids,
        "unknown_delta_ids": unknown_delta,
        "changed_from_previous": changed,
        "previous_text_hashes": {pid: prev_map[pid].get("text_hash") for pid in changed if pid in prev_map},
        "structure_ops": structure_ops,
    }
    stage.update(lineage)
    return stage, lineage


def _channel_path(root: Path, tag: str, channel: str) -> Path:
    if tag == "v0":
        return root / "03_report" / f"{channel}_scores.json"
    return root / "03_report" / f"{tag}_{channel}.json"


def _real_scorer(channel: str, cfg: dict):
    if channel == "d2a":
        from d2a_roberta import D2aScorer
        return D2aScorer(cfg)
    if channel == "d2b":
        from d2b_bert import D2bScorer
        return D2bScorer(cfg)
    from d3_likelihood import D3Scorer
    return D3Scorer(cfg)


def build(tag: str = "v1", cfg: dict | None = None, root: str | Path | None = None,
          scorers: dict | None = None, fuse_module=None) -> dict:
    root = Path(root) if root is not None else ROOT
    round_no = _round(tag)
    prev_tag = "v0" if round_no == 1 else f"v{round_no - 1}"
    if cfg is None:
        import yaml
        cfg = yaml.safe_load((root / "00_config" / "sop.yaml").read_text(encoding="utf-8"))
    original = load(root / "01_input" / "paras.json")
    previous = original if prev_tag == "v0" else load(root / "01_input" / f"stage_{prev_tag}.json")
    draft = load(root / "05_draft" / f"draft_{tag}.json")
    gate_path = root / "07_gate" / f"gate_round{round_no - 1}.json"
    prior_gate = load(gate_path) if round_no > 1 and gate_path.exists() else {}
    # 历史门禁的“回归段”只在显式开启回滚时生效；默认不做跨轮回滚。
    rollback_on = bool((cfg.get("gate") or {}).get("regression_rollback", False))
    prior_regressed = prior_gate.get("regressed_paras", []) if rollback_on else []
    regressed = sorted(set(draft.get("restored_paras", [])) | set(prior_regressed))
    stage, lineage = materialize(original, previous, draft, regressed, (cfg or {}).get("structure"))
    input_hash = digest(original)
    stage["round"] = round_no
    stage["tag"] = tag
    stage["base_tag"] = prev_tag
    stage["input_hash"] = input_hash
    stage["run_id"] = f"{input_hash[:16]}-r{round_no}"
    # 真实delta若落在短段合并组，整个评分单元都必须重算；单元仅评一次再回写。
    from models_util import materialize_scores, scoring_units
    units = scoring_units(stage)
    requested = list(lineage["rescored_ids"])
    expanded = sorted({pid for unit in units if any(pid in requested for pid in unit["para_ids"]) for pid in unit["para_ids"]})
    lineage["requested_rescored_ids"] = requested
    lineage["rescored_ids"] = expanded
    stage["requested_rescored_ids"] = requested
    stage["rescored_ids"] = expanded
    stage["stage_hash"] = document_hash(stage)
    save(root / "01_input" / f"stage_{tag}.json", stage)

    # D1 与首轮共用 scoring_units + 长窗聚合，不能绕过算法差异。
    import d1_rules
    body = [p for p in stage["paras"] if p.get("kind") == "body"]
    d1 = d1_rules.score_all(stage, cfg, root=root)
    save(root / "03_report" / f"{tag}_d1.json", d1)

    rescored = [pid for pid in lineage["rescored_ids"] if pid in d1]
    texts = {p["para_id"]: p["text"] for p in body}
    channel_meta = {}
    for channel in CHANNELS:
        data = load(_channel_path(root, prev_tag, channel))
        data = copy.deepcopy(data)
        data.setdefault("scores", {})
        calls = []
        target_units = [unit for unit in units if any(pid in rescored for pid in unit["para_ids"])]
        if target_units:
            model = (scorers or {}).get(channel)
            owns_model = model is None
            if model is None:
                import models_util
                previous_models_root = models_util.ROOT
                try:
                    models_util.ROOT = root
                    model = _real_scorer(channel, cfg)
                finally:
                    models_util.ROOT = previous_models_root
            try:
                for unit in target_units:
                    if hasattr(model, "score_unit"):
                        result = model.score_unit(unit)
                    else:  # 测试fake及旧第三方 scorer 的兼容路径
                        result = model.score_paragraph(unit["text"])
                    materialized = materialize_scores([unit], [result])
                    for pid in unit["para_ids"]:
                        # 结构派生段（Pxxx-s2 / Pxxx-i1）在上一版通道里不存在，必须新建条目。
                        data["scores"][pid] = materialized[pid]
                        calls.append(pid)
            finally:
                if owns_model:
                    del model
                    from models_util import clear_cuda
                    clear_cuda()
        calls = sorted(set(calls))
        data["previous_tag"] = prev_tag
        data["stage_tag"] = tag
        data["run_id"] = stage["run_id"]
        data["rescored_ids"] = calls
        data["reused_ids"] = sorted(set(data["scores"]) - set(calls))
        data["infer_seconds_note"] = (
            f"stage {tag}: true-delta rescored {len(calls)} paras; "
            f"restored {len(lineage['restored_paras'])}; no historical draft replay"
        )
        save(root / "03_report" / f"{tag}_{channel}.json", data)
        channel_meta[channel] = {"rescored_ids": calls, "reused_count": len(data["reused_ids"])}

    if fuse_module is None:
        import fuse as fuse_module
    previous_fuse_root = fuse_module.ROOT
    try:
        fuse_module.ROOT = root
        report = fuse_module.build_report(cfg, stage["run_id"], tag=tag)
    finally:
        fuse_module.ROOT = previous_fuse_root
    report["input_hash"] = input_hash
    report["stage_hash"] = stage["stage_hash"]
    report["rescored_ids"] = rescored
    report["restored_paras"] = lineage["restored_paras"]
    save(root / "03_report" / f"report_{tag}.json", report)
    (root / "03_report" / f"report_{tag}.md").write_text(fuse_module.write_md(report, cfg), encoding="utf-8")
    fuse_module.write_csv(report, root / "03_report" / f"heatmap_{tag}.csv")
    return {"stage": stage, "report": report, "channels": channel_meta,
            "rescored_ids": rescored, "restored_paras": lineage["restored_paras"]}


def evaluate(tag: str = "v1", cfg: dict | None = None, root: str | Path | None = None,
             scorers: dict | None = None, fuse_module=None) -> dict:
    return build(tag, cfg, root, scorers, fuse_module)


def main():
    tag = sys.argv[1] if len(sys.argv) > 1 else "v1"
    result = build(tag)
    mm = result["report"]["metrics"]
    print(
        f"report_{tag}: 综合 {mm['composite']:.1%} | top_risk {mm['top_risk']:.1%} | "
        f"真实重算 {result['rescored_ids']} | 回滚 {result['restored_paras']} | "
        f"分歧 {mm['mean_disagree']:.3f} | d2分歧 {mm['d2_disagree_frac']:.1%}"
    )


if __name__ == "__main__":
    main()
