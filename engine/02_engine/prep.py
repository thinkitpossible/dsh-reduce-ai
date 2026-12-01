# -*- coding: utf-8 -*-
"""Step 0 预处理：docx → source.md + paras.json。

实现 v2 §5.1.1：80 字以下同 section 正文真实并文评分；600/100
字符窗口；标题/引用/图表题跳过；公式、代码和表格为保护原子单位。
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

import docx

ROOT = Path(__file__).resolve().parent.parent
DOCX = ROOT / "01_input" / "source.docx"
MD = ROOT / "01_input" / "source.md"
PARAS = ROOT / "01_input" / "paras.json"
TERMS = ROOT / "00_config" / "terms.txt"

# ---------------- 受保护片段正则 ----------------
RE_CITE = re.compile(r"\[\s*\d+(?:\s*[-–—,，]\s*\d+)*\s*\]")
RE_CITE_AUTHOR = re.compile(r"（[^（）]{2,20}[,，]\s*(?:19|20)\d{2}[a-z]?）")
RE_FIG = re.compile(r"(?:图|表|式)\s*\d+(?:\s*[-–.]\s*\d+)*")
RE_PVAL = re.compile(r"[pP]\s*(?:<|>|≤|≥|=|＜|＞)\s*0?\.\d+")
RE_PCT = re.compile(r"\d+(?:\.\d+)?\s*(?:%|％)")
RE_NUM_UNIT = re.compile(
    r"\d+(?:\.\d+)?\s*(?:GB|MB|KB|ms|min|h|K|k|次|名|人|段|条|项|篇|个|倍|轮|天|周|月|年|版|层|维|分|秒|毫秒)"
)
RE_RANGE = re.compile(r"\d+(?:\.\d+)?\s*[—–\-~～]\s*\d+(?:\.\d+)?\s*(?:%|％|天|周|月|年|次|名|人|段|条|项|篇|个|倍|轮|分钟|小时)?")
RE_QUOTE = re.compile(r"“[^”]{2,60}”")
RE_FORMULA = re.compile(r"[=＝]\s*[A-Za-zα-ωΑ-Ω][A-Za-z0-9_^{}()（）+\-*/·\s]{2,}")
RE_TEX = re.compile(r"\$\$?[^$]+\$\$?|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]")
RE_CODE_SPAN = re.compile(r"`[^`\n]+`")
RE_FORMULA_LINE = re.compile(
    r"^(?:\(?\d+\)?\s*)?[A-Za-z\\α-ωΑ-Ω][^。！？!?；;\n]{0,240}[=＝][^。！？!?；;\n]{1,240}$"
)

HEADING_PATTERNS = [
    re.compile(r"^[一二三四五六七八九十]+、"),
    re.compile(r"^（[一二三四五六七八九十]+）"),
    re.compile(r"^第[一二三四五六七八九十]+[章节部分]"),
]
REF_PATTERN = re.compile(r"^\[\d+\]\s*[A-Z\u4e00-\u9fff]")
FORM_PATTERN = re.compile(r"(填表日期|教\s*务\s*处|签名|年\s*\d+\s*月|制$)")
DOC_TITLE_PATTERN = re.compile(r"(?:本科)?(?:毕业设计|毕业论文|学位论文)?(?:开题报告|中期报告|结题报告)$")

# R6：不判不改的固定描述类别。
R6_PATTERNS = [
    (re.compile(r"^指标定义"), "指标定义（固定描述）"),
    (re.compile(r"^说明："), "说明性文字"),
    (re.compile(r"^本节数据"), "数据说明（固定描述）"),
    (re.compile(r"^进度安排"), "进度安排（固定描述）"),
    (re.compile(r"^以上文献"), "文献说明"),
]
R6_SECTIONS = ["国内外研究现状", "具体研究方法", "实验方案与数据说明"]


def load_terms(path: Path | None = None) -> list[str]:
    path = path or TERMS
    if not path.exists():
        return []
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        t = line.strip()
        if t and not t.startswith("#"):
            out.append(t)
    return sorted(set(out), key=len, reverse=True)


def extract_protected(text: str, terms: list[str]) -> list[str]:
    spans: list[str] = []

    def add(m):
        s = m.group(0).strip()
        if s and s not in spans:
            spans.append(s)

    for rx in (RE_CITE, RE_CITE_AUTHOR, RE_FIG, RE_PVAL, RE_PCT, RE_RANGE,
               RE_NUM_UNIT, RE_QUOTE, RE_FORMULA, RE_TEX, RE_CODE_SPAN):
        for m in rx.finditer(text):
            add(m)
    for t in terms:
        if t and t in text and t not in spans:
            spans.append(t)
    return spans


def split_sentences(text: str) -> list[str]:
    parts = re.split(r"(?<=[。！？!?；;])", text)
    return [p for p in parts if p.strip()]


def make_windows(text: str, win: int = 600, overlap: int = 100) -> list[tuple[int, int]]:
    """按句优先切窗；超长单句按字符兜底，保证覆盖、重叠且窗口不超长。"""
    if not text:
        return []
    if win <= 0 or overlap < 0 or overlap >= win:
        raise ValueError("require win > 0 and 0 <= overlap < win")
    n = len(text)
    if n <= win:
        return [(0, n)]

    sent_spans = []
    cursor = 0
    for sentence in split_sentences(text):
        sent_spans.append((cursor, cursor + len(sentence)))
        cursor += len(sentence)

    spans: list[tuple[int, int]] = []
    start = 0
    while start < n:
        hard_end = min(start + win, n)
        end = hard_end
        if hard_end < n:
            # 最后一个完整句边界作为窗尾；没有完整句时硬切。
            ends = [b for a, b in sent_spans if start < a and b <= hard_end]
            if not ends:
                ends = [b for a, b in sent_spans if a == start and b <= hard_end]
            if ends:
                end = max(ends)
        if end <= start:
            end = hard_end
        spans.append((start, end))
        if end >= n:
            break

        if overlap == 0:
            start = end
            continue
        target = max(start + 1, end - overlap)
        # 选择目标点之前最后一个句首，使相邻窗至少保留目标重叠区。
        starts = [a for a, b in sent_spans if start < a <= target and a < end]
        next_start = max(starts) if starts else target
        if next_start <= start:
            next_start = start + 1
        start = next_start
    return spans


def _has_docx_math(paragraph) -> bool:
    return any(el.tag.endswith("}oMath") or el.tag.endswith("}oMathPara") for el in paragraph._p.iter())


def classify(text: str, style: str, has_math: bool = False) -> str:
    """按文档样式和明确结构判类，不再把一般短正文一律当标题。"""
    t = text.strip()
    if not t:
        return "empty"
    style_l = (style or "").lower()
    if has_math:
        return "formula"
    if "code" in style_l or "preformatted" in style_l or "代码" in style_l or t.startswith("```"):
        return "code"
    if RE_FORMULA_LINE.match(t):
        return "formula"
    if REF_PATTERN.match(t):
        return "ref"
    if re.match(r"^[图表]\s*\d+", t):
        return "caption"
    if style_l.startswith("heading") or "标题" in style_l:
        return "heading"
    if any(p.match(t) for p in HEADING_PATTERNS) and len(t) <= 80:
        return "heading"
    if len(t) <= 30 and DOC_TITLE_PATTERN.fullmatch(t):
        return "heading"
    if len(t) < 25 and FORM_PATTERN.search(t):
        return "form"
    # 仅将明确的短标签行当标题；普通短句仍保留为 body。
    if len(t) <= 30 and t.endswith("：") and "，" not in t:
        return "heading"
    return "body"


def assign_scoring_groups(paras: list[dict]) -> None:
    """把 <80 字正文与同 section 邻段组成一个真实评分单元。

    每组的第一个原段作为代表，只有代表持有 scoring_members；引擎据此
    拼接原文评分一次，再回写组内全部 para_id。标题/保护段会切断邻接。
    """
    for p in paras:
        p["merge_into"] = None
        p["scoring_group"] = None
        p["scoring_members"] = []

    groups: list[list[dict]] = []
    current: list[dict] = []
    current_section = None
    current_r6 = None
    has_regular = False

    def flush():
        nonlocal current, has_regular
        if current:
            groups.append(current)
        current = []
        has_regular = False

    for p in paras:
        eligible = p.get("kind") == "body" and not p.get("skip") and not p.get("protected")
        if not eligible:
            flush()
            current_section = None
            current_r6 = None
            continue
        section = p.get("section", "")
        r6 = bool(p.get("r6"))
        regular = int(p.get("chars", len(p.get("text", "")))) >= 80
        if not current or section != current_section or r6 != current_r6 or (regular and has_regular):
            flush()
            current_section = section
            current_r6 = r6
        current.append(p)
        has_regular = has_regular or regular
    flush()

    for group in groups:
        representative = group[0]["para_id"]
        members = [p["para_id"] for p in group]
        for i, p in enumerate(group):
            p["scoring_group"] = representative
            p["scoring_members"] = members if i == 0 else []
            p["merge_into"] = representative if i else None


def parse_document(docx_path: Path = DOCX, terms_path: Path | None = None) -> dict:
    """只解析并返回内存对象，不写正式产物，便于无 GPU 回归测试。"""
    docx_path = Path(docx_path)
    d = docx.Document(str(docx_path))
    terms = load_terms(terms_path)

    paras = []
    cursor = 0
    seq = 0
    body_count = 0
    total_chars = 0
    section = ""
    in_r6_section = False

    for paragraph in d.paragraphs:
        text = paragraph.text.strip()
        text = re.sub(r"[ \t\u00a0]+", " ", text)
        if not text:
            continue
        seq += 1
        kind = classify(text, paragraph.style.name, _has_docx_math(paragraph))
        if kind == "heading":
            section = text
            in_r6_section = any(k in text for k in R6_SECTIONS)
        protected = kind in ("formula", "code")
        prot = extract_protected(text, terms)
        if protected and text not in prot:
            prot.insert(0, text)
        chars = len(text)
        total_chars += chars
        skip = kind in ("heading", "ref", "caption", "form", "formula", "code")
        r6_reason = None
        if kind == "body":
            for rx, reason in R6_PATTERNS:
                if rx.search(text):
                    r6_reason = reason
                    break
            if not r6_reason and in_r6_section:
                r6_reason = f"R6 固定描述段（{section}）"
            body_count += 1
        paras.append({
            "para_id": f"P{seq:03d}",
            "kind": kind,
            "chars": chars,
            "char_span": [cursor, cursor + chars],
            "text_hash": hashlib.sha1(text.encode("utf-8")).hexdigest()[:16],
            "text": text,
            "skip": bool(skip),
            "protected": protected,
            "protected_spans": prot,
            "windows": [list(x) for x in make_windows(text)] if kind == "body" else [],
            "merge_into": None,
            "r6": bool(r6_reason),
            "r6_reason": r6_reason,
            "section": section,
        })
        cursor += chars

    assign_scoring_groups(paras)

    # python-docx 的 document.paragraphs 不含表格单元格；表格单列且整表保护，
    # 因而维持既有 98 个非空正文段/8658 字的样本口径。
    tables = []
    for ti, table in enumerate(d.tables):
        rows = [[cell.text.strip() for cell in row.cells] for row in table.rows]
        flat = "\n".join(cell for row in rows for cell in row if cell)
        tables.append({
            "table_id": f"T{ti + 1:02d}",
            "kind": "table",
            "protected": True,
            "skip": True,
            "chars": len(flat),
            "text_hash": hashlib.sha1(flat.encode("utf-8")).hexdigest()[:16],
            "protected_spans": [cell for row in rows for cell in row if cell],
            "rows": rows,
        })

    return {
        "source": str(docx_path),
        "paragraphs_total": len(d.paragraphs),
        "paragraphs_nonempty": len(paras),
        "paragraphs_body": body_count,
        "chars": total_chars,
        "short_para_threshold": 80,
        "window": {"chars": 600, "overlap": 100, "aggregation": "median_max"},
        "tables": tables,
        "terms": terms,
        "paras": paras,
    }


def main() -> None:
    out = parse_document(DOCX, TERMS)
    paras = out["paras"]
    PARAS.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")

    lines = [f"# {DOCX.stem}", ""]
    for p in paras:
        tag = p["kind"]
        if p["kind"] == "heading":
            lines.append(f"\n## {p['text']}")
        else:
            lines.append(f"\n<!-- {p['para_id']} {tag} {p['chars']}字 -->")
            lines.append(p["text"])
    MD.write_text("\n".join(lines) + "\n", encoding="utf-8")

    print(f"paras_nonempty={len(paras)} body={out['paragraphs_body']} chars={out['chars']}")
    print(f"-> {PARAS}")
    print(f"-> {MD}")


if __name__ == "__main__":
    main()
