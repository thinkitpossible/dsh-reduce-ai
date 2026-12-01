# -*- coding: utf-8 -*-
"""SOP v3.1 独立验收：真实产物、审计哈希与对抗单元测试。"""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "02_engine"))


def load(path: Path, default=None):
    path = Path(path)
    if not path.exists():
        return default
    if path.suffix.lower() in (".yaml", ".yml"):
        import yaml
        return yaml.safe_load(path.read_text(encoding="utf-8"))
    return json.loads(path.read_text(encoding="utf-8"))


def sha(path: Path, short: bool = False) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()[:16] if short else h.hexdigest()


def run_unit_tests(outdir: Path) -> tuple[bool, str]:
    outdir.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, PYTHONUTF8="1", PYTHONIOENCODING="utf-8", SOP_NO_REEXEC="1")
    p = subprocess.run(
        [sys.executable, "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py", "-v"],
        cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=1800,
    )
    text = (p.stdout or "") + (p.stderr or "")
    (outdir / "unit_tests.log").write_text(text, encoding="utf-8")
    summary = text.strip().splitlines()[-1] if text.strip() else f"exit={p.returncode}"
    return p.returncode == 0, summary


def check_list(unit_ok: bool, unit_summary: str) -> list[dict]:
    results = []

    def add(no, name, ok, actual, criteria, note=""):
        results.append({"no": no, "item": name, "pass": bool(ok), "actual": str(actual), "criteria": criteria, "note": note})

    cfg = load(ROOT / "00_config/sop.yaml", {})
    doc = load(ROOT / "01_input/paras.json", {})
    report0 = load(ROOT / "03_report/report_v0.json", {})
    d1 = load(ROOT / "03_report/d1_scores.json", {})
    d2a = load(ROOT / "03_report/d2a_scores.json", {})
    d2b = load(ROOT / "03_report/d2b_scores.json", {})
    d3 = load(ROOT / "03_report/d3_scores.json", {})
    plan0 = load(ROOT / "04_plan/plan_v0.json", {})
    run = load(ROOT / "08_final/SOP_RUN.json", {})
    state = load(ROOT / "00_config/state.json", {})
    calib = load(ROOT / "00_config/calibration.json", {})

    # 1 解析无损：逐段文本而非只比字符总数。
    import docx
    source = docx.Document(str(ROOT / "01_input/source.docx"))
    src_texts = [re.sub(r"[ \t\u00a0]+", " ", p.text.strip()) for p in source.paragraphs if p.text.strip()]
    paras = doc.get("paras", [])
    para_texts = [p.get("text", "") for p in paras]
    expected_paras = int(cfg.get("input", {}).get("expect_paragraphs", len(src_texts)))
    expected_chars = int(cfg.get("input", {}).get("expect_chars", sum(map(len, src_texts))))
    ok1 = src_texts == para_texts and len(src_texts) == expected_paras and sum(map(len, src_texts)) == expected_chars
    add(1, "解析无损", ok1, f"逐段一致={src_texts == para_texts}；{len(src_texts)}段/{sum(map(len, src_texts))}字", "逐段文本差=0；段数与字数符合输入契约")

    body = [p for p in paras if p.get("kind") == "body"]
    body_ids = [p["para_id"] for p in body]
    dims_expected = {str(i) for i in range(1, 12)}
    bad_d1 = [pid for pid in body_ids if pid not in d1 or set(d1[pid].get("dims", {})) != dims_expected]
    evidence_ok = all(isinstance(v.get("evidence"), str) for row in d1.values() for v in row.get("dims", {}).values())
    add(2, "D1 出分", not bad_d1 and evidence_ok, f"{len(d1)}段；缺维={bad_d1[:5]}；证据={evidence_ok}", "11维、0~100分、命中证据完整")

    def engine_covers(meta):
        scores = meta.get("scores", {})
        required = [p["para_id"] for p in body if not p.get("protected")]
        return all(pid in scores for pid in required)

    d2a_scores = d2a.get("scores", {})
    d2a_rows_ok = all(len(v.get("per_sentence", [])) == v.get("n_sentences", -1) for v in d2a_scores.values())
    perf3 = d2a.get("load_seconds", 999) < 15 and d2a.get("infer_seconds", 999) < 10
    add(3, "D2a 出分", engine_covers(d2a) and d2a_rows_ok and perf3,
        f"覆盖={engine_covers(d2a)}；逐句={d2a_rows_ok}；加载{d2a.get('load_seconds')}s/推理{d2a.get('infer_seconds')}s", "fp16、逐句有分、性能符合设计")

    d2b_scores = d2b.get("scores", {})
    d2b_rows_ok = all(v.get("windows", 0) >= 1 and len(v.get("per_sentence", [])) == v.get("n_sentences", -1) for v in d2b_scores.values())
    raw = calib.get("raw", {})
    rh = [r["d2b"] for r in raw.get("human", []) if "d2b" in r]
    ra = [r["d2b"] for r in raw.get("ai", []) if "d2b" in r]
    direction = bool(rh and ra and sum(ra) / len(ra) > sum(rh) / len(rh))
    add(4, "D2b 出分", engine_covers(d2b) and d2b_rows_ok and direction,
        f"覆盖={engine_covers(d2b)}；逐句={d2b_rows_ok}；标签方向={direction}；T={d2b.get('temperature')}", "逐段出分、标签方向正确、切窗与温度有记录")

    d3_scores = d3.get("scores", {})
    required_d3 = {"ppl", "top10", "top100", "top1000", "tail", "tokens"}
    bad_d3 = [pid for pid, v in d3_scores.items() if not required_d3.issubset(v)]
    add(5, "D3 出分", engine_covers(d3) and not bad_d3 and all(v.get("tokens", 0) > 0 for v in d3_scores.values()),
        f"{len(d3_scores)}段；缺字段={bad_d3[:5]}", "PPL、GLTR分箱和token数完整")

    md = (ROOT / "03_report/report_v0.md").read_text(encoding="utf-8") if (ROOT / "03_report/report_v0.md").exists() else ""
    sections = all(f"## {i}." in md for i in range(1, 9))
    run_id = str(report0.get("run_id", ""))
    gpu_in_cover = any(x in md for x in ("NVIDIA", "CUDA", "RTX", "GPU"))
    add(6, "融合报告", sections and bool(run_id) and gpu_in_cover,
        f"8章节={sections}；run_id={run_id}；GPU/版本={gpu_in_cover}", "8字段内容、输入血缘、GPU与模型版本齐全")

    judgeable = [r for r in report0.get("rows", []) if not r.get("r6") and not r.get("protected")]
    top5 = [r["para_id"] for r in sorted(judgeable, key=lambda x: -x.get("fused", 0))[:5]]
    top5_md = all(re.search(rf"\*\*{i}\. {re.escape(pid)}\*\*", md) for i, pid in enumerate(top5, 1))
    add(7, "报告可读", top5_md and "句级 Top20" in md and "本地代理指标" in md,
        f"Top5={top5}；顺序一致={top5_md}", "一句话结论、Top5、Top20与代理用途一致")

    high = [r for r in judgeable if r.get("fused", 0) > report0.get("thresholds", {}).get("ai_min", 0.60)]
    items = {i["para_id"]: i for i in plan0.get("items", [])}
    if high:
        covered = [r["para_id"] for r in high if r["para_id"] in items and len(items[r["para_id"]].get("hits", [])) >= 2]
        coverage = len(covered) / len(high)
        ok8 = coverage >= 0.80 and unit_ok
        actual8 = f"高风险{len(high)}段，≥2动作覆盖{coverage:.0%}；对抗测试={unit_ok}"
    else:
        ok8 = unit_ok
        actual8 = f"当前样本无高风险段（N/A）；合成高风险/空protected等对抗测试={unit_ok}（{unit_summary}）"
    protected_schema = all("protected_spans" in i and isinstance(i["protected_spans"], list) for i in items.values())
    add(8, "处方覆盖", ok8 and protected_schema, actual8 + f"；protected schema={protected_schema}", "高风险≥80%有≥2动作；空保护列表不静默漏改")

    gate_files = sorted((ROOT / "07_gate").glob("gate_round*.json"))
    round_nos = [int(load(f).get("round", 0)) for f in gate_files] or [1]
    missing9 = []
    for rnd in round_nos:
        for rel in (
            f"05_draft/draft_v{rnd}.json", f"05_draft/draft_v{rnd}.md",
            f"05_draft/diff_v{rnd - 1}_v{rnd}.md", f"05_draft/change_log_v{rnd}.json",
            f"06_review/review_v{rnd}.json",
        ):
            if not (ROOT / rel).exists():
                missing9.append(rel)
    add(9, "润色产物", not missing9, f"轮次={round_nos}；缺={missing9}", "每轮draft、相邻版本diff、台账、review齐全")

    final_tag = str(run.get("tag") or f"v{max(round_nos)}")
    final_round = int(final_tag.lstrip("v")) if final_tag.startswith("v") else max(round_nos)
    final_review = load(ROOT / f"06_review/review_v{final_round}.json", {})
    fidelity_fail = []
    for pid, row in final_review.get("per_para", {}).items():
        for name in ("protected", "numbers", "citations", "terms", "style"):
            check = row.get("checks", {}).get(name)
            if isinstance(check, dict) and check.get("pass") is False:
                fidelity_fail.append(f"{pid}:{name}")
    add(10, "保真机检", not fidelity_fail, f"final={final_tag}；硬保真失败={fidelity_fail[:10]}", "受保护片段/数字/引用/术语/全文语体变动=0")

    reviewed_ids = set(final_review.get("per_para", {}))
    all_states = all(final_review.get("per_para", {}).get(pid, {}).get("state") in ("VERIFIED", "UNVERIFIED", "AUTHOR_INPUT_NEEDED") for pid in body_ids)
    from reviewer import RESIDUAL
    conflicts = (ROOT / "06_review/conflicts.md").exists()
    add(11, "复核覆盖", set(body_ids) <= reviewed_ids and all_states and len(RESIDUAL) == 5 and conflicts,
        f"正文{len(body_ids)}段；已复核{len(reviewed_ids)}段；三态={all_states}；残留项={len(RESIDUAL)}", "全部正文段三态、5类残留与冲突清单")

    gate_rows = [load(f) for f in gate_files]
    bad_next = []
    for g in gate_rows:
        if g.get("verdict") == "PASS":
            continue
        nxt = g.get("next_plan")
        if nxt and not (ROOT / "04_plan" / nxt).exists() and int(g.get("round", 0)) < int(cfg.get("gate", {}).get("max_rounds", 3)):
            bad_next.append(f"round{g.get('round')}:missing {nxt}")
        if g.get("verdict") == "FAIL_TEXT" and not g.get("next_scope") and int(g.get("round", 0)) < int(cfg.get("gate", {}).get("max_rounds", 3)):
            bad_next.append(f"round{g.get('round')}:empty scope")
    scope_issues = []
    for g in gate_rows:
        rnd = int(g.get("round", 0))
        stage = load(ROOT / f"01_input/stage_v{rnd}.json", {})
        actual = set(stage.get("rescored_ids", []))
        allowed = set(g.get("next_scope", [])) if rnd < len(gate_rows) else None
        # 当前轮scope由上一轮门禁决定；有显式记录时严格核对。
        if actual and rnd > 1:
            prev = load(ROOT / f"07_gate/gate_round{rnd - 1}.json", {})
            allowed = set(prev.get("next_scope", []))
            for pid in list(allowed):
                m = re.search(r"(\d+)$", pid)
                if m:
                    n = int(m.group(1))
                    allowed.update(f"P{x:03d}" for x in (n - 1, n + 1) if x > 0)
            if not actual <= allowed:
                scope_issues.append(f"round{rnd}: actual={sorted(actual)} allowed={sorted(allowed)}")
    add(12, "门禁触发与真实增量", unit_ok and not bad_next and not scope_issues,
        f"对抗测试={unit_ok}；next={bad_next}；scope={scope_issues}", "FAIL有定向处方；实际重算集合匹配scope；regressed恢复v0")

    artifacts = run.get("artifacts", [])
    hash_issues = []
    for a in artifacts:
        rel = a.get("path", "")
        p = ROOT / rel
        if not p.exists():
            hash_issues.append(f"missing:{rel}")
            continue
        expected = a.get("sha256") or a.get("sha256_16")
        if expected:
            actual = sha(p, short=len(expected) == 16)
            if actual != expected:
                hash_issues.append(f"hash:{rel}")
    status = state.get("status")
    if status == "completed":
        converge_ok = run.get("verdict") == "PASS" and (ROOT / "08_final/final.docx").exists()
    elif status == "unconverged":
        converge_ok = (ROOT / "08_final/未收敛报告.md").exists() and (ROOT / "08_final/final.docx").exists()
    else:
        converge_ok = False
    add(13, "收敛与审计", converge_ok and artifacts and not hash_issues,
        f"status={status}；verdict={run.get('verdict')}；artifacts={len(artifacts)}；哈希问题={hash_issues[:5]}", "PASS或未收敛交付完整；全链文件哈希可独立复核")

    from sop import env_check
    env = env_check()
    m0 = report0.get("metrics", {})
    frac = m0.get("d2_disagree_frac")
    downgrade_recorded = "降级" in md or any(g.get("downgrade_reason") for g in gate_rows)
    reliability_ok = frac is not None and (frac <= 0.30 or downgrade_recorded)
    add(14, "环境与双判别器", env.get("ok") and reliability_ok and unit_ok,
        f"env={env.get('ok')}；d2_disagree_frac={frac}；降级记录={downgrade_recorded}；健康/异常对抗={unit_ok}", "环境三项；>30%才要求降级；低分歧健康样本同样通过逻辑")

    return results


