#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""SOP v3.1 状态机：检测 → 处方 → 润色 → 复核 → 门禁 → 收敛/未收敛交付。

常用（解释器用当前 64 位 Python；也可用环境变量 SOP_PYTHON 指定）：
  python sop.py run --mode auto --fresh
  python sop.py run --mode manual --resume
  python sop.py status --json
  python sop.py verify
  python webapp.py --open
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import struct
import subprocess
import sys
import time
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent
assert struct.calcsize("P") == 8, "必须用 64 位 Python（32 位解释器跑不了 torch）"
sys.path.insert(0, str(ROOT / "02_engine"))

from runtime import (  # noqa: E402
    default_state, event, get_state, input_fingerprint, load_json, mark,
    now, put_state, save_json, stage_progress, update_state,
)

# 可选的“规范解释器”：默认就是当前解释器；只有显式设置 SOP_PYTHON 才会 re-exec。
CANONICAL_PY = Path(os.environ.get("SOP_PYTHON") or sys.executable)
STATE_PATH = ROOT / "00_config" / "state.json"
LOG_PATH = ROOT / "logs" / "current_run.log"


def _reexec_canonical() -> None:
    if os.environ.get("SOP_NO_REEXEC") == "1" or not CANONICAL_PY.exists():
        return
    try:
        if Path(sys.executable).resolve() == CANONICAL_PY.resolve():
            return
    except OSError:
        pass
    env = dict(os.environ, SOP_NO_REEXEC="1")
    raise SystemExit(subprocess.call([str(CANONICAL_PY), str(Path(__file__).resolve()), *sys.argv[1:]], env=env))


def cfg() -> dict:
    import yaml
    return yaml.safe_load((ROOT / "00_config" / "sop.yaml").read_text(encoding="utf-8"))


def env_check() -> dict:
    out = {"ok": False, "python": sys.version.split()[0], "bits": struct.calcsize("P") * 8, "errors": []}
    try:
        import torch
        out.update(torch=torch.__version__, cuda_available=bool(torch.cuda.is_available()))
        if torch.cuda.is_available():
            out["gpu"] = torch.cuda.get_device_name(0)
            out["gpu_capability"] = ".".join(map(str, torch.cuda.get_device_capability(0)))
        else:
            out["errors"].append("CUDA 未就绪")
    except Exception as exc:
        out["errors"].append(f"torch: {exc}")
    try:
        import sklearn
        out["sklearn"] = sklearn.__version__
    except Exception as exc:
        out["errors"].append(f"sklearn: {exc}")
    try:
        import transformers
        from transformers import AutoModelForCausalLM, AutoModelForSequenceClassification  # noqa: F401
        out["transformers"] = transformers.__version__
    except Exception as exc:
        out["errors"].append(f"transformers: {exc}")
    try:
        import docx
        out["python_docx"] = docx.__version__
    except Exception as exc:
        out["errors"].append(f"docx: {exc}")
    out["ok"] = not out["errors"]
    return out


def run_script(rel: str, *args: object, timeout: int | None = None) -> str:
    cmd = [sys.executable, str(ROOT / rel), *map(str, args)]
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1",
               USE_TF="0", USE_FLAX="0", USE_JAX="0", TRANSFORMERS_NO_TF="1")
    line = f"\n$ {' '.join(cmd)}\n"
    print(line, end="", flush=True)
    LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    with LOG_PATH.open("a", encoding="utf-8") as log:
        log.write(line)
        log.flush()
        p = subprocess.Popen(
            cmd, cwd=str(ROOT), env=env, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", bufsize=1,
        )
        chunks: list[str] = []
        assert p.stdout is not None
        for text in p.stdout:
            chunks.append(text)
            print(text, end="", flush=True)
            log.write(text)
            log.flush()
        try:
            code = p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
            raise RuntimeError(f"{rel} 超时（{timeout}s）")
    if code:
        raise RuntimeError(f"{rel} 失败，exit={code}；详见 {LOG_PATH}")
    return "".join(chunks)


def cmd_env(_args) -> int:
    print(json.dumps(env_check(), ensure_ascii=False, indent=2))
    return 0


