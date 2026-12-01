# -*- coding: utf-8 -*-
"""把 .md / .markdown / .txt 文章转成 SOP 可解析的 source.docx。

SOP 的 Step 0（02_engine/prep.py）只认 Word 文档；`08_final/final.docx`
也是以 `01_input/source.docx` 为骨架做文本节点替换的。所以网页端上传
纯文本时，必须先在这里落成一个版式正常的 .docx，后续环节才不需要任何
改动。

用法：
    python tools/make_input_docx.py --src 文章.md --out 01_input/source.docx
    python tools/make_input_docx.py --src 文章.txt --out out.docx --title "论文标题"

输出：stdout 打印一行 JSON（paragraphs / chars / title），供 webapp 记录。
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys

import docx
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Pt

CJK_BODY = "宋体"
CJK_HEAD = "黑体"
LATIN_BODY = "Times New Roman"

RE_ATX = re.compile(r"^(#{1,6})\s+(.*)$")
RE_SETEXT = re.compile(r"^(=+|-{3,})\s*$")
RE_FENCE = re.compile(r"^\s*(```|~~~)")
RE_TABLE_SEP = re.compile(r"^\s*\|?[\s:\-|]{3,}\|?\s*$")
RE_TABLE_ROW = re.compile(r"^\s*\|.*\|\s*$")
RE_HR = re.compile(r"^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$")
RE_LIST = re.compile(r"^\s*(?:[-*+•]|\d+[.)、])\s+")
RE_QUOTE_MARK = re.compile(r"^\s*>\s?")
RE_HTML_COMMENT = re.compile(r"<!--.*?-->", re.S)
RE_HTML_TAG = re.compile(r"</?(?:br|p|div|span|a|strong|em|img|hr|table|tr|td|th)[^>]*>", re.I)
RE_INLINE = (
    (re.compile(r"\*\*([^*]+)\*\*"), r"\1"),
    (re.compile(r"(?<!\*)\*([^*]+)\*(?!\*)"), r"\1"),
    (re.compile(r"__([^_]+)__"), r"\1"),
    (re.compile(r"(?<!_)_([^_]+)_(?!_)"), r"\1"),
    (re.compile(r"`([^`]+)`"), r"\1"),
    (re.compile(r"\[([^\]]+)\]\(([^)]+)\)"), r"\1"),
)


def read_text(path: Path) -> str:
    raw = path.read_bytes()
    for encoding in ("utf-8-sig", "utf-8", "gb18030", "utf-16"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def strip_inline(text: str) -> str:
    out = text
    for pattern, replacement in RE_INLINE:
        out = pattern.sub(replacement, out)
    return out.strip()


def to_blocks(text: str) -> list[tuple[str, str]]:
    """把 markdown/纯文本切成 (kind, text)；kind ∈ {h1,h2,h3,h4,p,code}。"""
    text = RE_HTML_COMMENT.sub("", text)
    text = RE_HTML_TAG.sub("\n", text)
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    blocks: list[tuple[str, str]] = []
    buffer: list[str] = []
    in_fence = False

    def flush() -> None:
        if not buffer:
            return
        joined = " ".join(part.strip() for part in buffer if part.strip())
        joined = re.sub(r"\s{2,}", " ", joined).strip()
        if joined:
            blocks.append(("p", strip_inline(joined)))
        buffer.clear()

    for raw in lines:
        line = raw.rstrip()
        if RE_FENCE.match(line):
            flush()
            in_fence = not in_fence
            continue
        if in_fence:
            blocks.append(("code", raw))
            continue
        if not line.strip():
            flush()
            continue
        if RE_HR.match(line):
            flush()
            continue
        atx = RE_ATX.match(line)
        if atx:
            flush()
            level = len(atx.group(1))
            title = strip_inline(atx.group(2))
            if title:
                blocks.append((f"h{min(level, 4)}", title))
            continue
        if RE_SETEXT.match(line) and blocks and blocks[-1][0] == "p" and len(line.strip()) <= 3 and "-" not in line.strip():
            kind, body = blocks.pop()
            blocks.append(("h2", body))
            continue
        if RE_TABLE_SEP.match(line):
            flush()
            continue
        if RE_TABLE_ROW.match(line):
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            cells = [strip_inline(c) for c in cells if c.strip()]
            if cells:
                buffer.append("　".join(cells))
            continue
        quote = RE_QUOTE_MARK.match(line)
        if quote:
            buffer.append(line[quote.end():])
            continue
        buffer.append(line)
    flush()
    return blocks


def set_cjk(run, cjk: str, latin: str = LATIN_BODY, size: float = 12.0,
            bold: bool = False) -> None:
    run.font.name = latin
    run.font.size = Pt(size)
    run.bold = bold
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = rpr.makeelement(qn("w:rFonts"), {})
        rpr.append(rfonts)
    rfonts.set(qn("w:eastAsia"), cjk)
    rfonts.set(qn("w:ascii"), latin)
    rfonts.set(qn("w:hAnsi"), latin)


def build_docx(blocks: list[tuple[str, str]], out: Path, title: str = "") -> dict:
    document = docx.Document()
    section = document.sections[0]
    section.page_width, section.page_height = docx.shared.Cm(21.0), docx.shared.Cm(29.7)
    section.top_margin = section.bottom_margin = docx.shared.Cm(2.54)
    section.left_margin = section.right_margin = docx.shared.Cm(3.17)

    normal = document.styles["Normal"]
    normal.font.name = LATIN_BODY
    normal.font.size = Pt(12)
    normal.element.rPr.rFonts.set(qn("w:eastAsia"), CJK_BODY)

    write_title = bool(title.strip())
    if write_title:
        heading = document.add_paragraph()
        heading.alignment = WD_ALIGN_PARAGRAPH.CENTER
        set_cjk(heading.add_run(title.strip()), CJK_HEAD, size=16.0, bold=True)

    sizes = {"h1": 16.0, "h2": 14.0, "h3": 13.0, "h4": 12.0}
    for kind, body in blocks:
        if not body.strip():
            continue
        paragraph = document.add_paragraph()
        if kind.startswith("h"):
            paragraph.paragraph_format.space_before = Pt(10)
            paragraph.paragraph_format.space_after = Pt(6)
            set_cjk(paragraph.add_run(body), CJK_HEAD, size=sizes.get(kind, 12.0), bold=True)
        elif kind == "code":
            paragraph.paragraph_format.space_before = Pt(2)
            paragraph.paragraph_format.space_after = Pt(2)
            run = paragraph.add_run(body if body.strip() else " ")
            run.font.name = "Consolas"
            run.font.size = Pt(9)
            rpr = run._element.get_or_add_rPr()
            rfonts = rpr.find(qn("w:rFonts"))
            if rfonts is None:
                rfonts = rpr.makeelement(qn("w:rFonts"), {})
                rpr.append(rfonts)
            rfonts.set(qn("w:ascii"), "Consolas")
            rfonts.set(qn("w:hAnsi"), "Consolas")
            rfonts.set(qn("w:eastAsia"), CJK_BODY)
        else:
            paragraph.paragraph_format.first_line_indent = Pt(24)
            paragraph.paragraph_format.space_after = Pt(6)
            paragraph.paragraph_format.line_spacing = 1.5
            set_cjk(paragraph.add_run(body), CJK_BODY, size=12.0)

    out.parent.mkdir(parents=True, exist_ok=True)
    document.save(str(out))

    paragraphs = sum(1 for _, body in blocks if body.strip()) + (1 if write_title else 0)
    chars = sum(len(re.sub(r"\s+", "", body)) for _, body in blocks if body.strip())
    return {"paragraphs": paragraphs, "chars": chars, "title": title.strip() or None}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="md/txt → SOP source.docx")
    parser.add_argument("--src", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--title", default="")
    args = parser.parse_args(argv)

    source = Path(args.src).expanduser().resolve()
    if not source.is_file():
        print(json.dumps({"error": f"源文件不存在：{source}"}, ensure_ascii=False))
        return 2
    blocks = to_blocks(read_text(source))
    if not blocks:
        print(json.dumps({"error": "文件没有可用段落"}, ensure_ascii=False))
        return 3
    info = build_docx(blocks, Path(args.out).expanduser().resolve(), args.title)
    info["source"] = str(source)
    print(json.dumps(info, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())