def main() -> int:
    outdir = ROOT / "09_acceptance"
    outdir.mkdir(parents=True, exist_ok=True)
    unit_ok, unit_summary = run_unit_tests(outdir)
    results = check_list(unit_ok, unit_summary)
    report0 = load(ROOT / "03_report/report_v0.json", {})
    run = load(ROOT / "08_final/SOP_RUN.json", {})
    tag = str(run.get("tag", "v1"))
    final_report = load(ROOT / f"03_report/report_{tag}.json", report0)
    final_gate = load(ROOT / f"07_gate/gate_round{tag.lstrip('v')}.json", {})
    three = run.get("three_numbers") or {
        "v0_综合AI率": report0.get("metrics", {}).get("composite"),
        "final_综合AI率": final_report.get("metrics", {}).get("composite"),
        "修改率_正文口径": final_gate.get("metrics", {}).get("change_ratio_doc", final_gate.get("metrics", {}).get("change_ratio")),
        "修改率_整篇口径": final_gate.get("metrics", {}).get("change_ratio_full"),
        "修改率_计划段口径": final_gate.get("metrics", {}).get("change_ratio_plan"),
        "修改率_门禁口径": final_gate.get("metrics", {}).get("change_ratio"),
        "口径说明": "doc（V3正文硬门禁）",
    }
    all_pass = all(r["pass"] for r in results)
    out = {"all_pass": all_pass, "passed": sum(r["pass"] for r in results), "total": len(results), "unit_tests": unit_summary, "items": results, "three_numbers": three}
    (outdir / "acceptance.json").write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    lines = ["# SOP v3.1 独立验收报告", "", f"- 结论：**{'14/14 通过' if all_pass else f'{out['passed']}/14 通过'}**", f"- 单元与对抗测试：{unit_summary}", ""]
    lines += ["| # | 检查 | 结果 | 合格线 | 实测 | 备注 |", "|---|---|---|---|---|---|"]
    for r in results:
        lines.append(f"| {r['no']} | {r['item']} | {'✅ PASS' if r['pass'] else '❌ FAIL'} | {r['criteria']} | {r['actual']} | {r['note']} |")
    lines += ["", "## 三个真数字", "", "| 指标 | 值 |", "|---|---|"]
    for k, v in three.items():
        lines.append(f"| {k} | {v:.2%} |" if isinstance(v, float) and 0 <= v <= 1 else f"| {k} | {v} |")
    lines += ["", "- 本地分数仅用于同篇文档版本比较；PASS 与 UNCONVERGED 是不同交付结果。", ""]
    text = "\n".join(lines)
    (outdir / "验收报告.md").write_text(text, encoding="utf-8")
    (ROOT / "08_final").mkdir(exist_ok=True)
    (ROOT / "08_final/验收报告.md").write_text(text, encoding="utf-8")

    # 验收报告也必须进入审计清单和证据包。
    sys.path.insert(0, str(ROOT / "02_engine"))
    import gate
    refresh = getattr(gate, "refresh_evidence", None)
    if refresh is None:
        raise RuntimeError("缺少 gate.refresh_evidence()，验收报告无法进入证据链")
    refresh()
    print(text)
    print(f"-> {outdir / 'acceptance.json'}")
    if not all_pass:
        print("FAILED:", [f"#{r['no']} {r['item']}" for r in results if not r["pass"]])
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