def cmd_init(_args) -> int:
    for sub in (
        "00_config", "01_input", "02_engine", "03_report", "04_plan", "05_draft",
        "06_review", "07_gate", "08_final", "09_acceptance", "calib", "logs",
        "models/raw", "skills", "tools", "tests/artifacts", "runs", "web",
    ):
        (ROOT / sub).mkdir(parents=True, exist_ok=True)
    source = ROOT / "01_input" / "source.docx"
    configured = Path(cfg().get("input", {}).get("docx", ""))
    if not source.exists() and configured.exists():
        shutil.copy2(configured, source)
    if not STATE_PATH.exists():
        state = default_state()
        state.update(created_at=now(), log_file="logs/current_run.log")
        put_state(state)
    print(f"initialized: {ROOT}")
    return 0


def _archive_generated() -> Path | None:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    archive = ROOT / "runs" / f"archive_{stamp}"
    movable = ["03_report", "04_plan", "05_draft", "06_review", "07_gate", "08_final", "09_acceptance"]
    existing = [name for name in movable if (ROOT / name).exists() and any((ROOT / name).iterdir())]
    input_files = [p for p in (ROOT / "01_input").glob("*") if p.name != "source.docx"]
    if not existing and not input_files and not STATE_PATH.exists():
        return None
    for name in existing:
        dest = archive / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(ROOT / name), str(dest))
    if input_files:
        (archive / "01_input").mkdir(parents=True, exist_ok=True)
        for p in input_files:
            shutil.move(str(p), str(archive / "01_input" / p.name))
    if STATE_PATH.exists():
        archive.mkdir(parents=True, exist_ok=True)
        shutil.copy2(STATE_PATH, archive / "00_config_state.json")
    return archive if archive.exists() else None


def _new_state(mode: str, archive: Path | None) -> None:
    fingerprint = input_fingerprint()
    state = default_state()
    state.update({
        "created_at": now(),
        "started_at": now(),
        "status": "running",
        "current_step": "init",
        "progress": 1,
        "message": "初始化运行环境",
        "run_id": f"sop-{fingerprint[:16]}",
        "input_sha256": fingerprint,
        "mode": mode,
        "archive": str(archive.relative_to(ROOT)) if archive else None,
        "log_file": "logs/current_run.log",
        "artifacts": {},
        "verdict": None,
        "max_rounds": int(cfg().get("gate", {}).get("max_rounds", 3)),
    })
    put_state(state)


def cmd_detect(args) -> int:
    chk = env_check()
    if not chk["ok"]:
        print(json.dumps(chk, ensure_ascii=False, indent=2))
        update_state(status="failed", message="环境未就绪", errors=chk["errors"])
        return 1
    rebuild = bool(getattr(args, "rebuild", False))
    if rebuild or not (ROOT / "01_input" / "paras.json").exists():
        mark("step0_prep", "running", step="step0", progress=5, message="解析 DOCX 与保护片段")
        run_script("02_engine/prep.py")
        mark("step0_prep", "done", step="step0", progress=10, message="预处理完成")
    for idx, (rel, name) in enumerate((
        ("02_engine/d1_rules.py", "D1 结构规则"),
        ("02_engine/d2a_roberta.py", "D2a HC3 判别器"),
        ("02_engine/d2b_bert.py", "D2b 论文域判别器"),
        ("02_engine/d3_likelihood.py", "D3 似然评分"),
    ), 1):
        mark(f"detect_{name}", "running", step="step1", progress=10 + idx * 7, message=f"{name}运行中")
        run_script(rel, timeout=1800)
        mark(f"detect_{name}", "done", step="step1", progress=10 + idx * 7, message=f"{name}完成")
    run_script("02_engine/fuse.py", "v0")
    metrics = stage_progress("v0")
    mark("step1_detect", "done", step="step1", progress=40, meta=metrics, message="三路检测与融合完成")
    update_state(metrics={**get_state().get("metrics", {}), "v0": metrics})
    return 0


def cmd_calibrate(_args) -> int:
    mark("step0_calibration", "running", step="step0", progress=5, message="标定集训练与独立验证")
    run_script("02_engine/calibration.py", timeout=3600)
    mark("step0_calibration", "done", step="step0", progress=10, message="标定完成")
    return 0


