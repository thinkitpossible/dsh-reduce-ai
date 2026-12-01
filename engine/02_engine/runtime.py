# -*- coding: utf-8 -*-
"""SOP 共享运行时：动态根目录、原子 JSON、血缘哈希与状态事件。"""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
STATE_PATH = ROOT / "00_config" / "state.json"
_LOCK = threading.RLock()


def now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def atomic_write_text(path: Path, text: str) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def save_json(path: Path, obj: Any) -> None:
    atomic_write_text(Path(path), json.dumps(obj, ensure_ascii=False, indent=2) + "\n")


def load_json(path: Path, default: Any = None) -> Any:
    path = Path(path)
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def sha256_file(path: Path, short: bool = False) -> str:
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    value = h.hexdigest()
    return value[:16] if short else value


def sha256_text(text: str, short: bool = False) -> str:
    value = hashlib.sha256(text.encode("utf-8")).hexdigest()
    return value[:16] if short else value


def input_fingerprint() -> str:
    h = hashlib.sha256()
    for rel in (
        "01_input/source.docx",
        "00_config/sop.yaml",
        "00_config/calibration.json",
        "00_config/terms.txt",
    ):
        p = ROOT / rel
        h.update(rel.encode("utf-8"))
        if p.exists():
            h.update(str(p.stat().st_size).encode("ascii"))
            h.update(sha256_file(p).encode("ascii"))
    return h.hexdigest()


def default_state() -> dict:
    return {
        "version": 3,
        "status": "idle",
        "current_step": "idle",
        "progress": 0,
        "current_round": 0,
        "max_rounds": 3,
        "message": "等待运行",
        "stages": {},
        "metrics": {},
        "errors": [],
        "events": [],
    }


def get_state() -> dict:
    state = load_json(STATE_PATH, None)
    if not isinstance(state, dict):
        return default_state()
    base = default_state()
    base.update(state)
    return base


def put_state(state: dict) -> None:
    state["updated_at"] = now()
    save_json(STATE_PATH, state)


def update_state(**patch: Any) -> dict:
    with _LOCK:
        state = get_state()
        state.update(patch)
        put_state(state)
        return state


def event(message: str, **fields: Any) -> None:
    with _LOCK:
        state = get_state()
        events = list(state.get("events", []))
        events.append({"at": now(), "message": message, **fields})
        state["events"] = events[-200:]
        put_state(state)


def mark(stage: str, status: str = "done", *, step: str | None = None,
         progress: int | None = None, meta: dict | None = None,
         message: str | None = None) -> dict:
    with _LOCK:
        state = get_state()
        state.setdefault("stages", {})[stage] = {
            "status": status,
            "at": now(),
            "meta": meta or {},
        }
        if step is not None:
            state["current_step"] = step
        if progress is not None:
            state["progress"] = max(0, min(100, int(progress)))
        if message is not None:
            state["message"] = message
        events = list(state.get("events", []))
        events.append({"at": now(), "stage": stage, "status": status,
                       "message": message or f"{stage}: {status}", "meta": meta or {}})
        state["events"] = events[-200:]
        put_state(state)
        return state


def stage_progress(report_tag: str) -> dict:
    report = load_json(ROOT / "03_report" / f"report_{report_tag}.json", {}) or {}
    return report.get("metrics", {})
