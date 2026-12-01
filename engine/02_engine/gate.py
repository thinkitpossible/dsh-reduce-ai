# -*- coding: utf-8 -*-
"""Step 5：V3 硬门禁、PASS 冻结、三轮未收敛交付与证据包刷新。"""
from __future__ import annotations

import copy
import hashlib
import importlib.metadata
import json
import os
import platform
import re
import sys
import time
import zipfile
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]


def load(path: Path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def save(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")


def digest(obj) -> str:
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def document_hash(doc: dict) -> str:
    return digest({k: v for k, v in doc.items() if k != "stage_hash"})


def sha(path: Path) -> str:
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _round_key(path: Path) -> int:
    m = re.search(r"(?:gate_round|plan_v|review_v|draft_v)(\d+)", path.name)
    return int(m.group(1)) if m else -1


def _change_candidates(report: dict, review: dict, existing: set[str], minimum: float) -> list[str]:
    change = review["change"]
    if change["doc_char_ratio"] >= minimum:
        return []
    body_chars = max(1, int(change.get("body_chars", 0)))
    missing_weight = minimum * body_chars - change["doc_char_ratio"] * body_chars
    rows = [r for r in report["rows"] if not r.get("r6") and r["para_id"] not in existing]
    # 优先非灰区高分段；灰区只作为显式人工候选，不会被 planner 自动泛化改写。
    rows.sort(key=lambda r: (r.get("band") == "灰区", -float(r["fused"]), r["para_id"]))
    out, projected = [], 0.0
    for row in rows:
        out.append(row["para_id"])
        projected += 0.25 * float(row.get("chars", 0))  # 保守估计局部结构改写量，不作门禁分母。
        if projected >= missing_weight:
            break
    return out


def evaluate(cfg: dict, round_no: int, tag: str, prev_tag: str | None = None,
             root: str | Path | None = None) -> dict:
    root = Path(root) if root is not None else ROOT
    g = cfg.get("gate", {})
    report = load(root / "03_report" / f"report_{tag}.json")
    prev_tag = prev_tag or ("v0" if round_no == 1 else f"v{round_no - 1}")
    previous = load(root / "03_report" / f"report_{prev_tag}.json")
    review = load(root / "06_review" / f"review_v{round_no}.json")
    plan = load(root / "04_plan" / f"plan_v{round_no - 1}.json")
    stage_path = root / "01_input" / f"stage_{tag}.json"
    stage = load(stage_path) if stage_path.exists() else None
    metrics = report["metrics"]

    lineage_pass = int(review.get("round", -1)) == round_no
    if stage is not None:
        lineage_pass = lineage_pass and review.get("stage_hash", document_hash(stage)) == document_hash(stage)
        lineage_pass = lineage_pass and report.get("stage_hash", review.get("stage_hash")) == review.get("stage_hash")
    ch = review["change"]
    cr_doc = float(ch["doc_char_ratio"])
    cr_full = float(ch.get("full_doc_char_ratio", cr_doc))
    cr_plan = float(ch.get("plan_char_ratio", 0.0))
    cr_min_raw = g.get("change_ratio_min")
    cr_max_raw = g.get("change_ratio_max")
    cr_bounded = cr_min_raw is not None or cr_max_raw is not None
    cr_min = float(cr_min_raw) if cr_min_raw is not None else 0.0
    cr_max = float(cr_max_raw) if cr_max_raw is not None else 1e9
    t1 = float(g.get("T1_ai_ratio", 0.20))
    t2 = float(g.get("T2_top_risk", 0.45))
    t3 = min(0.30, float(g.get("T3_mean_disagree", 0.30)))
    t4 = float(g.get("T4_high_frac", 0.0))
    # V3：>0.35 的 D2 分歧段占比超过 30% 即可靠性失败，配置只能更严格。
    t5 = min(0.30, float(g.get("T5_d2_disagree", 0.30)))

    text_items, reliability_items, advisory_items = [], [], []
    composite_only = bool(g.get("composite_only_pass", False))

    def check(name, ok, detail, reliability=False, advisory=False):
        row = {"item": name, "pass": bool(ok), "detail": detail}
        if advisory:
            advisory_items.append(row)
        elif reliability:
            reliability_items.append(row)
        else:
            text_items.append(row)

    check("review_machine_pass", review.get("machine_pass") is True, f"machine_pass={review.get('machine_pass')}")
    check("review_lineage", lineage_pass, f"round={review.get('round')} stage_hash={review.get('stage_hash')}")
    check("structure", review.get("structural", {}).get("pass") is True,
          "段落组覆盖/顺序/标题序列守恒（允许 Pxxx-s2、Pxxx-i1 派生段；"
          f"派生 {len(review.get('structural', {}).get('derived_ids', []))} 段）")
    check("missing_scores", not metrics.get("missing_para_count"), f"缺失通道段 {metrics.get('missing_paras', [])}")
    check("综合分", metrics["composite"] <= t1, f"{metrics['composite']:.1%} ≤ {t1:.0%}")
    check("单段最高", metrics["max_para"] <= t2,
          f"{metrics['max_para']:.1%}（{metrics.get('max_para_id')}） ≤ {t2:.0%}"
          + ("（仅展示，综合分达标即通过）" if composite_only else ""), advisory=composite_only)
    check("top20均值", metrics["top_risk"] <= t2, f"{metrics['top_risk']:.1%} ≤ {t2:.0%}",
          advisory=composite_only)
    check("high_frac", metrics["high_frac"] <= t4, f"{metrics['high_frac']:.2%} ≤ {t4:.0%}"
          + ("（仅展示）" if composite_only else ""), advisory=composite_only)
    if cr_bounded:
        check("change_ratio", cr_min <= cr_doc <= cr_max,
              f"正文 {cr_doc:.2%} ∈ [{cr_min:.0%},{cr_max:.0%}]；full {cr_full:.2%} / plan {cr_plan:.2%} 仅展示")
    else:
        check("change_ratio", True,
              f"正文 {cr_doc:.2%}（本轮不设上下限，仅展示）；full {cr_full:.2%} / plan {cr_plan:.2%}")
    check("drift", int(review.get("drift", review.get("n_fail", 1))) == 0, f"事实/结构漂移 {review.get('drift')}")
    check("residual", not review.get("residual"), f"残留段 {list(review.get('residual', {}))}")
    check("colloquial", review.get("style_pass", review.get("checks", {}).get("style")) is True,
          "最终 stage 全正文绝对语体检查（含原文残留）")

    target = float(plan.get("target_value", 0.40))
    planned_ids = [it["para_id"] for it in plan.get("items", [])]
    rowmap = {r["para_id"]: r for r in report["rows"]}
    missed = [pid for pid in planned_ids if pid in rowmap and rowmap[pid]["fused"] > target]
    check("计划段达标", not missed, f"未达 fused≤{target}：{missed}")
    check("mean_disagree", metrics["mean_disagree"] <= t3,
          f"{metrics['mean_disagree']:.3f} ≤ {t3:.2f}", reliability=True, advisory=composite_only)
    check("d2_disagree_frac", metrics["d2_disagree_frac"] <= t5,
          f"{metrics['d2_disagree_frac']:.1%} ≤ {t5:.0%}", reliability=True, advisory=composite_only)

    text_pass = all(i["pass"] for i in text_items)
    reliability_pass = all(i["pass"] for i in reliability_items)
    if composite_only:
        # 综合分已进 text_items；advisory 不过只影响"可信度/展示"，不否决通过。
        verdict = "PASS" if text_pass else "FAIL_TEXT"
        reliability_pass = True
    elif text_pass and reliability_pass:
        verdict = "PASS"
    elif not text_pass:
        verdict = "FAIL_TEXT"
    else:
        verdict = "FAIL_RELIABILITY"

    prev_rows = {r["para_id"]: r for r in previous["rows"]}
    # 回归回滚默认关闭（2026-11-29）：多轮递进时逐段小波动很常见，误回滚会把上一轮
    # 的净收益整段抹掉。需要时用 gate.regression_rollback: true 并给阈值开启。
    rollback_on = bool(g.get("regression_rollback", False))
    rollback_eps = float(g.get("regression_epsilon", 0.03))
    regressed = ([r["para_id"] for r in report["rows"]
                  if r["para_id"] in prev_rows
                  and r["fused"] > prev_rows[r["para_id"]]["fused"] + rollback_eps]
                 if rollback_on else [])
    still_hot = [r["para_id"] for r in report["rows"] if not r.get("r6") and r["fused"] > t2]
    review_issues = list(review.get("issues", []))
    for pid in review.get("residual", {}):
        if pid not in review_issues:
            review_issues.append(pid)
    existing = set(review_issues) | set(regressed) | set(missed) | set(still_hot)
    expansion = _change_candidates(report, review, existing, cr_min) if cr_doc < cr_min else []
    explicit_adjacent = []
    body_order = [r["para_id"] for r in report["rows"]]
    for item in plan.get("items", []):
        if any(int(h["action_id"]) == 2 for h in item.get("hits", [])) and item["para_id"] in body_order:
            i = body_order.index(item["para_id"])
            explicit_adjacent.extend(body_order[j] for j in (i - 1, i + 1) if 0 <= j < len(body_order))
    next_scope = sorted(existing | set(expansion) | set(explicit_adjacent))
    scope_reasons = {}
    for label, ids in (("review", review_issues), ("regressed", regressed), ("missed", missed),
                       ("still_hot", still_hot), ("change_ratio_expansion", expansion),
                       ("explicit_adjacent_action2", explicit_adjacent)):
        for pid in ids:
            scope_reasons.setdefault(pid, []).append(label)

    d2_failed = metrics["d2_disagree_frac"] > 0.30
    downgrade_reason = None
    if d2_failed:
        downgrade_reason = (f"判别器分歧段占比 {metrics['d2_disagree_frac']:.1%}>30%，结论降级；"
                            "降级不等于通过，只影响结论可信度")
    gate = {
        "round": round_no, "tag": tag, "input": f"draft_{tag}",
        "input_hash": review.get("input_hash", report.get("input_hash")),
        "stage_hash": review.get("stage_hash"), "gate_passed_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "profile": g.get("profile", "standard"),
        "metrics": {
            "综合分": metrics["composite"], "top_risk": metrics["top_risk"], "max_para": metrics["max_para"],
            "high_frac": metrics["high_frac"], "mean_disagree": metrics["mean_disagree"],
            "d2_disagree_frac": metrics["d2_disagree_frac"], "change_ratio": cr_doc,
            "change_ratio_doc": cr_doc, "change_ratio_full": cr_full, "change_ratio_plan": cr_plan,
            "change_ratio_scope": "doc（V3 正文硬门禁，固定）",
            "drift": review.get("drift", review.get("n_fail")),
            "colloquial": 0 if review.get("style_pass") else 1,
            "review_machine_pass": review.get("machine_pass"),
        },
        "composite_only_pass": composite_only,
        "advisory_items": advisory_items,
        "thresholds": {"T1": t1, "T2": t2, "T3": t3, "T4": t4, "T5": t5,
                       "change_ratio": [cr_min, cr_max]},
        "text_items": text_items, "reliability_items": reliability_items,
        "verdict": verdict, "downgraded": d2_failed, "downgrade_reason": downgrade_reason,
        "reliability_failed": not reliability_pass,
        "fail_items": [i["item"] for i in text_items if not i["pass"]],
        "reliability_fail_items": [i["item"] for i in reliability_items if not i["pass"]],
        "regressed_paras": regressed, "missed_paras": missed, "still_hot_paras": still_hot,
        "review_problem_paras": review_issues, "change_ratio_candidates": expansion,
        "explicit_adjacent": sorted(set(explicit_adjacent)),
        "next_scope": next_scope, "scope_reasons": scope_reasons,
        "next_plan": None if text_pass else f"plan_v{round_no}.json",
        "plan_input": f"plan_v{round_no - 1}.json", "frozen": False,
    }
    save(root / "07_gate" / f"gate_round{round_no}.json", gate)
    return gate


def _nonempty_paragraphs(document):
    return [p for p in document.paragraphs if p.text.strip()]


def _text_nodes(paragraph):
    from docx.oxml.ns import qn
    return list(paragraph._p.iter(qn("w:t")))


def _allocate(text: str, weights: list[int]) -> list[str]:
    if not weights:
        return []
    total = sum(weights)
    if total <= 0:
        return [text] + [""] * (len(weights) - 1)
    raw = [len(text) * w / total for w in weights]
    sizes = [int(x) for x in raw]
    for i in sorted(range(len(weights)), key=lambda j: raw[j] - sizes[j], reverse=True)[:len(text) - sum(sizes)]:
        sizes[i] += 1
    out, cursor = [], 0
    for size in sizes:
        out.append(text[cursor:cursor + size])
        cursor += size
    return out


def replace_paragraph_text(paragraph, new_text: str) -> None:
    """只改 w:t 文本节点，按 run 旧跨度分配 diff；不压平首 run。"""
    nodes = _text_nodes(paragraph)
    old_text = "".join(node.text or "" for node in nodes)
    if old_text == new_text:
        return
    if not nodes:
        raise ValueError("paragraph has no w:t node; refusing to replace non-text XML")
    starts, spans, cursor = [], [], 0
    for node in nodes:
        text = node.text or ""
        starts.append(cursor)
        spans.append((cursor, cursor + len(text)))
        cursor += len(text)
    pieces = [[] for _ in nodes]

    def overlaps(i1, i2):
        return [i for i, (a, b) in enumerate(spans) if a < i2 and b > i1]

    def add_equal(i1, i2):
        for i in overlaps(i1, i2):
            a, b = spans[i]
            pieces[i].append(old_text[max(i1, a):min(i2, b)])

    import difflib
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, old_text, new_text).get_opcodes():
        if op == "equal":
            add_equal(i1, i2)
            continue
        if op == "delete":
            continue
        affected = overlaps(i1, i2)
        if op == "insert" or not affected:
            if i1 >= len(old_text):
                target = len(nodes) - 1
            else:
                target = next((i for i, (a, b) in enumerate(spans) if a <= i1 < b), None)
                if target is None:
                    target = next((i for i, (a, _) in enumerate(spans) if a >= i1), len(nodes) - 1)
            pieces[target].append(new_text[j1:j2])
            continue
        weights = [min(i2, spans[i][1]) - max(i1, spans[i][0]) for i in affected]
        for i, part in zip(affected, _allocate(new_text[j1:j2], weights)):
            pieces[i].append(part)
    result = ["".join(parts) for parts in pieces]
    if "".join(result) != new_text:
        raise AssertionError("run-level text allocation lost text")
    from docx.oxml.ns import qn
    for node, text in zip(nodes, result):
        node.text = text
        if text[:1].isspace() or text[-1:].isspace():
            node.set(qn("xml:space"), "preserve")


def _xml_signature(element):
    """排除 w:t 文本及其 xml:space，其余 XML（含 OMML、字段、绘图）全部签名。"""
    from docx.oxml.ns import qn
    attrs = tuple(sorted((k, v) for k, v in element.attrib.items()
                         if not (element.tag == qn("w:t") and k == qn("xml:space"))))
    # python-docx 的 CT_P/CT_R `.text` 是计算后的段落/run 文本，不是 XML 空白；
    # 只对叶子节点保留文本，以覆盖 OMML m:t、字段 instrText 等真实非 w:t 内容。
    text = element.text if element.tag != qn("w:t") and len(element) == 0 else None
    return (element.tag, attrs, text, tuple(_xml_signature(c) for c in element))


def write_final_docx(source: Path, output: Path, original_doc: dict, stage: dict) -> None:
    """把 stage 文本写回源 DOCX。

    一段对一段的情况照旧（只改 w:t，保 run/段落 XML 不动）。结构改写时 stage 会给
    出"段组"（P178 + P178-s2 + P178-i1 …）：第一段写进原段，其余深拷贝原段 XML 插在
    后面，视觉格式与首段一致。
    """
    import docx
    from copy import deepcopy
    from docx.text.paragraph import Paragraph
    document = docx.Document(str(source))
    paragraphs = _nonempty_paragraphs(document)
    if len(paragraphs) != len(original_doc["paras"]):
        raise ValueError(f"DOCX 非空段 {len(paragraphs)} != paras {len(original_doc['paras'])}")
    stage_text = {p["para_id"]: p["text"] for p in stage["paras"]}
    groups = (stage.get("structure") or {}).get("groups") or {}
    signatures: dict[str, tuple] = {}
    expected: dict[str, list[str]] = {}
    for i, p in enumerate(original_doc["paras"]):
        pid = p["para_id"]
        ids = groups.get(pid) or [pid]
        texts = [stage_text[x] for x in ids if x in stage_text]
        if not texts:
            raise ValueError(f"stage 里找不到 {pid} 的文本")
        if p.get("kind") != "body":
            continue
        if len(texts) == 1 and texts[0] == p["text"]:
            continue
        par = paragraphs[i]
        normalized = re.sub(r"[ \t\u00a0]+", " ", par.text.strip())
        if normalized != p["text"]:
            raise ValueError(f"DOCX 段落映射失败 {pid}: {normalized!r} != {p['text']!r}")
        signatures[pid] = _xml_signature(par._p)
        replace_paragraph_text(par, texts[0])
        anchor = par
        for extra in texts[1:]:
            new_p = deepcopy(par._p)
            anchor._p.addnext(new_p)
            new_par = Paragraph(new_p, par._parent)
            replace_paragraph_text(new_par, extra)
            anchor = new_par
        expected[pid] = texts
    output.parent.mkdir(parents=True, exist_ok=True)
    temp = output.with_name(output.stem + ".tmp" + output.suffix)
    document.save(str(temp))

    reopened = docx.Document(str(temp))
    new_paragraphs = _nonempty_paragraphs(reopened)
    cursor = 0
    for p in original_doc["paras"]:
        pid = p["para_id"]
        texts = expected.get(pid, [p["text"]])
        for expected_text in texts:
            if cursor >= len(new_paragraphs):
                raise ValueError(f"DOCX 重开后段落不足：{pid}")
            par = new_paragraphs[cursor]
            normalized = re.sub(r"[ \t\u00a0]+", " ", par.text.strip())
            if normalized != expected_text:
                raise ValueError(f"DOCX 重开文本校验失败 {pid}: {normalized!r} != {expected_text!r}")
            if pid in signatures and _xml_signature(par._p) != signatures[pid]:
                raise ValueError(f"DOCX 非文本 XML 校验失败 {pid}")
            cursor += 1
    if cursor != len(new_paragraphs):
        raise ValueError(f"DOCX 段数对不上：写回 {cursor} / 实际 {len(new_paragraphs)}")
    with zipfile.ZipFile(source) as a, zipfile.ZipFile(temp) as b:
        names = [n for n in a.namelist() if n.startswith(("word/media/", "word/embeddings/"))]
        for name in names:
            if name in a.namelist() and (name not in b.namelist() or a.read(name) != b.read(name)):
                raise ValueError(f"DOCX 包资源变化：{name}")
        # rels 只比对关系集合（Id/Type/Target/TargetMode），python-docx 会重排但不该增删关系。
        def rels(z):
            with z.open("word/_rels/document.xml.rels") as fh:
                root = ElementTree.fromstring(fh.read())
            return sorted((el.get("Id"), el.get("Type"), el.get("Target"),
                           el.get("TargetMode") or "") for el in root)
        if rels(a) != rels(b):
            raise ValueError("DOCX 包资源变化：word/_rels/document.xml.rels")
    os.replace(temp, output)


def _final_markdown(original: dict, stage: dict, round_no: int, tag: str) -> str:
    lines = [f"# final · {Path(original.get('source', 'source.docx')).name}\n",
             f"<!-- run: round {round_no} / {tag}; full-stage source -->\n"]
    for p in stage["paras"]:
        if p.get("kind") == "heading":
            lines.append(f"\n## {p['text']}")
        else:
            lines.append(f"\n<!-- {p['para_id']} {p['kind']} {len(p['text'])}字 -->")
            lines.append(p["text"])
    return "\n".join(lines) + "\n"


def _files(root: Path, sub: str, patterns=("*",)):
    base = root / sub
    for pattern in patterns:
        for path in base.rglob(pattern):
            if path.is_file() and "__pycache__" not in path.parts and ".git" not in path.parts:
                yield path


def _collect_artifacts(root: str | Path | None = None) -> list[dict]:
    root = Path(root) if root is not None else ROOT
    paths = set()
    for sub in ("00_config", "01_input", "03_report", "04_plan", "05_draft", "06_review", "07_gate",
                "02_engine", "tools", "skills", "models", "09_acceptance", "web", "tests", "docs"):
        paths.update(_files(root, sub, ("*.py",) if sub == "02_engine" else ("*",)))
    for name in ("sop.py", "webapp.py", "README.md", "实现状态_v3.md"):
        if (root / name).exists():
            paths.add(root / name)
    paths.update(_files(root, "08_final"))
    paths = {p for p in paths if (p.name not in ("SOP_RUN.json", "证据包.zip") or p.parent != root / "08_final")
             and not (p.name == "state.json" and p.parent == root / "00_config")
             and not (p.name == "unit_tests.log" and p.parent == root / "09_acceptance")}
    return [{"path": p.relative_to(root).as_posix(), "sha256": sha(p), "bytes": p.stat().st_size}
            for p in sorted(paths, key=lambda x: x.relative_to(root).as_posix())]


def _package_version(name: str) -> str:
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return "not-installed"


def _build_run(root: Path, round_no: int, tag: str, gate: dict, stage: dict,
               verdict: str | None = None, selection: dict | None = None) -> dict:
    v0_path = root / "03_report" / "report_v0.json"
    v0 = load(v0_path)["metrics"] if v0_path.exists() else {"composite": None}
    history = []
    for path in sorted((root / "07_gate").glob("gate_round*.json"), key=_round_key):
        gt = load(path)
        history.append({"round": gt["round"], "tag": gt["tag"], "verdict": gt["verdict"],
                        "综合分": gt["metrics"]["综合分"], "fail_items": gt.get("fail_items", []),
                        "reliability_fail_items": gt.get("reliability_fail_items", []),
                        "next_scope": gt.get("next_scope", [])})
    input_hash = stage.get("input_hash") or gate.get("input_hash") or digest(stage)
    live_state_path = root / "00_config" / "state.json"
    live_state = load(live_state_path) if live_state_path.exists() else {}
    snapshot = dict(live_state) if isinstance(live_state, dict) else {}
    snapshot.update({
        "status": "completed" if (verdict or gate["verdict"]) == "PASS" else "unconverged",
        "verdict": verdict or gate["verdict"], "current_round": round_no,
        "rounds_completed": (selection or {}).get("rounds_considered", round_no),
        "run_id": f"{input_hash[:16]}-r{round_no}", "snapshot_at": time.strftime("%Y-%m-%d %H:%M:%S"),
    })
    save(root / "08_final" / "state_snapshot.json", snapshot)
    run = {
        "run_id": f"{input_hash[:16]}-r{round_no}", "input_hash": input_hash,
        "rounds": round_no, "tag": tag, "verdict": verdict or gate["verdict"],
        "downgraded": gate.get("downgraded", False), "downgrade_reason": gate.get("downgrade_reason"),
        "three_numbers": {"v0_综合AI率": v0.get("composite"), "final_综合AI率": gate["metrics"]["综合分"],
                          "修改率_正文口径": gate["metrics"]["change_ratio_doc"],
                          "修改率_整篇口径": gate["metrics"]["change_ratio_full"],
                          "修改率_计划段口径_仅展示": gate["metrics"]["change_ratio_plan"]},
        "metrics": gate["metrics"], "thresholds": gate["thresholds"], "rounds_history": history,
        "selection": selection, "calibration": "full" if (root / "00_config" / "calibration.json").exists() else "none",
        "models": {"d2a": "Hello-SimpleAI/chatgpt-detector-roberta-chinese",
                   "d2b": "AnxForever/chinese-ai-detector-bert", "d3": "Qwen/Qwen3-0.6B-Base", "d1": "11-dim-rules"},
        "env": {"python": platform.python_version(), "torch": _package_version("torch"),
                "transformers": _package_version("transformers"), "python-docx": _package_version("python-docx")},
        "manifest_exclusions": ["08_final/SOP_RUN.json（避免自哈希）", "08_final/证据包.zip（避免递归）",
                               "00_config/state.json（实时变化，冻结为08_final/state_snapshot.json）",
                               "09_acceptance/unit_tests.log（每轮验收重写的工作日志）"],
        "artifacts": _collect_artifacts(root),
    }
    return run


def _build_evidence(root: str | Path | None = None) -> Path:
    root = Path(root) if root is not None else ROOT
    entries: dict[str, Path] = {}
    def add(path: Path, arc: str):
        if path.exists() and path.is_file():
            entries[arc] = path
    def add_tree(sub: str, prefix: str, exclude_weights=False):
        for p in _files(root, sub):
            if exclude_weights and (p.suffix.lower() in (".safetensors", ".bin", ".pt", ".pth", ".onnx")
                                    or p.name.endswith(".incomplete")):
                continue
            add(p, f"{prefix}/{p.relative_to(root / sub).as_posix()}")

    add_tree("01_input", "source")
    add_tree("03_report", "reports")
    add_tree("06_review", "reviews")
    add_tree("07_gate", "gates")
    add_tree("09_acceptance", "acceptance")
    for p in _files(root, "05_draft"):
        if p.name.startswith("diff_"):
            add(p, f"diffs/{p.name}")
        elif p.name.startswith("change_log"):
            add(p, f"change_logs/{p.name}")
        else:
            add(p, f"drafts/{p.name}")
    for p in _files(root, "08_final"):
        if p.name == "证据包.zip":
            continue
        if "验收" in p.name or "acceptance" in p.name.lower():
            add(p, f"acceptance/{p.name}")
        else:
            add(p, f"final/{p.name}")
    for p in _files(root, "02_engine", ("*.py",)):
        add(p, f"code/02_engine/{p.name}")
    add(root / "sop.py", "code/sop.py")
    add(root / "webapp.py", "code/webapp.py")
    add(root / "README.md", "README.md")
    add(root / "实现状态_v3.md", "实现状态_v3.md")
    add_tree("web", "web")
    add_tree("tests", "tests")
    add_tree("docs", "docs")
    add(root / "logs" / "current_run.log", "logs/current_run.log")
    add_tree("tools", "tools")
    add_tree("skills", "skills")
    for p in _files(root, "00_config"):
        if p.name != "state.json":
            add(p, f"config/{p.relative_to(root / '00_config').as_posix()}")
    add_tree("models", "models_metadata", exclude_weights=True)
    zpath = root / "08_final" / "证据包.zip"
    zpath.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for prefix in ("source/", "final/", "drafts/", "diffs/", "change_logs/", "gates/", "reviews/", "reports/"):
            z.writestr(prefix, "")
        if any(arc.startswith("acceptance/") for arc in entries):
            z.writestr("acceptance/", "")
        for arc, path in sorted(entries.items()):
            z.write(path, arc)
    with zipfile.ZipFile(zpath) as z:
        bad = z.testzip()
        if bad:
            raise ValueError(f"证据包 CRC 失败：{bad}")
    return zpath


def refresh_evidence(root: str | Path | None = None) -> dict:
    """验收后刷新哈希清单和 ZIP；不改变 verdict、run_id 或 final 文本。"""
    root = Path(root) if root is not None else ROOT
    run_path = root / "08_final" / "SOP_RUN.json"
    run = load(run_path)
    artifacts = _collect_artifacts(root)
    run["artifacts"] = artifacts
    run["evidence_refreshed_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
    save(run_path, run)
    zpath = _build_evidence(root)
    return {"run_id": run["run_id"], "verdict": run["verdict"], "artifacts": artifacts,
            "zip": str(zpath), "sop_run": str(run_path)}


def _deliver(round_no: int, tag: str, gate: dict, root: Path,
             verdict: str | None = None, selection: dict | None = None) -> dict:
    original = load(root / "01_input" / "paras.json")
    stage_path = root / "01_input" / f"stage_{tag}.json"
    if not stage_path.exists():
        raise FileNotFoundError(f"final 必须由全文 stage 生成：{stage_path}")
    stage = load(stage_path)
    if gate.get("stage_hash") not in (None, document_hash(stage)):
        raise ValueError("gate.stage_hash 与交付 stage 不一致")
    final_dir = root / "08_final"
    final_dir.mkdir(parents=True, exist_ok=True)
    (final_dir / "final.md").write_text(_final_markdown(original, stage, round_no, tag), encoding="utf-8")
    write_final_docx(root / "01_input" / "source.docx", final_dir / "final.docx", original, stage)
    run = _build_run(root, round_no, tag, gate, stage, verdict=verdict, selection=selection)
    if selection and selection.get("rounds_considered") is not None:
        run["rounds"] = int(selection["rounds_considered"])
    save(final_dir / "SOP_RUN.json", run)
    zpath = _build_evidence(root)
    return {"final_md": str(final_dir / "final.md"), "final_docx": str(final_dir / "final.docx"),
            "zip": str(zpath), "run_id": run["run_id"], "verdict": run["verdict"],
            "artifacts": run["artifacts"], "sop_run": str(final_dir / "SOP_RUN.json")}


def freeze(round_no: int, tag: str, gate: dict, root: str | Path | None = None) -> dict:
    """只有完整 PASS 才能走常规冻结；FAIL_RELIABILITY 与其他状态均被阻断。"""
    if gate.get("verdict") != "PASS":
        raise ValueError(f"PASS 才允许 freeze，当前={gate.get('verdict')}")
    root = Path(root) if root is not None else ROOT
    return _deliver(round_no, tag, gate, root)


def finalize_nonconvergence(rounds: int = 3, root: str | Path | None = None) -> dict:
    """从 drift/style 合格版本中选择最低综合分，交付 NONCONVERGENT 证据包。"""
    root = Path(root) if root is not None else ROOT
    candidates, lines = [], ["# 未收敛报告\n", f"- 已完成轮数：{rounds}", "- 常规 freeze 仅接受 PASS；本交付不标记为通过。\n"]
    for n in range(1, rounds + 1):
        gate_path = root / "07_gate" / f"gate_round{n}.json"
        review_path = root / "06_review" / f"review_v{n}.json"
        report_path = root / "03_report" / f"report_v{n}.json"
        if not (gate_path.exists() and review_path.exists() and report_path.exists()):
            lines.append(f"- v{n}：证据不完整，排除。")
            continue
        gate, review, report = load(gate_path), load(review_path), load(report_path)
        drift_free = int(review.get("drift", review.get("n_fail", 1))) == 0 and review.get("structural", {}).get("pass") is True
        style_ok = review.get("style_pass", review.get("checks", {}).get("style")) is True
        composite = float(report["metrics"]["composite"])
        eligible = drift_free and style_ok
        lines.append(f"- v{n}：综合分 {composite:.2%}；drift_free={drift_free}；style_pass={style_ok}；"
                     f"verdict={gate['verdict']}；候选={eligible}。")
        if eligible:
            candidates.append((composite, n, gate, review))
    if not candidates:
        lines.append("\n**没有同时满足 drift=0、结构守恒与语体合格的版本，未生成 final。**")
        save_report = root / "08_final" / "未收敛报告.md"
        save_report.parent.mkdir(parents=True, exist_ok=True)
        save_report.write_text("\n".join(lines) + "\n", encoding="utf-8")
        raise RuntimeError("没有可用于未收敛交付的 drift/style 合格版本")
    candidates.sort(key=lambda x: (x[0], x[1]))
    composite, selected_round, selected_gate, selected_review = candidates[0]
    tag = f"v{selected_round}"
    selection = {"selected_tag": tag, "selected_round": selected_round, "composite": composite,
                 "rule": "min(composite) where drift=0 and structure/style pass", "rounds_considered": rounds}
    lines.append(f"\n## 选择\n- 选择 **{tag}**，综合分 **{composite:.2%}**，为 drift/style 合格版本中的最低值。")
    report_path = root / "08_final" / "未收敛报告.md"
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    gate = copy.deepcopy(selected_gate)
    gate["verdict"] = "NONCONVERGENT"
    gate["frozen"] = False
    result = _deliver(selected_round, tag, gate, root, verdict="NONCONVERGENT", selection=selection)
    result["selection"] = selection
    result["nonconvergence_report"] = str(report_path)
    return result


def main():
    import yaml
    if len(sys.argv) > 1 and sys.argv[1] == "finalize_nonconvergence":
        rounds = int(sys.argv[2]) if len(sys.argv) > 2 else 3
        print(json.dumps(finalize_nonconvergence(rounds), ensure_ascii=False, indent=2))
        return
    if len(sys.argv) > 1 and sys.argv[1] == "refresh_evidence":
        print(json.dumps(refresh_evidence(), ensure_ascii=False, indent=2))
        return
    cfg = yaml.safe_load((ROOT / "00_config" / "sop.yaml").read_text(encoding="utf-8"))
    round_no = int(sys.argv[1]) if len(sys.argv) > 1 else 1
    tag = sys.argv[2] if len(sys.argv) > 2 else f"v{round_no}"
    gate = evaluate(cfg, round_no, tag)
    print(json.dumps({k: gate[k] for k in ("round", "verdict", "downgraded", "fail_items",
                                           "reliability_fail_items", "regressed_paras", "next_scope")},
                     ensure_ascii=False, indent=2))
    if gate["verdict"] == "PASS":
        print("FREEZE:", json.dumps(freeze(round_no, tag, gate), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