def cmd_plan(args) -> int:
    rnd = int(args.round)
    mark(f"plan_v{rnd}", "running", step="step2", message=f"生成第 {rnd + 1} 轮定向处方")
    run_script("02_engine/planner.py", rnd, args.scope or "", args.base_tag or "")
    plan = load_json(ROOT / "04_plan" / f"plan_v{rnd}.json", {}) or {}
    mark(f"plan_v{rnd}", "done", step="step2", meta={"items": plan.get("planned", 0)}, message=f"处方包含 {plan.get('planned', 0)} 段")
    return 0


def cmd_polish(args) -> int:
    rnd = int(args.round)
    mark(f"polish_v{rnd}", "running", step="step3", message=f"生成 draft_v{rnd}")
    run_script("02_engine/polisher.py", rnd - 1, "--base-tag", args.base_tag or f"v{rnd - 1}", timeout=600)
    mark(f"polish_v{rnd}", "done", step="step3", message=f"draft_v{rnd} 已生成")
    return 0


def cmd_stage(args) -> int:
    tag = args.tag
    mark(f"stage_{tag}", "running", step="step3", message=f"{tag} 增量复检中")
    run_script("02_engine/stage_eval.py", tag, timeout=1800)
    metrics = stage_progress(tag)
    all_metrics = get_state().get("metrics", {})
    all_metrics[tag] = metrics
    mark(f"stage_{tag}", "done", step="step3", meta=metrics, message=f"{tag} 增量复检完成")
    update_state(metrics=all_metrics)
    return 0


def cmd_review(args) -> int:
    rnd = int(args.round)
    mark(f"review_v{rnd}", "running", step="step4", message="全文保真、结构、语体与三态复核")
    run_script("02_engine/reviewer.py", rnd)
    review = load_json(ROOT / "06_review" / f"review_v{rnd}.json", {}) or {}
    mark(f"review_v{rnd}", "done", step="step4", meta={"machine_pass": review.get("machine_pass"), "issues": review.get("issues", [])}, message="复核完成")
    return 0


def cmd_changelog(args) -> int:
    run_script("tools/make_changelog.py", args.round)
    return 0


def cmd_gate(args) -> int:
    rnd = int(args.round)
    mark(f"gate_round{rnd}", "running", step="step5", message=f"第 {rnd} 轮门禁")
    run_script("02_engine/gate.py", rnd, args.tag)
    gate = load_json(ROOT / "07_gate" / f"gate_round{rnd}.json", {}) or {}
    mark(f"gate_round{rnd}", "done", step="step5", meta={"verdict": gate.get("verdict"), "next_scope": gate.get("next_scope", [])}, message=f"门禁：{gate.get('verdict')}")
    all_metrics = get_state().get("metrics", {})
    tag_metrics = dict(all_metrics.get(args.tag, {}))
    gate_metrics = gate.get("metrics", {})
    for key in ("change_ratio_doc", "change_ratio_full", "change_ratio_plan", "drift", "colloquial"):
        if key in gate_metrics:
            tag_metrics[key] = gate_metrics[key]
    all_metrics[args.tag] = tag_metrics
    top_metrics = {"change_ratio_doc": gate_metrics.get("change_ratio_doc"),
                   "change_ratio_full": gate_metrics.get("change_ratio_full"),
                   "change_ratio_plan": gate_metrics.get("change_ratio_plan")}
    all_metrics.update({k: v for k, v in top_metrics.items() if v is not None})
    update_state(verdict=gate.get("verdict"), current_round=rnd, metrics=all_metrics)
    return 0


def _finish_pass(round_no: int, tag: str) -> int:
    gate = load_json(ROOT / "07_gate" / f"gate_round{round_no}.json", {}) or {}
    artifacts = gate.get("artifacts", {}) if isinstance(gate, dict) else {}
    update_state(
        status="completed", current_step="done", progress=100, current_round=round_no,
        verdict="PASS", message=f"第 {round_no} 轮通过并冻结终稿", finished_at=now(),
        artifacts=artifacts,
    )
    event("运行完成", verdict="PASS", round=round_no, tag=tag)
    return 0


