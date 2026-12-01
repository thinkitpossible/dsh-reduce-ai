#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""SOP 本地状态台：仅依赖 Python 标准库。

默认在项目根目录运行：python webapp.py --open
测试可通过 SOP_ROOT 与 SOP_PYTHON_EXECUTABLE 指向临时 fixture。
"""
from __future__ import annotations

import argparse
import base64
from collections import deque
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
import secrets
from urllib.parse import parse_qs, quote, urlsplit
from uuid import uuid4
import webbrowser

ROOT = Path(os.environ.get("SOP_ROOT") or Path(__file__).resolve().parent).expanduser().resolve()
WEB_ROOT = Path(__file__).resolve().parent / "web"
PYTHON_EXECUTABLE = os.environ.get("SOP_PYTHON_EXECUTABLE") or sys.executable
STATE_RELPATH = Path("00_config") / "state.json"
DOWNLOAD_DIRECTORIES = (
    "03_report",
    "05_draft",
    "06_review",
    "07_gate",
    "08_final",
    "09_acceptance",
)
ARTIFACT_DIRECTORIES = ("08_final", "09_acceptance")
REPORT_TAGS = ("v0", "v1", "v2", "v3")
MAX_REQUEST_BYTES = 64 * 1024
MAX_UPLOAD_BYTES = 8 * 1024 * 1024
UPLOAD_RELDIR = Path("01_input") / "uploads"
UPLOAD_META_RELPATH = Path("00_config") / "upload.json"
INPUT_SOURCE_RELPATH = Path("01_input") / "source.docx"
INPUT_SUFFIXES = (".docx", ".md", ".markdown", ".txt")
INPUT_KINDS = {".docx": "word", ".md": "markdown", ".markdown": "markdown", ".txt": "text"}
MAKE_INPUT_SCRIPT = "tools/make_input_docx.py"
STATE_DEFAULTS = {
    "status": "idle",
    "current_step": 0,
    "progress": 0,
    "current_round": 0,
    "max_rounds": 3,
    "message": "等待启动",
    "run_id": None,
    "verdict": None,
    "stages": {},
    "metrics": {},
    "errors": [],
    "log_file": None,
    "artifacts": [],
    "waiting_for": None,
}
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/app.css": ("app.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/favicon.svg": ("favicon.svg", "image/svg+xml"),
}


def server_time() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def inside(path: Path, directory: Path) -> bool:
    try:
        path.relative_to(directory)
        return True
    except ValueError:
        return False


def read_json(path: Path):
    with path.open("r", encoding="utf-8-sig") as handle:
        return json.load(handle)


def relative_name(path: Path, root: Path) -> str:
    return path.resolve().relative_to(root).as_posix()


def tail_lines(path: Path | None, count: int = 200) -> list[str]:
    if path is None or not path.is_file():
        return []
    with path.open("r", encoding="utf-8-sig", errors="replace") as handle:
        return list(deque((line.rstrip("\r\n") for line in handle), maxlen=count))


def safe_download_path(root: Path, relpath: str) -> Path:
    """Resolve first, then enforce both ROOT and the export-directory boundary."""
    if not relpath or "\x00" in relpath:
        raise ValueError("缺少 relpath")
    candidate = (root / relpath).resolve()
    if not inside(candidate, root):
        raise PermissionError("路径超出项目根目录")
    for directory in DOWNLOAD_DIRECTORIES:
        allowed = (root / directory).resolve()
        if inside(candidate, allowed):
            return candidate
    raise PermissionError("该目录不在下载白名单内")


def safe_upload_name(filename: str) -> tuple[str, str]:
    """把上传文件名收敛成安全的磁盘名；返回 (安全名, 扩展名)。"""
    raw = str(filename or "").replace("\x00", "").strip()
    if "/" in raw or "\\" in raw:
        raise ValueError("文件名不能包含路径分隔符")
    if raw.startswith(".") or raw in {"..", "."}:
        raise ValueError("文件名不可用")
    candidate = raw
    suffix = Path(candidate).suffix.lower()
    if suffix not in INPUT_SUFFIXES:
        raise ValueError(f"仅支持 {'、'.join(INPUT_SUFFIXES)} 文件")
    stem = Path(candidate).stem
    cleaned = "".join(ch for ch in stem if ch.isalnum() or ch in " _-（）()·")
    cleaned = " ".join(cleaned.split())[:80] or "article"
    return f"{cleaned}{suffix}", suffix


def docx_summary(path: Path) -> dict:
    """标准库方式统计 docx 正文非空段与字数，兼作损坏校验。"""
    import re as _re
    import xml.etree.ElementTree as _ET
    import zipfile

    ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    try:
        with zipfile.ZipFile(path) as archive:
            if "word/document.xml" not in archive.namelist():
                raise ValueError("不是有效的 Word 文档（缺少 word/document.xml）")
            xml = archive.read("word/document.xml")
    except zipfile.BadZipFile as exc:
        raise ValueError("Word 文件已损坏或不是 zip 容器") from exc
    try:
        root = _ET.fromstring(xml)
    except _ET.ParseError as exc:
        raise ValueError("Word 文档内容不是合法 XML") from exc

    body = root.find(f"{ns}body")
    if body is None:
        body = root
    paragraphs = 0
    chars = 0
    for para in body.findall(f"{ns}p"):
        text = "".join(node.text or "" for node in para.iter(f"{ns}t"))
        if not text.strip():
            continue
        paragraphs += 1
        chars += len(_re.sub(r"\s+", "", text))
    if not chars:
        # 表格或文本框里的文字：整篇兜底统计，避免把有效文档判成空。
        for node in root.iter(f"{ns}t"):
            chars += len(_re.sub(r"\s+", "", node.text or ""))
        paragraphs = paragraphs or 1
    if not chars:
        raise ValueError("文档没有任何可读文字")
    return {"paragraphs": paragraphs, "chars": chars}


class SOPHTTPServer(ThreadingHTTPServer):
    """Threaded server with a single, server-owned SOP child process."""

    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, handler_class, *, root: Path | None = None):
        self.root = Path(root or ROOT).expanduser().resolve()
        self.web_root = WEB_ROOT
        self.session_token = secrets.token_urlsafe(24)
        self.process: subprocess.Popen | None = None
        self.process_lock = threading.RLock()
        self.managed_run_id: str | None = None
        self.managed_log: Path | None = None
        self.managed_mode: str | None = None
        self.upload_dir = self.root / UPLOAD_RELDIR
        self.upload_meta_path = self.root / UPLOAD_META_RELPATH
        self.upload_lock = threading.RLock()
        self.input_cache: dict = {}
        super().__init__(address, handler_class)

    # ---------------------------------------------------------------- 输入封存

    def input_meta(self) -> dict:
        """当前挂载的输入文章：以 00_config/upload.json 为准，回落到 source.docx。"""
        meta: dict = {}
        if self.upload_meta_path.is_file():
            try:
                stored = read_json(self.upload_meta_path)
                if isinstance(stored, dict):
                    meta = stored
            except (OSError, ValueError):
                meta = {}
        source = self.root / INPUT_SOURCE_RELPATH
        if source.is_file():
            stat = source.stat()
            meta.setdefault("filename", source.name)
            meta["source"] = INPUT_SOURCE_RELPATH.as_posix()
            meta["source_bytes"] = stat.st_size
            meta["source_modified"] = (
                datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(timespec="seconds")
            )
        meta["ready"] = source.is_file()
        meta["source_name"] = source.name
        if source.is_file() and not meta.get("chars"):
            # 没有 upload.json 的历史输入：按 mtime 缓存一次统计，避免每次轮询重读。
            stat_key = (str(source), source.stat().st_mtime_ns)
            cached = self.input_cache.get("summary")
            if cached and cached[0] == stat_key:
                summary = cached[1]
            else:
                try:
                    summary = docx_summary(source)
                    self.input_cache["summary"] = (stat_key, summary)
                except ValueError:
                    summary = None
            if summary:
                meta.setdefault("chars", summary["chars"])
                meta.setdefault("paragraphs", summary["paragraphs"])
        return meta

    def convert_to_docx(self, source: Path, target: Path, title: str = "") -> dict:
        """调用 tools/make_input_docx.py 把 md/txt 落成 docx。"""
        script = Path(__file__).resolve().parent / MAKE_INPUT_SCRIPT
        if not script.is_file():
            raise ValueError(f"缺少输入转换器：{MAKE_INPUT_SCRIPT}")
        command = [PYTHON_EXECUTABLE, str(script), "--src", str(source), "--out", str(target)]
        if title.strip():
            command += ["--title", title.strip()]
        env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
        try:
            result = subprocess.run(
                command,
                cwd=str(script.parent.parent),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=180,
                env=env,
            )
        except subprocess.TimeoutExpired as exc:
            raise ValueError("纯文本转换超时（180s）") from exc
        if result.returncode != 0 or not target.is_file():
            detail = (result.stderr or result.stdout or "").strip().splitlines()
            raise ValueError(f"纯文本转换失败：{detail[-1] if detail else result.returncode}")
        payload: dict = {}
        for line in reversed(result.stdout.strip().splitlines()):
            try:
                parsed = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(parsed, dict):
                payload = parsed
                break
        return payload

    def store_upload(self, filename: str, data: bytes, title: str = "") -> dict:
        """把一次上传封存为本次实验的唯一输入（01_input/source.docx）。"""
        with self.upload_lock:
            if self.process_running():
                raise RuntimeError("当前有实验正在读取输入，请先停止后再封存新文章")
            if not data:
                raise ValueError("上传内容为空")
            if len(data) > MAX_UPLOAD_BYTES:
                raise ValueError(f"文件超过 {MAX_UPLOAD_BYTES // (1024 * 1024)} MB 上限")
            safe_name, suffix = safe_upload_name(filename)
            kind = INPUT_KINDS.get(suffix, "text")
            digest = hashlib.sha256(data).hexdigest()
            stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
            self.upload_dir.mkdir(parents=True, exist_ok=True)
            stored = self.upload_dir / f"{stamp}_{digest[:8]}_{safe_name}"
            stored.write_bytes(data)

            target = self.root / INPUT_SOURCE_RELPATH
            target.parent.mkdir(parents=True, exist_ok=True)
            temp = target.with_name(f"source.uploading{digest[:6]}.docx")
            try:
                if kind == "word":
                    docx_summary(stored)  # 损坏的 docx 在这里就拒绝，不进流程
                    shutil.copyfile(stored, temp)
                else:
                    self.convert_to_docx(stored, temp, title)
                summary = docx_summary(temp)
                temp.replace(target)
            finally:
                if temp.exists():
                    try:
                        temp.unlink()
                    except OSError:
                        pass

            meta = {
                "filename": safe_name,
                "original": str(filename),
                "kind": kind,
                "bytes": len(data),
                "sha256": digest,
                "sha8": digest[:8],
                "paragraphs": summary["paragraphs"],
                "chars": summary["chars"],
                "uploaded_at": server_time(),
                "stored": relative_name(stored, self.root),
                "title": title.strip() or None,
                "source": INPUT_SOURCE_RELPATH.as_posix(),
                "source_bytes": target.stat().st_size,
                "source_modified": (
                    datetime.fromtimestamp(target.stat().st_mtime).astimezone().isoformat(timespec="seconds")
                ),
                "ready": True,
                "source_name": target.name,
            }
            self.upload_meta_path.parent.mkdir(parents=True, exist_ok=True)
            self.upload_meta_path.write_text(
                json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            return meta

    def process_running(self) -> bool:
        with self.process_lock:
            return self.process is not None and self.process.poll() is None

    def start_run(self, mode: str, fresh: bool) -> dict:
        with self.process_lock:
            if self.process is not None and self.process.poll() is None:
                raise RuntimeError("已有由本状态台启动的 SOP 任务正在运行")

            run_id = f"web-{datetime.now().strftime('%Y%m%d-%H%M%S')}-{uuid4().hex[:8]}"
            command = [
                PYTHON_EXECUTABLE,
                "sop.py",
                "run",
                "--mode",
                mode,
                "--fresh" if fresh else "--resume",
            ]
            logs = self.root / "logs"
            logs.mkdir(parents=True, exist_ok=True)
            log_path = logs / f"{run_id}.log"
            environment = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
            options = {}
            if os.name == "nt":
                options["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            else:
                options["start_new_session"] = True

            try:
                with log_path.open("ab") as output:
                    output.write(
                        (f"[webapp] {server_time()} $ {' '.join(command)}\n").encode("utf-8")
                    )
                    output.flush()
                    process = subprocess.Popen(
                        command,
                        cwd=str(self.root),
                        stdin=subprocess.DEVNULL,
                        stdout=output,
                        stderr=subprocess.STDOUT,
                        env=environment,
                        **options,
                    )
            except OSError:
                # A failed launch must never leave a stale managed process behind.
                self.process = None
                raise

            self.process = process
            self.managed_run_id = run_id
            self.managed_log = log_path
            self.managed_mode = mode
            return {
                "accepted": True,
                "run_id": run_id,
                "pid": process.pid,
                "mode": mode,
                "fresh": fresh,
                "command": command,
                "log_file": relative_name(log_path, self.root),
                "server_time": server_time(),
            }

    def stop_managed(self) -> dict:
        """Terminate only the direct child created by start_run; never scan by name."""
        with self.process_lock:
            process = self.process
            if process is None or process.poll() is not None:
                return {"stopped": False, "message": "当前没有由本状态台启动的运行中任务"}
            run_id = self.managed_run_id
            forced = False
            if os.name == "nt":
                # 仅终止本状态台拥有的 PID 树，包含 sop.py 启动的模型子进程。
                subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], capture_output=True, check=False)
                returncode = process.wait(timeout=4)
                forced = True
            else:
                process.terminate()
                try:
                    returncode = process.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    process.kill()
                    returncode = process.wait(timeout=2)
                    forced = True
            state_path = self.root / STATE_RELPATH
            try:
                stored = read_json(state_path) if state_path.is_file() else {}
                stored.update(status="stopped", verdict="STOPPED", current_step="stopped",
                              message="已由状态台停止；可使用 --resume 续跑", finished_at=server_time())
                state_path.parent.mkdir(parents=True, exist_ok=True)
                state_path.write_text(json.dumps(stored, ensure_ascii=False, indent=2), encoding="utf-8")
            except (OSError, ValueError, TypeError):
                pass
            return {
                "stopped": True,
                "forced": forced,
                "run_id": run_id,
                "pid": process.pid,
                "returncode": returncode,
                "server_time": server_time(),
            }

    def resolve_log(self, state: dict) -> Path | None:
        candidates = []
        if state.get("log_file"):
            candidates.append(Path(str(state["log_file"])))
        if self.managed_log is not None:
            candidates.append(self.managed_log)
        for candidate in candidates:
            path = candidate if candidate.is_absolute() else self.root / candidate
            try:
                path = path.resolve()
            except OSError:
                continue
            if inside(path, self.root) and path.suffix.lower() in {".log", ".txt"}:
                return path
        logs = self.root / "logs"
        if logs.is_dir():
            files = [p for p in logs.glob("*.log") if p.is_file()]
            if files:
                return max(files, key=lambda p: p.stat().st_mtime)
        return None


class SOPHandler(BaseHTTPRequestHandler):
    server: SOPHTTPServer
    server_version = "SOPInstrument/1.0"
    sys_version = ""

    def log_message(self, fmt: str, *args) -> None:
        # Keep standard access logging, but avoid reverse-DNS and version leakage.
        print(f"[webapp] {self.address_string()} - {fmt % args}")

    def _headers(self, content_type: str, length: int) -> None:
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "img-src 'self' data:; connect-src 'self'; font-src 'self'; "
            "object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        )

    def send_json(self, status: int | HTTPStatus, payload) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(int(status))
        self._headers("application/json; charset=utf-8", len(body))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def error_json(self, status: int | HTTPStatus, message: str, **extra) -> None:
        self.send_json(status, {"error": message, "status": int(status), **extra})

    def read_payload(self, limit: int = MAX_REQUEST_BYTES) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ValueError("Content-Length 无效") from exc
        if length <= 0 or length > limit:
            raise ValueError("JSON 请求体为空或过大" if limit is MAX_REQUEST_BYTES else "上传内容为空或超过大小上限")
        raw = self.rfile.read(length)
        payload = json.loads(raw.decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("JSON 顶层必须是对象")
        return payload

    def state(self) -> dict:
        path = self.server.root / STATE_RELPATH
        stored = read_json(path) if path.is_file() else {}
        if not isinstance(stored, dict):
            raise ValueError("state.json 顶层必须是对象")
        result = dict(STATE_DEFAULTS)
        result.update(stored)
        return result

    def active_log(self, state: dict) -> Path | None:
        return self.server.resolve_log(state)

    def do_HEAD(self) -> None:  # noqa: N802
        self.do_GET()

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlsplit(self.path)
        path = parsed.path
        query = parse_qs(parsed.query, keep_blank_values=True)
        try:
            if path == "/api/health":
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "service": "sop-webapp",
                        "server_time": server_time(),
                        "process_running": self.server.process_running(),
                    },
                )
            elif path == "/api/status":
                state = self.state()
                log_path = self.active_log(state)
                state["server_time"] = server_time()
                state["session_token"] = self.server.session_token
                state["process_running"] = self.server.process_running()
                state["managed_run_id"] = self.server.managed_run_id
                state["managed_mode"] = self.server.managed_mode
                state["active_log_file"] = (
                    relative_name(log_path, self.server.root) if log_path else None
                )
                state["log_tail"] = "\n".join(tail_lines(log_path, 200))
                state["input"] = self.server.input_meta()
                self.send_json(HTTPStatus.OK, state)
            elif path == "/api/upload":
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "input": self.server.input_meta(),
                        "limits": {
                            "max_bytes": MAX_UPLOAD_BYTES,
                            "suffixes": list(INPUT_SUFFIXES),
                        },
                        "server_time": server_time(),
                    },
                )
            elif path == "/api/logs":
                raw_tail = query.get("tail", ["200"])[0]
                tail = int(raw_tail)
                if not 1 <= tail <= 2000:
                    raise ValueError("tail 必须在 1–2000 之间")
                state = self.state()
                log_path = self.active_log(state)
                lines = tail_lines(log_path, tail)
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "tail": tail,
                        "log_file": relative_name(log_path, self.server.root) if log_path else None,
                        "lines": lines,
                        "logs": lines,
                        "text": "\n".join(lines),
                        "server_time": server_time(),
                    },
                )
            elif path == "/api/report":
                tag = query.get("tag", [""])[0]
                if tag not in REPORT_TAGS:
                    raise ValueError("tag 仅支持 v0、v1、v2、v3")
                report_path = self.server.root / "03_report" / f"report_{tag}.json"
                if not report_path.is_file():
                    self.error_json(HTTPStatus.NOT_FOUND, f"报告 {tag} 尚未生成", tag=tag)
                    return
                self.send_json(HTTPStatus.OK, read_json(report_path))
            elif path == "/api/artifacts":
                self.send_json(HTTPStatus.OK, self.artifacts())
            elif path == "/api/file":
                relpath = query.get("relpath", [""])[0]
                file_path = safe_download_path(self.server.root, relpath)
                if not file_path.is_file():
                    self.error_json(HTTPStatus.NOT_FOUND, "文件不存在")
                    return
                self.send_file(file_path)
            elif path in STATIC_FILES:
                filename, content_type = STATIC_FILES[path]
                static_path = self.server.web_root / filename
                if not static_path.is_file():
                    self.error_json(HTTPStatus.NOT_FOUND, "静态资源不存在")
                    return
                self.send_file(static_path, content_type=content_type, download=False)
            else:
                self.error_json(HTTPStatus.NOT_FOUND, "路径不存在")
        except PermissionError as exc:
            self.error_json(HTTPStatus.FORBIDDEN, str(exc))
        except (ValueError, json.JSONDecodeError) as exc:
            self.error_json(HTTPStatus.BAD_REQUEST, str(exc))
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception as exc:  # Keep API failures JSON-readable for the console.
            self.error_json(HTTPStatus.INTERNAL_SERVER_ERROR, f"服务端错误：{exc}")

    def validate_mutation(self) -> None:
        content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        if content_type != "application/json":
            raise PermissionError("运行/停止仅接受 application/json")
        supplied = self.headers.get("X-SOP-Token", "")
        if not supplied or not secrets.compare_digest(supplied, self.server.session_token):
            raise PermissionError("缺少或错误的 X-SOP-Token")
        fetch_site = self.headers.get("Sec-Fetch-Site", "").lower()
        if fetch_site and fetch_site != "same-origin":
            raise PermissionError("拒绝跨站运行控制请求")
        origin = self.headers.get("Origin", "").strip()
        if origin:
            expected = f"http://{self.headers.get('Host', '')}".rstrip("/")
            if origin.rstrip("/") != expected:
                raise PermissionError("Origin 与状态台不一致")

    def do_POST(self) -> None:  # noqa: N802
        path = urlsplit(self.path).path
        try:
            if path in ("/api/run", "/api/stop", "/api/upload"):
                self.validate_mutation()
            if path == "/api/upload":
                payload = self.read_payload(MAX_UPLOAD_BYTES * 2)
                filename = payload.get("filename")
                if not isinstance(filename, str) or not filename.strip():
                    raise ValueError("缺少 filename")
                title = payload.get("title") if isinstance(payload.get("title"), str) else ""
                encoded = payload.get("content_b64")
                inline = payload.get("text")
                if isinstance(encoded, str) and encoded.strip():
                    try:
                        data = base64.b64decode(encoded, validate=False)
                    except (ValueError, TypeError) as exc:
                        raise ValueError("content_b64 不是合法 base64") from exc
                elif isinstance(inline, str):
                    data = inline.encode("utf-8")
                else:
                    raise ValueError("需要 content_b64 或 text 字段")
                try:
                    meta = self.server.store_upload(filename, data, title)
                except RuntimeError as exc:
                    self.error_json(HTTPStatus.CONFLICT, str(exc), accepted=False)
                    return
                self.send_json(
                    HTTPStatus.CREATED,
                    {"accepted": True, "input": meta, "server_time": server_time()},
                )
            elif path == "/api/run":
                payload = self.read_payload()
                mode = payload.get("mode")
                fresh = payload.get("fresh")
                if mode not in {"auto", "manual"}:
                    raise ValueError("mode 必须为 auto 或 manual")
                if type(fresh) is not bool:
                    raise ValueError("fresh 必须为 boolean")
                try:
                    result = self.server.start_run(mode, fresh)
                except RuntimeError as exc:
                    self.error_json(HTTPStatus.CONFLICT, str(exc), accepted=False)
                    return
                except OSError as exc:
                    self.error_json(
                        HTTPStatus.INTERNAL_SERVER_ERROR,
                        f"SOP 启动失败：{exc}",
                        accepted=False,
                    )
                    return
                self.send_json(HTTPStatus.ACCEPTED, result)
            elif path == "/api/stop":
                # Consume an optional empty JSON body, but do not require one.
                self.send_json(HTTPStatus.OK, self.server.stop_managed())
            else:
                self.error_json(HTTPStatus.NOT_FOUND, "路径不存在")
        except PermissionError as exc:
            self.error_json(HTTPStatus.FORBIDDEN, str(exc))
        except (ValueError, json.JSONDecodeError, UnicodeDecodeError) as exc:
            self.error_json(HTTPStatus.BAD_REQUEST, str(exc))
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception as exc:
            self.error_json(HTTPStatus.INTERNAL_SERVER_ERROR, f"服务端错误：{exc}")

    def artifacts(self) -> dict:
        items = []
        for category in ARTIFACT_DIRECTORIES:
            base = (self.server.root / category).resolve()
            if not base.is_dir():
                continue
            for path in base.rglob("*"):
                if not path.is_file() or path.name.startswith("."):
                    continue
                resolved = path.resolve()
                if not inside(resolved, base) or not inside(resolved, self.server.root):
                    continue
                stat = resolved.stat()
                relpath = relative_name(resolved, self.server.root)
                items.append(
                    {
                        "name": resolved.name,
                        "relpath": relpath,
                        "category": category,
                        "kind": resolved.suffix.lower().lstrip(".") or "file",
                        "size": stat.st_size,
                        "modified": datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(timespec="seconds"),
                        "url": f"/api/file?relpath={quote(relpath)}",
                    }
                )
        priority = {
            "final.docx": 0,
            "final.md": 1,
            "证据包.zip": 2,
            "SOP_RUN.json": 3,
            "验收报告.md": 4,
            "acceptance.json": 5,
        }
        items.sort(key=lambda item: (priority.get(item["name"], 20), item["relpath"]))
        return {"artifacts": items, "count": len(items), "server_time": server_time()}

    def send_file(self, path: Path, *, content_type: str | None = None, download: bool = True) -> None:
        size = path.stat().st_size
        content_type = content_type or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if content_type.startswith("text/") and "charset=" not in content_type:
            content_type += "; charset=utf-8"
        self.send_response(HTTPStatus.OK)
        self._headers(content_type, size)
        self.send_header("Cache-Control", "no-cache" if not download else "no-store")
        if download:
            ascii_name = path.name.encode("ascii", "replace").decode("ascii").replace('"', "_")
            self.send_header(
                "Content-Disposition",
                f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(path.name)}",
            )
        self.end_headers()
        if self.command == "HEAD":
            return
        with path.open("rb") as handle:
            while chunk := handle.read(128 * 1024):
                self.wfile.write(chunk)


def create_server(host: str = "127.0.0.1", port: int = 8765, *, root: Path | None = None) -> SOPHTTPServer:
    return SOPHTTPServer((host, port), SOPHandler, root=root)


def main() -> None:
    parser = argparse.ArgumentParser(description="SOP 本地论文实验室状态台（标准库，无第三方依赖）")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址，默认 127.0.0.1")
    parser.add_argument("--port", type=int, default=8765, help="监听端口，默认 8765")
    parser.add_argument("--open", action="store_true", help="启动后打开默认浏览器")
    args = parser.parse_args()
    if args.host not in {"127.0.0.1", "localhost", "::1"}:
        parser.error("状态台仅允许回环地址监听；如需远程访问，请在受控反向代理后增加完整认证")

    server = create_server(args.host, args.port)
    shown_host = "127.0.0.1" if args.host in {"0.0.0.0", "::"} else args.host
    url = f"http://{shown_host}:{server.server_address[1]}/"
    print(f"SOP 论文实验室仪器台：{url}", flush=True)
    print(f"ROOT：{server.root}", flush=True)
    if args.open:
        timer = threading.Timer(0.8, webbrowser.open, args=(url,))
        timer.daemon = True
        timer.start()
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        print("\n正在关闭状态台…", flush=True)
    finally:
        if server.process_running():
            server.stop_managed()
        server.server_close()


if __name__ == "__main__":
    main()
