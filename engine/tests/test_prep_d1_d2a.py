# -*- coding: utf-8 -*-
"""prep / D1 / D2a 的无 GPU 契约测试；不写正式 01_input 或 03_report。"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ["CUDA_VISIBLE_DEVICES"] = ""
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "02_engine"))

import d1_rules  # noqa: E402
import d2a_roberta  # noqa: E402
import models_util  # noqa: E402
import prep  # noqa: E402

_D2A_SCORE_UNIT = d2a_roberta.D2aScorer.score_unit


def para(pid: str, text: str, section: str = "A", kind: str = "body") -> dict:
    return {
        "para_id": pid,
        "kind": kind,
        "chars": len(text),
        "text": text,
        "section": section,
        "skip": kind != "body",
        "protected": False,
        "protected_spans": [],
        "windows": [list(x) for x in prep.make_windows(text)] if kind == "body" else [],
        "r6": False,
    }


def doc_with(*paras: dict) -> dict:
    items = list(paras)
    prep.assign_scoring_groups(items)
    return {"paras": items}


class FakeD1:
    seen: list[str] = []

    def __init__(self, cfg):
        pass

    def score(self, text: str, ctx: dict):
        self.seen.append(text)
        dims = {
            str(i): {"sub": 0.0, "weight": d1_rules.WEIGHTS[i], "evidence": f"dim{i}"}
            for i in range(1, 12)
        }
        return {"score_0_100": float(len(text)), "dims": dims, "hits": []}


class FakeD2a:
    def __init__(self, cfg):
        self.load_seconds = 0.0
        self.model_info = {"revision": "test-revision", "config_sha256": "test-config-hash"}
        self.seen = []

    def score_paragraph(self, text: str) -> dict:
        self.seen.append(text)
        score = float(len(text))
        sentence = {"text": text, "p": score}
        return {
            "score_0_1": score,
            "margin": score / 10,
            "n_sentences": 1,
            "per_sentence": [sentence],
            "top_sentences": [sentence],
        }

    def score_unit(self, unit: dict) -> dict:
        return _D2A_SCORE_UNIT(self, unit)


class PrepTests(unittest.TestCase):
    def test_roots_are_file_relative(self):
        expected = Path(prep.__file__).resolve().parent.parent
        self.assertEqual(prep.ROOT, expected)
        self.assertEqual(d1_rules.ROOT, expected)
        self.assertEqual(d2a_roberta.ROOT, expected)
        self.assertEqual(models_util.ROOT, expected)

    def test_current_sample_is_parseable_without_writing(self):
        doc = prep.parse_document(ROOT / "01_input" / "source.docx", ROOT / "00_config" / "terms.txt")
        stored = __import__("json").loads((ROOT / "01_input/paras.json").read_text(encoding="utf-8"))
        self.assertEqual(doc["paragraphs_nonempty"], len(stored["paras"]))
        self.assertEqual(doc["paragraphs_body"],
                         len([p for p in stored["paras"] if p.get("kind") == "body"]))
        self.assertEqual(doc["chars"], sum(len(item.get("text") or "") for item in stored["paras"]))
        self.assertEqual(len(doc["paras"]), len(stored["paras"]))
        self.assertTrue(doc["tables"])
        self.assertTrue(all(t["protected"] and t["skip"] for t in doc["tables"]))

    def test_short_body_is_not_heading_but_structural_heading_is(self):
        self.assertEqual(prep.classify("继续验证", "Normal"), "body")
        self.assertEqual(prep.classify("本科毕业设计开题报告", "Normal"), "heading")
        self.assertEqual(prep.classify("一、研究背景", "Normal"), "heading")
        self.assertEqual(prep.classify("自定义章节", "Heading 2"), "heading")

    def test_window_boundaries_and_single_long_sentence(self):
        for size in (39, 40, 79, 80, 600):
            spans = prep.make_windows("字" * size)
            self.assertEqual(spans, [(0, size)])
        spans = prep.make_windows("字" * 601)
        self.assertEqual(spans, [(0, 600), (500, 601)])
        self.assertEqual(spans[0][1] - spans[1][0], 100)
        self.assertTrue(all(0 < b - a <= 600 for a, b in spans))
        self.assertEqual(prep.make_windows("字" * 11, win=6, overlap=0), [(0, 6), (6, 11)])

    def test_short_merge_is_same_section_and_80_is_not_short(self):
        doc = doc_with(
            para("P001", "甲" * 100, "A"),
            para("P002", "乙" * 79, "A"),
            para("P003", "丙" * 80, "A"),
            para("P004", "丁" * 79, "B"),
        )
        rows = {p["para_id"]: p for p in doc["paras"]}
        self.assertEqual(rows["P001"]["scoring_members"], ["P001", "P002"])
        self.assertEqual(rows["P002"]["merge_into"], "P001")
        self.assertEqual(rows["P003"]["scoring_members"], ["P003"])
        self.assertEqual(rows["P004"]["scoring_members"], ["P004"])
        self.assertNotEqual(rows["P004"]["scoring_group"], rows["P003"]["scoring_group"])

    def test_formula_code_and_inline_spans_are_protected(self):
        self.assertEqual(prep.classify("x = y + 1", "Normal"), "formula")
        self.assertEqual(prep.classify("```python\nprint(1)\n```", "Normal"), "code")
        spans = prep.extract_protected("其中 $x+y$ 与 `model.fit()` 保留，[12] 不变。", [])
        self.assertIn("$x+y$", spans)
        self.assertIn("`model.fit()`", spans)
        self.assertIn("[12]", spans)
        self.assertEqual(prep.extract_protected(r"\(x+y\)", []), [r"\(x+y\)"])
        self.assertEqual(prep.extract_protected(r"\[x+y\]", []), [r"\[x+y\]"])


class EngineUnitTests(unittest.TestCase):
    def setUp(self):
        self.doc = doc_with(
            para("P001", "甲" * 100),
            para("P002", "乙" * 79),
            para("P003", "丙" * 601, "B"),
        )

    def test_scoring_units_true_merge_and_writeback(self):
        units = models_util.scoring_units(self.doc)
        self.assertEqual(len(units), 2)
        self.assertEqual(units[0]["para_ids"], ["P001", "P002"])
        self.assertEqual(units[0]["text"], "甲" * 100 + "\n" + "乙" * 79)
        self.assertEqual([len(u["text"][a:b]) for u in units[1:] for a, b in u["windows"]], [600, 101])
        scores = models_util.materialize_scores(units, [{"score": 0.25}, {"score": 0.75}])
        self.assertEqual(set(scores), {"P001", "P002", "P003"})
        self.assertEqual(scores["P001"]["score"], scores["P002"]["score"])
        self.assertIsNot(scores["P001"], scores["P002"])

    def test_d1_run_consumes_units_and_uses_median_max(self):
        FakeD1.seen = []
        with patch.object(d1_rules, "D1Scorer", FakeD1):
            meta = d1_rules.run(self.doc, {"d1": {"terms_file": "00_config/terms.txt"}})
        scores = meta["scores"]
        self.assertEqual(scores["P001"]["score_0_100"], 180.0)
        self.assertEqual(scores["P002"]["score_0_100"], 180.0)
        self.assertEqual(scores["P003"]["score_0_100"], 475.25)
        self.assertEqual(scores["P003"]["window_aggregation"], "(median+max)/2")
        self.assertIn("甲" * 100 + "\n" + "乙" * 79, FakeD1.seen)
        self.assertNotIn("乙" * 79, FakeD1.seen)
        self.assertEqual(meta["paragraphs"], 3)
        self.assertEqual(meta["scoring_units"], 2)
        self.assertEqual(meta["provenance"]["code_sha256"], hashlib.sha256(Path(d1_rules.__file__).read_bytes()).hexdigest())

    def test_d1_fourth_dimension_uses_shared_document_lengths(self):
        scorer = d1_rules.D1Scorer({"d1": {"terms_file": "00_config/terms.txt"}})
        result = scorer.score("短文本", {"body_lengths": [100, 200, 300, 400, 500], "text_chars": 200})
        self.assertEqual(result["dims"]["4"]["evidence"].split(" / ")[0], "段长 200")
        self.assertIn("中位 300", result["dims"]["4"]["evidence"])

    def test_d2a_run_consumes_units_and_emits_provenance(self):
        fake = FakeD2a({})
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "d2a.json"
            with patch.object(d2a_roberta, "D2aScorer", lambda cfg: fake), \
                 patch.object(d2a_roberta, "runtime_info", lambda: {"device": "cpu", "cuda_available": False}), \
                 patch.object(d2a_roberta, "clear_cuda", lambda: None):
                meta = d2a_roberta.run(self.doc, {}, out)
            disk = json.loads(out.read_text(encoding="utf-8"))
        scores = meta["scores"]
        self.assertEqual(scores["P001"]["score_0_1"], 180.0)
        self.assertEqual(scores["P002"]["score_0_1"], 180.0)
        self.assertEqual(scores["P003"]["score_0_1"], 475.25)
        self.assertEqual(scores["P003"]["window_scores"], [600.0, 101.0])
        self.assertIn("甲" * 100 + "\n" + "乙" * 79, fake.seen)
        self.assertNotIn("乙" * 79, fake.seen)
        self.assertEqual(meta["paragraphs"], 3)
        self.assertEqual(meta["scoring_units"], 2)
        self.assertEqual(meta["provenance"], fake.model_info)
        self.assertEqual(meta["runtime"]["device"], "cpu")
        self.assertEqual(set(disk["scores"]), {"P001", "P002", "P003"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