def _finish_unconverged(rounds: int) -> int:
    sys.path.insert(0, str(ROOT / "02_engine"))
    import gate as gate_mod
    fn = getattr(gate_mod, "finalize_nonconvergence", None)
    if fn is None:
        raise RuntimeError("gate.finalize_nonconvergence 尚未实现")
    try:
        result = fn(rounds)
    except TypeError:
        result = fn(max_rounds=rounds)
    artifacts = result.get("artifacts", result) if isinstance(result, dict) else {}
    update_state(
        status="unconverged", current_step="done", progress=100, current_round=rounds,
        verdict="UNCONVERGED", message="三轮完成：已输出未收敛报告与合格最优版本",
        finished_at=now(), artifacts=artifacts,
    )
    event("三轮未收敛，已交付最优版本", rounds=rounds)
    return 0


def cmd_run(args) -> int:
    resume = bool(args.resume)
    fresh = bool(args.fresh) or not resume
    archive = _archive_generated() if fresh else None
    cmd_init(argparse.Namespace())
    if fresh:
        LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        LOG_PATH.write_text(f"SOP run started {now()}\n", encoding="utf-8")
        _new_state(args.mode, archive)
    else:
        update_state(status="running", message="续跑 SOP", errors=[], finished_at=None)
    try:
        calib_ready = all((ROOT / "calib" / name).exists() for name in ("human.txt", "ai.txt", "mixed.txt"))
        if fresh and calib_ready:
            cmd_calibrate(argparse.Namespace())
        if not (ROOT / "03_report" / "report_v0.json").exists():
            cmd_detect(argparse.Namespace(rebuild=fresh))
        if not (ROOT / "04_plan" / "plan_v0.json").exists():
            cmd_plan(argparse.Namespace(round=0, scope="", base_tag="v0"))
        max_rounds = int(cfg().get("gate", {}).get("max_rounds", 3))
        start_round = 1
        if resume:
            waiting_round = get_state().get("waiting_for", {}).get("round") if isinstance(get_state().get("waiting_for"), dict) else None
            if waiting_round:
                start_round = int(waiting_round)
            else:
                start_round = next((n for n in range(1, max_rounds + 1)
                                    if not (ROOT / "07_gate" / f"gate_round{n}.json").exists()), max_rounds)
            for n in range(1, start_round + 1):
                prior = load_json(ROOT / "07_gate" / f"gate_round{n}.json", {}) or {}
                if prior.get("verdict") == "PASS":
                    return _finish_pass(n, f"v{n}")
        for rnd in range(start_round, max_rounds + 1):
            tag = f"v{rnd}"
            gate_path = ROOT / "07_gate" / f"gate_round{rnd}.json"
            if resume and gate_path.exists():
                prior = load_json(gate_path, {}) or {}
                if prior.get("verdict") == "PASS":
                    return _finish_pass(rnd, tag)
                if rnd < max_rounds and not (ROOT / "04_plan" / f"plan_v{rnd}.json").exists():
                    cmd_plan(argparse.Namespace(round=rnd, scope=",".join(prior.get("next_scope", [])), base_tag=tag))
                continue
            update_state(current_round=rnd, current_step="step3", progress=40 + (rnd - 1) * 18, message=f"开始第 {rnd}/{max_rounds} 轮")
            draft_path = ROOT / "05_draft" / f"draft_{tag}.json"
            if args.mode == "auto" and (getattr(args, "force_polish", False) or not draft_path.exists()):
                cmd_polish(argparse.Namespace(round=rnd, base_tag=f"v{rnd - 1}"))
            elif not draft_path.exists():
                waiting = {"round": rnd, "path": str(draft_path.relative_to(ROOT)), "plan": f"04_plan/plan_v{rnd - 1}.json"}
                update_state(status="waiting", current_step="step3", message=f"等待 {draft_path.name}；生成后使用 --resume 续跑", waiting_for=waiting)
                print(f"[WAIT] {draft_path}；完成后运行 sop.py run --mode manual --resume")
                return 2
            report_path = ROOT / "03_report" / f"report_{tag}.json"
            stage_needed = not report_path.exists() or draft_path.stat().st_mtime > report_path.stat().st_mtime
            if stage_needed:
                cmd_stage(argparse.Namespace(tag=tag))
            cmd_review(argparse.Namespace(round=rnd))
            cmd_changelog(argparse.Namespace(round=rnd))
            cmd_gate(argparse.Namespace(round=rnd, tag=tag))
            gate = load_json(gate_path, {}) or {}
            if gate.get("verdict") == "PASS":
                return _finish_pass(rnd, tag)
            if rnd < max_rounds:
                scope = ",".join(gate.get("next_scope", []))
                cmd_plan(argparse.Namespace(round=rnd, scope=scope, base_tag=tag))
        return _finish_unconverged(max_rounds)
    except Exception as exc:
        tb = traceback.format_exc()
        with LOG_PATH.open("a", encoding="utf-8") as log:
            log.write("\n" + tb + "\n")
        update_state(status="failed", current_step="failed", message=str(exc), errors=[str(exc)], finished_at=now())
        print(tb, file=sys.stderr)
        return 1


