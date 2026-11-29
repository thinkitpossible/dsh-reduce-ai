#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""导出源 DOCX 的**文档顺序**：段落、表格、插图在正文里出现的真实次序。

SOP 引擎（``02_engine/prep.py``）只把段落文本写进 ``paras.json``，表格被单独
收进 ``tables`` 列表，插图（``word/media/*``）直接丢弃——所以页面只能看到
「图 2-2 …」「表 2-4 …」这样的题注，看不到本体。

本脚本不做评分，只补回"文档长什么样"：
- 按 ``word/document.xml`` 的 ``body`` 子元素顺序，产出 ``p`` / ``table`` /
  ``image`` 三种片段的序列；
- 每个表格直接带完整 ``rows``（二维文本），不依赖引擎的 ``table_id`` 顺序
  （实测引擎的编号与文档顺序不一致）；
- 插图经 ``document.xml.rels`` 解析到 ``word/media/*``，导出到 ``--media``。

用法::

    python layout.py --root sop_aigc --out <cache>/layout.json --media <cache>/media

成功时在 stdout 打印一行 JSON 摘要。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
V = "{urn:schemas-microsoft-com:vml}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
PKG = "{http://schemas.openxmlformats.org/package/2006/relationships}"

IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp")
MAX_CELL_CHARS = 400


class LayoutError(RuntimeError):
    """A DOCX that cannot be laid out."""


def paragraph_text(node: ET.Element) -> str:
    """段落里的可见文本（含超链接、域结果，不含删除修订）。"""
    parts = []
    for child in node.iter():
        if child.tag == f"{W}t" and child.text:
            parts.append(child.text)
        elif child.tag == f"{W}tab":
            parts.append("\t")
        elif child.tag == f"{W}br":
            parts.append("\n")
    return "".join(parts)


def table_rows(node: ET.Element) -> list[list[str]]:
    """把一张表读成二维文本；合并单元格只取文本，不做跨行展开。"""
    rows = []
    for tr in node.findall(f"{W}tr"):
        cells = []
        for tc in tr.findall(f"{W}tc"):
            text = " ".join(paragraph_text(p).strip() for p in tc.findall(f"{W}p"))
            text = re.sub(r"\s+", " ", text).strip()
            cells.append(text[:MAX_CELL_CHARS])
        if any(cell for cell in cells):
            rows.append(cells)
    return rows


def relationships(archive: zipfile.ZipFile) -> dict[str, str]:
    """rId → 包内路径（用于把图片引用解析到 word/media/…）。"""
    try:
        raw = archive.read("word/_rels/document.xml.rels")
    except KeyError:
        return {}
    mapping: dict[str, str] = {}
    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        return mapping
    for rel in root.findall(f"{PKG}Relationship"):
        rid = rel.get("Id")
        target = rel.get("Target")
        if not rid or not target:
            continue
        if target.startswith("/"):
            resolved = target.lstrip("/")
        elif target.startswith("word/"):
            resolved = target
        else:
            resolved = f"word/{target}"
        mapping[rid] = resolved.replace("\\", "/")
    return mapping


def build(source: Path, media_dir: Path | None) -> dict:
    """解析 DOCX，返回片段序列与图片清单。"""
    stat = source.stat()
    fingerprint = {"size": stat.st_size, "mtimeMs": int(stat.st_mtime * 1000)}
    with zipfile.ZipFile(source) as archive:
        try:
            document = archive.read("word/document.xml")
        except KeyError as exc:
            raise LayoutError("不是有效的 Word 文档（缺少 word/document.xml）") from exc
        rels = relationships(archive)
        try:
            root = ET.fromstring(document)
        except ET.ParseError as exc:
            raise LayoutError("document.xml 不是合法 XML") from exc

        body = root.find(f"{W}body")
        if body is None:
            raise LayoutError("没有 body 节点")

        seq: list[dict] = []
        images: list[dict] = []
        paragraph_count = 0
        table_count = 0
        exported: dict[str, str] = {}

        def export_image(target: str) -> str | None:
            """把包内图片写到 media 目录，返回对外文件名。"""
            if not target.startswith("word/media/"):
                return None
            name = Path(target).name
            if not name.lower().endswith(IMAGE_SUFFIXES):
                return None
            if name in exported:
                return exported[name]
            if media_dir is None:
                return None
            media_dir.mkdir(parents=True, exist_ok=True)
            destination = media_dir / name
            try:
                with archive.open(target) as handle, destination.open("wb") as out:
                    shutil.copyfileobj(handle, out)
            except KeyError:
                return None
            exported[name] = name
            images.append({
                "file": name,
                "bytes": destination.stat().st_size,
                "source": target,
            })
            return name

        for child in list(body):
            tag = child.tag
            if tag == f"{W}p":
                text = paragraph_text(child).strip()
                anchor = f"P{paragraph_count:03d}" if paragraph_count > 0 else None
                if text:
                    paragraph_count += 1
                    anchor = f"P{paragraph_count:03d}"
                    seq.append({"type": "p", "id": anchor})
                for blip in child.iter(f"{A}blip"):
                    rid = blip.get(f"{R}embed")
                    target = rels.get(rid or "")
                    if target is None:
                        continue
                    name = export_image(target)
                    if name is not None:
                        seq.append({"type": "image", "file": name, "after": anchor})
                for imagedata in child.iter(f"{V}imagedata"):
                    rid = imagedata.get(f"{R}id")
                    target = rels.get(rid or "")
                    if target is None:
                        continue
                    name = export_image(target)
                    if name is not None:
                        seq.append({"type": "image", "file": name, "after": anchor})
            elif tag == f"{W}tbl":
                rows = table_rows(child)
                if not rows:
                    continue
                table_count += 1
                seq.append({
                    "type": "table",
                    "id": f"T{table_count:02d}",
                    "after": f"P{paragraph_count:03d}" if paragraph_count > 0 else None,
                    "rows": rows,
                    "rowCount": len(rows),
                    "colCount": max(len(row) for row in rows),
                })

    return {
        "fingerprint": fingerprint,
        "paragraphs": paragraph_count,
        "tables": table_count,
        "images": images,
        "seq": seq,
        "generatedAt": None,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="导出 DOCX 的文档顺序片段")
    parser.add_argument("--root", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--media", default="")
    parser.add_argument("--src", default="01_input/source.docx")
    args = parser.parse_args()

    root = Path(args.root).expanduser().resolve()
    source = (root / args.src).resolve()
    if not source.is_file():
        print(json.dumps({"ok": False, "error": f"缺少源文档：{source}"}, ensure_ascii=False))
        return 2
    media_dir = Path(args.media).resolve() if args.media else None
    try:
        payload = build(source, media_dir)
    except (LayoutError, zipfile.BadZipFile, OSError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 3

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(json.dumps(payload["seq"], ensure_ascii=False).encode("utf-8")).hexdigest()[:16]
    payload["digest"] = digest
    out.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({
        "ok": True,
        "paragraphs": payload["paragraphs"],
        "tables": payload["tables"],
        "images": len(payload["images"]),
        "segments": len(payload["seq"]),
        "digest": digest,
        "bytes": out.stat().st_size,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())