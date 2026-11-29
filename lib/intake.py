#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""把一次上传封存为 SOP 引擎的唯一输入（``01_input/source.docx``）。

与 ``webapp.py`` 的封存语义一致：扩展名白名单、大小上限、docx 结构校验、
md/txt 经 ``tools/make_input_docx.py`` 转 Word、原件留档到
``01_input/uploads/``、元信息写 ``00_config/upload.json``。

用法::

    python intake.py --root sop_aigc --src <临时文件> --name 文章.md [--title 标题]

成功时在 stdout 最后一行打印一份 JSON 摘要。
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

INPUT_SUFFIXES = (".docx", ".md", ".txt")
MAX_UPLOAD_BYTES = 8 * 1024 * 1024
INPUT_SOURCE = Path("01_input") / "source.docx"
UPLOAD_DIR = Path("01_input") / "uploads"
UPLOAD_META = Path("00_config") / "upload.json"
MAKE_INPUT_SCRIPT = Path("tools") / "make_input_docx.py"
NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


class IntakeError(ValueError):
    """A rejected upload, carrying a user-facing message."""


def safe_name(filename: str) -> tuple[str, str]:
    """把上传文件名收敛成安全的磁盘名；返回 (安全名, 扩展名)。"""
    raw = str(filename or "").replace("\x00", "").strip()
    if "/" in raw or "\\" in raw:
        raise IntakeError("文件名不能包含路径分隔符")
    if raw.startswith(".") or raw in {"..", "."}:
        raise IntakeError("文件名不可用")
    suffix = Path(raw).suffix.lower()
    if suffix not in INPUT_SUFFIXES:
        raise IntakeError(f"仅支持 {'、'.join(INPUT_SUFFIXES)} 文件")
    stem = Path(raw).stem
    cleaned = "".join(ch for ch in stem if ch.isalnum() or ch in " _-（）()·")
    cleaned = " ".join(cleaned.split())[:80] or "article"
    return f"{cleaned}{suffix}", suffix


def docx_summary(path: Path) -> dict:
    """标准库方式统计 docx 正文非空段与字数，兼作损坏校验。"""
    try:
        with zipfile.ZipFile(path) as archive:
            if "word/document.xml" not in archive.namelist():
                raise IntakeError("不是有效的 Word 文档（缺少 word/document.xml）")
            xml = archive.read("word/document.xml")
    except zipfile.BadZipFile as exc:
        raise IntakeError("Word 文件已损坏或不是 zip 容器") from exc
    try:
        root = ET.fromstring(xml)
    except ET.ParseError as exc:
        raise IntakeError("Word 文档内容不是合法 XML") from exc

    body = root.find(f"{NS}body")
    if body is None:
        body = root
    paragraphs = 0
    chars = 0
    for para in body.findall(f"{NS}p"):
        text = "".join(node.text or "" for node in para.iter(f"{NS}t"))
        if not text.strip():
            continue
        paragraphs += 1
        chars += len(re.sub(r"\s+", "", text))
    if not chars:
        for node in root.iter(f"{NS}t"):
            chars += len(re.sub(r"\s+", "", node.text or ""))
        paragraphs = paragraphs or 1
    if not chars:
        raise IntakeError("文档没有任何可读文字")
    return {"paragraphs": paragraphs, "chars": chars}


def convert_to_docx(root: Path, source: Path, target: Path, title: str) -> dict:
    """调用 tools/make_input_docx.py 把 md/txt 落成 docx。"""
    script = root / MAKE_INPUT_SCRIPT
    if not script.is_file():
        raise IntakeError(f"缺少输入转换器:{MAKE_INPUT_SCRIPT}")
    command = [sys.executable, str(script), "--src", str(source), "--out", str(target)]
    if title.strip():
        command += ["--title", title.strip()]
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
    try:
        result = subprocess.run(
            command, cwd=str(root), capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=180, env=env,
        )
    except subprocess.TimeoutExpired as exc:
        raise IntakeError("纯文本转换超时（180s）") from exc
    if result.returncode != 0 or not target.is_file():
        detail = (result.stderr or result.stdout or "").strip().splitlines()
        raise IntakeError(f"纯文本转换失败：{detail[-1] if detail else result.returncode}")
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


def store(root: Path, source: Path, filename: str, title: str) -> dict:
    """封存一份上传，返回与 webapp 相同的元信息结构。"""
    if not source.is_file():
        raise IntakeError("上传内容为空")
    data = source.read_bytes()
    if not data:
        raise IntakeError("上传内容为空")
    if len(data) > MAX_UPLOAD_BYTES:
        raise IntakeError(f"文件超过 {MAX_UPLOAD_BYTES // (1024 * 1024)} MB 上限")
    name, suffix = safe_name(filename)
    kind = "word" if suffix == ".docx" else "text"
    digest = hashlib.sha256(data).hexdigest()
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")

    upload_dir = root / UPLOAD_DIR
    upload_dir.mkdir(parents=True, exist_ok=True)
    stored = upload_dir / f"{stamp}_{digest[:8]}_{name}"
    stored.write_bytes(data)

    target = root / INPUT_SOURCE
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_name(f"source.uploading{digest[:6]}.docx")
    try:
        if kind == "word":
            docx_summary(stored)
            shutil.copyfile(stored, temp)
        else:
            convert_to_docx(root, stored, temp, title)
        summary = docx_summary(temp)
        temp.replace(target)
    finally:
        if temp.exists():
            try:
                temp.unlink()
            except OSError:
                pass

    stat = target.stat()
    meta = {
        "filename": name,
        "original": str(filename),
        "kind": kind,
        "bytes": len(data),
        "sha256": digest,
        "sha8": digest[:8],
        "paragraphs": summary["paragraphs"],
        "chars": summary["chars"],
        "uploaded_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
        "stored": stored.relative_to(root).as_posix(),
        "title": title.strip() or None,
        "source": INPUT_SOURCE.as_posix(),
        "source_bytes": stat.st_size,
        "source_modified": datetime.datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(timespec="seconds"),
        "ready": True,
        "source_name": target.name,
    }
    meta_path = root / UPLOAD_META
    meta_path.parent.mkdir(parents=True, exist_ok=True)
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    return meta


def main() -> int:
    parser = argparse.ArgumentParser(description="SOP 输入封存")
    parser.add_argument("--root", required=True)
    parser.add_argument("--src", required=True)
    parser.add_argument("--name", required=True)
    parser.add_argument("--title", default="")
    args = parser.parse_args()
    root = Path(args.root).expanduser().resolve()
    try:
        meta = store(root, Path(args.src), args.name, args.title)
    except IntakeError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 2
    except OSError as exc:
        print(json.dumps({"ok": False, "error": f"读写失败：{exc}"}, ensure_ascii=False))
        return 3
    print(json.dumps({"ok": True, "input": meta}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())