def cmd_status(args) -> int:
    state = get_state()
    if getattr(args, "json", False):
        print(json.dumps(state, ensure_ascii=False, indent=2))
        return 0
    print(f"SOP v3.1 root: {ROOT}")
    print(f"run_id: {state.get('run_id')} | status: {state.get('status')} | step: {state.get('current_step')} | round: {state.get('current_round')}/{state.get('max_rounds')}")
    print(f"progress: {state.get('progress')}% | verdict: {state.get('verdict')} | message: {state.get('message')}")
    for tag, metrics in sorted(state.get("metrics", {}).items()):
        if "composite" in metrics:
            print(f"  {tag}: 综合 {metrics['composite']:.1%} | max {metrics.get('max_para', 0):.1%} | 分歧 {metrics.get('mean_disagree', 0):.3f}")
    for name, stage in sorted(state.get("stages", {}).items()):
        print(f"  {name:28s} {stage.get('status'):8s} {stage.get('at')}")
    return 0


def cmd_verify(_args) -> int:
    run_script("tools/acceptance.py", timeout=1800)
    return 0


def cmd_selftest(_args) -> int:
    cmd = [sys.executable, "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py", "-v"]
    return subprocess.call(cmd, cwd=str(ROOT))


def cmd_dashboard(args) -> int:
    cmd = [sys.executable, str(ROOT / "webapp.py"), "--host", args.host, "--port", str(args.port)]
    if args.open:
        cmd.append("--open")
    return subprocess.call(cmd, cwd=str(ROOT))


def main() -> int:
    _reexec_canonical()
    parser = argparse.ArgumentParser(description="SOP v3.1 状态机")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("env")
    sub.add_parser("init")
    p = sub.add_parser("detect"); p.add_argument("--rebuild", action="store_true")
    sub.add_parser("calibrate")
    p = sub.add_parser("plan"); p.add_argument("--round", type=int, default=0); p.add_argument("--scope", default=""); p.add_argument("--base-tag", default="")
    p = sub.add_parser("polish"); p.add_argument("--round", type=int, default=1); p.add_argument("--base-tag", default="")
    p = sub.add_parser("stage"); p.add_argument("--tag", default="v1")
    p = sub.add_parser("review"); p.add_argument("--round", type=int, default=1)
    p = sub.add_parser("changelog"); p.add_argument("--round", type=int, default=1)
    p = sub.add_parser("gate"); p.add_argument("--round", type=int, default=1); p.add_argument("--tag", default="v1")
    p = sub.add_parser("run"); p.add_argument("--mode", choices=("auto", "manual"), default="auto")
    group = p.add_mutually_exclusive_group(); group.add_argument("--fresh", action="store_true"); group.add_argument("--resume", action="store_true")
    p.add_argument("--force-polish", action="store_true", help="仅当确需覆盖已有 draft 时重新生成")
    p = sub.add_parser("status"); p.add_argument("--json", action="store_true")
    sub.add_parser("verify")
    sub.add_parser("selftest")
    p = sub.add_parser("dashboard"); p.add_argument("--host", default="127.0.0.1"); p.add_argument("--port", type=int, default=8765); p.add_argument("--open", action="store_true")
    args = parser.parse_args()
    handlers = {
        "env": cmd_env, "init": cmd_init, "detect": cmd_detect, "calibrate": cmd_calibrate,
        "plan": cmd_plan, "polish": cmd_polish, "stage": cmd_stage, "review": cmd_review,
        "changelog": cmd_changelog, "gate": cmd_gate, "run": cmd_run, "status": cmd_status,
        "verify": cmd_verify, "selftest": cmd_selftest, "dashboard": cmd_dashboard,
    }
    return int(handlers[args.cmd](args) or 0)


if __name__ == "__main__":
    raise SystemExit(main())
