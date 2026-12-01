# -*- coding: utf-8 -*-
"""SOP 核心闭环的无 GPU 合成测试。"""
from __future__ import annotations

import base64
import copy
import hashlib
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "02_engine"))
sys.path.insert(0, str(ROOT / "tools"))

import gate
import make_changelog
import planner
import polisher
import reviewer
import stage_eval


def write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")


def para(pid: str, text: str, kind: str = "body", protected=None) -> dict:
    return {"para_id": pid, "kind": kind, "text": text, "chars": len(text),
            "protected_spans": [] if protected is None else protected,
            "text_hash": hashlib.sha1(text.encode()).hexdigest()[:16], "r6": False}


def make_doc(paras: list[dict], terms=None) -> dict:
    return {"source": "source.docx", "terms": terms or [], "paras": paras,
            "chars": sum(len(p["text"]) for p in paras),
            "paragraphs_nonempty": len(paras),
            "paragraphs_body": sum(p["kind"] == "body" for p in paras)}


def dims(**overrides) -> dict:
    out = {str(i): {"sub": 0.0, "evidence": f"dim{i}"} for i in range(1, 12)}
    for key, value in overrides.items():
        out[key.lstrip("d")]["sub"] = value
    return out


def d1_score(dim_values=None) -> dict:
    return {"score_0_100": 90, "dims": dims(**(dim_values or {})), "hits": []}


def report_row(pid: str, fused=.9, chars=100, band="疑似AI") -> dict:
    return {"para_id": pid, "fused": fused, "d1_raw": 90, "d2": .8, "band": band,
            "chars": chars, "r6": False}


def channel_entry(channel: str, score=.1) -> dict:
    if channel == "d3":
        return {"score_0_1": score, "ppl": 10.0, "top10": .5, "top100": .8,
                "top1000": .9, "tail": .1, "tokens": 10}
    return {"score_0_1": score, "margin": -1.0, "per_sentence": [], "top_sentences": []}


class FakeScorer:
    def __init__(self, channel: str):
        self.channel = channel
        self.calls = []

    def score_paragraph(self, text: str) -> dict:
        self.calls.append(text)
        return channel_entry(self.channel, .2)


class PlannerPolisherTests(unittest.TestCase):
    def test_empty_protected_two_dashes_gray_and_missing_field(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            p1 = para("P001", "随着研究的发展，本方案具有广阔的应用前景。甲——乙——丙。", protected=[])
            p2 = para("P002", "综上所述，本方案具有广阔的应用前景。", protected=[])
            del p2["protected_spans"]
            p3 = para("P003", "综上所述，本方案具有广阔的应用前景。", protected=[])
            doc = make_doc([p1, p2, p3])
            write_json(root / "01_input/paras.json", doc)
            rows = [report_row("P001"), report_row("P002"), report_row("P003", band="灰区")]
            write_json(root / "03_report/report_v0.json", {"rows": rows})
            write_json(root / "03_report/d1_scores.json", {
                "P001": d1_score({"1": .5, "9": 1 / 3}),
                "P002": d1_score({"1": .5}), "P003": d1_score({"1": .5}),
            })
            cfg = {"plan": {"risk_threshold": .2, "d1_threshold": 85, "gray_policy": "defer"}}
            plan = planner.build_plan(cfg, root=root)
            self.assertIn("P001", [i["para_id"] for i in plan["items"]])
            item = next(i for i in plan["items"] if i["para_id"] == "P001")
            self.assertIn(13, [h["action_id"] for h in item["hits"]])
            self.assertEqual(item["protected_spans"], [])
            self.assertTrue(any(x["para_id"] == "P002" and "protected" in x["reason"] for x in plan["excluded"]))
            self.assertIn("P003", [i["para_id"] for i in plan["deferred_items"]])
            self.assertNotIn("P003", [i["para_id"] for i in plan["items"]])
            self.assertEqual(set(planner.ACTIONS), set(range(1, 18)))
            self.assertEqual(planner.ACTION_AUTOMATION[16][0], "manual")
            self.assertTrue(planner.ACTION_AUTOMATION[16][1])

    def test_polisher_sparse_delta_protection_and_author_input(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            doc = make_doc([
                para("P001", "这些说法它接不住[12]，但引用[12]仍需保留。", ["[12]"]),
                para("P002", "本文提出一个较长研究判断，需要真实证据才能继续补强论证并避免无依据扩写。" * 3, []),
            ])
            write_json(root / "01_input/paras.json", doc)
            plan = {"round": 0, "base_tag": "v0", "items": [
                {"para_id": "P001", "protected_spans": ["[12]"], "hits": [{"action_id": 14}]},
                {"para_id": "P002", "protected_spans": [], "hits": [{"action_id": 16}]},
            ]}
            write_json(root / "04_plan/plan_v0.json", plan)
            draft = polisher.build(0, "v0", root)
            self.assertEqual(set(draft["delta"]), {"P001"})
            self.assertEqual(draft["paras"], draft["delta"])
            self.assertNotIn("接不住", draft["delta"]["P001"])
            self.assertEqual(draft["delta"]["P001"].count("[12]"), 2)
            self.assertEqual(draft["states"]["P001"]["state"], "VERIFIED")
            self.assertEqual(draft["states"]["P002"]["state"], "AUTHOR_INPUT_NEEDED")
            self.assertTrue(any(x["action_id"] == 16 for x in draft["unresolved"]))
            self.assertNotIn("P002", draft["delta"], "无安全动作时不得为修改率造 delta")


class ReviewerTests(unittest.TestCase):
    def test_repeated_number_citation_term_counter_bidirectional(self):
        before = "RAG在20个样本中与RAG的20次结果一致[12]，引用[12]。"
        after = "RAG在30个样本中的结果一致[9]，算法。"
        row = reviewer._check_one("P001", before, after, {"protected_spans": []}, ["RAG", "算法"])
        self.assertEqual(row["checks"]["numbers"]["lost"], {"20": 2})
        self.assertEqual(row["checks"]["numbers"]["added"], {"30": 1})
        self.assertEqual(row["checks"]["citations"]["lost"], {"[12]": 2})
        self.assertEqual(row["checks"]["citations"]["added"], {"[9]": 1})
        self.assertEqual(row["checks"]["terms"]["lost"], {"RAG": 1})
        self.assertEqual(row["checks"]["terms"]["added"], {"算法": 1})
        self.assertEqual(row["state"], "UNVERIFIED")

    def test_absolute_colloquial_original_residual_and_structure(self):
        original = make_doc([
            para("H001", "一、研究背景", "heading"),
            para("P001", "这些说法它接不住。"),
        ])
        draft = {"round": 1, "paras": {}}
        review = reviewer.evaluate(original, draft, {}, min_change=0.0)
        self.assertFalse(review["checks"]["style"])
        self.assertIn("接不住", review["per_para"]["P001"]["checks"]["style"]["colloquial"])
        self.assertIn("P001", review["residual_observed"], "未修改段的原有残留保留观察记录")
        self.assertNotIn("P001", review["residual"], "未修改段的原有结构不冒充改写后新增残留")
        self.assertFalse(review["machine_pass"], "但全文绝对口语问题仍是硬失败")
        changed = original["paras"][1]["text"].replace("接不住", "难以准确理解")
        changed_review = reviewer.evaluate(original, {"round": 1, "paras": {"P001": changed}}, {}, min_change=0.0)
        self.assertIn("P001", changed_review["residual"], "实际修改段的残留必须阻断")

        reordered = copy.deepcopy(original)
        reordered["paras"].reverse()
        reordered["paras"][1]["text"] = "二、被改标题"
        structural = reviewer.evaluate(original, draft, {}, stage=reordered, min_change=0.0)
        self.assertFalse(structural["structural"]["id_order_pass"])
        self.assertFalse(structural["structural"]["headings_untouched"])
        self.assertFalse(structural["structural"]["pass"])

    def test_new_unsupported_assertion_defaults_unverified(self):
        original = make_doc([para("P001", "本文分析系统性能并记录现有结果。")])
        changed = "本文分析系统性能并记录现有结果。实验证明该系统优于所有现有方法。"
        plan = {"P001": {"protected_spans": [], "_plan_rounds": [0]}}
        review = reviewer.evaluate(original, {"round": 1, "paras": {"P001": changed}}, plan, min_change=0.0)
        self.assertEqual(review["per_para"]["P001"]["state"], "UNVERIFIED")
        self.assertFalse(review["per_para"]["P001"]["checks"]["unsupported_claims"]["pass"])
        self.assertFalse(review["machine_pass"])


class StageAndChangelogTests(unittest.TestCase):
    def _root_with_previous(self, root: Path) -> dict:
        original = make_doc([
            para("P025", "原文甲，内容长度足够用于测试。", protected=[]),
            para("P028", "原文乙，内容长度足够用于测试。", protected=[]),
        ])
        previous = copy.deepcopy(original)
        previous["paras"][0]["text"] = "历史甲，已完成的上一轮局部改写。"
        previous["paras"][1]["text"] = "历史乙，已完成且本轮不应重算。"
        for p in previous["paras"]:
            p["chars"] = len(p["text"])
            p["text_hash"] = stage_eval.text_hash(p["text"])
        previous["input_hash"] = stage_eval.digest(original)
        previous["stage_hash"] = stage_eval.document_hash(previous)
        write_json(root / "01_input/paras.json", original)
        write_json(root / "01_input/stage_v1.json", previous)
        for channel in stage_eval.CHANNELS:
            write_json(root / f"03_report/v1_{channel}.json", {
                "scores": {pid: channel_entry(channel) for pid in ("P025", "P028")}
            })
        cfg = {"weights": {"d1": .3, "d2": .4, "d3": .3, "d2a": .5, "d2b": .5},
               "bands": {"human_max": .4, "ai_min": .6, "gray_disagree": .35}, "d1": {}}
        return {"original": original, "previous": previous, "cfg": cfg}

    def test_second_round_only_real_delta_rescored(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data = self._root_with_previous(root)
            new_text = "本轮甲，只修改 P025 的真实 delta。"
            write_json(root / "05_draft/draft_v2.json", {"round": 2, "paras": {"P025": new_text}})
            scorers = {c: FakeScorer(c) for c in stage_eval.CHANNELS}
            result = stage_eval.build("v2", data["cfg"], root, scorers=scorers)
            self.assertEqual(result["rescored_ids"], ["P025"])
            self.assertEqual(result["stage"]["rescored_ids"], ["P025"])
            self.assertEqual(result["stage"]["paras"][1]["text"], "历史乙，已完成且本轮不应重算。")
            for scorer in scorers.values():
                self.assertEqual(scorer.calls, [new_text])
            self.assertEqual(result["stage"]["paras"][0]["text_hash"], stage_eval.text_hash(new_text))
            self.assertEqual(result["stage"]["chars"], sum(len(p["text"]) for p in result["stage"]["paras"]))

            write_json(root / "04_plan/plan_v1.json", {"items": [{"para_id": "P025", "hits": []}]})
            review = {"round": 2, "input_hash": result["stage"]["input_hash"],
                      "stage_hash": stage_eval.document_hash(result["stage"]),
                      "per_para": {"P025": {"state": "VERIFIED"}}}
            write_json(root / "06_review/review_v2.json", review)
            log = make_changelog.build(2, root)
            self.assertEqual(log["changed_ids"], ["P025"])
            self.assertEqual(log["entries"][0]["original"], "历史甲，已完成的上一轮局部改写。")
            self.assertEqual(log["entries"][0]["revised"], new_text)
            self.assertNotEqual(log["entries"][0]["original"], data["original"]["paras"][0]["text"])

    def test_regressed_restores_v0_before_delta(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data = self._root_with_previous(root)
            write_json(root / "05_draft/draft_v2.json", {"round": 2, "paras": {}})
            write_json(root / "07_gate/gate_round1.json", {"regressed_paras": ["P025"]})
            scorers = {c: FakeScorer(c) for c in stage_eval.CHANNELS}
            cfg = dict(data["cfg"])
            cfg["gate"] = {**cfg.get("gate", {}), "regression_rollback": True}
            result = stage_eval.build("v2", cfg, root, scorers=scorers)
            self.assertEqual(result["restored_paras"], ["P025"])
            self.assertEqual(result["stage"]["restored_paras"], ["P025"])
            self.assertEqual(result["stage"]["paras"][0]["text"], data["original"]["paras"][0]["text"])
            self.assertEqual(result["stage"]["paras"][1]["text"], "历史乙，已完成且本轮不应重算。")
            self.assertEqual(result["rescored_ids"], ["P025"], "回滚造成的真实变化需要重算")
            for scorer in scorers.values():
                self.assertEqual(scorer.calls, [data["original"]["paras"][0]["text"]])


class GateTests(unittest.TestCase):
    def _fixture(self, root: Path, machine_pass=True, mean=.1, d2_frac=.1, change=.2):
        original = make_doc([para("P001", "原始正文，保留全部事实与结构。")])
        stage = copy.deepcopy(original)
        stage["paras"][0]["text"] = "修订正文，保留全部事实与结构。"
        stage["input_hash"] = gate.digest(original)
        stage["stage_hash"] = gate.document_hash(stage)
        write_json(root / "01_input/paras.json", original)
        write_json(root / "01_input/stage_v1.json", stage)
        base_metrics = {"composite": .1, "top_risk": .1, "max_para": .1, "max_para_id": "P001",
                        "high_frac": 0.0, "mean_disagree": mean, "d2_disagree_frac": d2_frac}
        row = report_row("P001", .1, len(stage["paras"][0]["text"]), "人类")
        write_json(root / "03_report/report_v0.json", {"metrics": base_metrics, "rows": [row]})
        write_json(root / "03_report/report_v1.json", {"metrics": base_metrics, "rows": [row],
                                                       "stage_hash": stage["stage_hash"]})
        write_json(root / "04_plan/plan_v0.json", {"target_value": .4, "items": [{"para_id": "P001", "hits": []}]})
        review = {"round": 1, "machine_pass": machine_pass, "stage_hash": stage["stage_hash"],
                  "input_hash": stage["input_hash"], "structural": {"pass": True}, "drift": 0,
                  "style_pass": True, "residual": {}, "issues": [], "n_fail": 0,
                  "change": {"doc_char_ratio": change, "full_doc_char_ratio": change / 2,
                             "plan_char_ratio": .5, "body_chars": 100}}
        write_json(root / "06_review/review_v1.json", review)
        return {"gate": {"profile": "standard", "T1_ai_ratio": .2, "T2_top_risk": .45,
                         "T3_mean_disagree": .3, "T4_high_frac": 0, "T5_d2_disagree": .35,
                         "change_ratio_min": .15, "change_ratio_max": .45}}

    def test_machine_failure_cannot_pass_or_freeze(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            cfg = self._fixture(root, machine_pass=False)
            result = gate.evaluate(cfg, 1, "v1", root=root)
            self.assertNotEqual(result["verdict"], "PASS")
            self.assertIn("review_machine_pass", result["fail_items"])
            with self.assertRaises(ValueError):
                gate.freeze(1, "v1", result, root)
            self.assertFalse((root / "08_final/final.md").exists())

    def test_reliability_failure_and_downgrade_is_not_pass(self):
        for mean, d2 in ((.31, .1), (.1, .31)):
            with self.subTest(mean=mean, d2=d2), tempfile.TemporaryDirectory() as td:
                root = Path(td)
                cfg = self._fixture(root, mean=mean, d2_frac=d2)
                result = gate.evaluate(cfg, 1, "v1", root=root)
                self.assertEqual(result["verdict"], "FAIL_RELIABILITY")
                self.assertNotEqual(result["verdict"], "PASS_DOWNGRADED")
                if d2 > .30:
                    self.assertTrue(result["downgraded"])
                    self.assertIn("不等于通过", result["downgrade_reason"])
                with self.assertRaises(ValueError):
                    gate.freeze(1, "v1", result, root)

    def test_doc_ratio_hard_gate_not_plan_denominator(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            cfg = self._fixture(root, machine_pass=False, change=.02)
            result = gate.evaluate(cfg, 1, "v1", root=root)
            self.assertEqual(result["metrics"]["change_ratio"], .02)
            self.assertIn("change_ratio", result["fail_items"])
            self.assertNotEqual(result["verdict"], "PASS")


class DeliveryTests(unittest.TestCase):
    def _nonconvergence_fixture(self, root: Path):
        import docx
        text = "原始文本，保持结构。"
        document = docx.Document()
        document.add_paragraph(text)
        (root / "01_input").mkdir(parents=True, exist_ok=True)
        document.save(str(root / "01_input/source.docx"))
        original = make_doc([para("P001", text)])
        original["source"] = str(root / "01_input/source.docx")
        write_json(root / "01_input/paras.json", original)
        write_json(root / "03_report/report_v0.json", {"metrics": {"composite": .4}, "rows": []})
        for n, score in ((1, .30), (2, .25), (3, .20)):
            stage = copy.deepcopy(original)
            stage["paras"][0]["text"] = f"第{n}轮文本，保持结构。"
            stage["input_hash"] = gate.digest(original)
            stage["stage_hash"] = gate.document_hash(stage)
            write_json(root / f"01_input/stage_v{n}.json", stage)
            write_json(root / f"03_report/report_v{n}.json", {"metrics": {"composite": score}, "rows": []})
            metrics = {"综合分": score, "top_risk": .2, "max_para": .2, "high_frac": 0,
                       "mean_disagree": .1, "d2_disagree_frac": .1, "change_ratio": .05,
                       "change_ratio_doc": .05, "change_ratio_full": .04, "change_ratio_plan": .4,
                       "drift": 0, "colloquial": 0}
            gt = {"round": n, "tag": f"v{n}", "verdict": "FAIL_TEXT", "metrics": metrics,
                  "thresholds": {}, "fail_items": ["change_ratio"], "next_scope": [],
                  "stage_hash": stage["stage_hash"], "downgraded": False, "downgrade_reason": None}
            write_json(root / f"07_gate/gate_round{n}.json", gt)
            review = {"round": n, "drift": 0, "style_pass": True, "structural": {"pass": True},
                      "machine_pass": False, "stage_hash": stage["stage_hash"]}
            write_json(root / f"06_review/review_v{n}.json", review)
            write_json(root / f"05_draft/draft_v{n}.json", {"round": n, "paras": {}})
            (root / f"05_draft/diff_v{n-1}_v{n}.md").write_text("diff", encoding="utf-8")
            write_json(root / f"05_draft/change_log_v{n}.json", {"round": n, "entries": []})
        return original

    def test_third_round_nonconvergence_and_refresh(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            self._nonconvergence_fixture(root)
            result = gate.finalize_nonconvergence(3, root)
            self.assertEqual(result["selection"]["selected_tag"], "v3")
            self.assertEqual(result["verdict"], "NONCONVERGENT")
            self.assertIn("artifacts", result)
            self.assertIn("第3轮文本", (root / "08_final/final.md").read_text(encoding="utf-8"))
            self.assertTrue((root / "08_final/未收敛报告.md").exists())
            run = gate.load(root / "08_final/SOP_RUN.json")
            self.assertEqual(run["verdict"], "NONCONVERGENT")
            self.assertEqual(run["tag"], "v3")
            with zipfile.ZipFile(root / "08_final/证据包.zip") as z:
                names = z.namelist()
                for prefix in ("source/", "final/", "drafts/", "diffs/", "change_logs/", "gates/", "reviews/", "reports/"):
                    self.assertTrue(any(n.startswith(prefix) for n in names), prefix)

            before = (root / "08_final/final.md").read_bytes()
            write_json(root / "09_acceptance/result.json", {"pass": True})
            (root / "08_final/验收报告.md").write_text("验收", encoding="utf-8")
            refreshed = gate.refresh_evidence(root)
            self.assertEqual(refreshed["verdict"], "NONCONVERGENT")
            self.assertEqual((root / "08_final/final.md").read_bytes(), before)
            self.assertTrue(any(a["path"].startswith("09_acceptance/") for a in refreshed["artifacts"]))
            with zipfile.ZipFile(root / "08_final/证据包.zip") as z:
                self.assertIn("acceptance/result.json", z.namelist())
                self.assertIn("acceptance/验收报告.md", z.namelist())

    def test_multirun_docx_preserves_hyperlink_omml_image_and_formatting(self):
        import docx
        from docx.oxml import OxmlElement, parse_xml
        from docx.oxml.ns import qn
        from docx.opc.constants import RELATIONSHIP_TYPE as RT

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            source = root / "source.docx"
            output = root / "final.docx"
            document = docx.Document()
            p = document.add_paragraph()
            p.add_run("原始")
            bold = p.add_run("文本")
            bold.bold = True
            p.add_run("接不住")
            hyperlink = OxmlElement("w:hyperlink")
            hyperlink.set(qn("r:id"), p.part.relate_to("https://example.invalid", RT.HYPERLINK, is_external=True))
            run = OxmlElement("w:r")
            text_node = OxmlElement("w:t")
            text_node.text = "链接"
            run.append(text_node)
            hyperlink.append(run)
            p._p.append(hyperlink)
            math = parse_xml('<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x+1</m:t></m:r></m:oMath>')
            p._p.append(math)
            png = root / "pixel.png"
            png.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
            p.add_run().add_picture(str(png))
            document.save(str(source))
            original_text = p.text.strip()
            original = make_doc([para("P001", original_text)])
            stage = copy.deepcopy(original)
            target = original_text.replace("接不住", "难以承接")
            stage["paras"][0]["text"] = target
            gate.write_final_docx(source, output, original, stage)

            reopened = docx.Document(str(output))
            new_p = reopened.paragraphs[0]
            self.assertEqual(new_p.text.strip(), target)
            self.assertEqual(new_p.runs[1].bold, True)
            text_nodes = list(new_p._p.iter(qn("w:t")))
            self.assertGreaterEqual(sum(bool(n.text) for n in text_nodes), 2, "不得把全文压入首 run")
            self.assertNotEqual(text_nodes[0].text, target)
            self.assertEqual(len(list(new_p._p.iter(qn("w:hyperlink")))), 1)
            self.assertEqual(len(list(new_p._p.iter(qn("w:drawing")))), 1)
            math_nodes = list(new_p._p.iter(qn("m:oMath")))
            self.assertEqual(len(math_nodes), 1)
            self.assertEqual("".join(n.text or "" for n in math_nodes[0].iter(qn("m:t"))), "x+1")
            with zipfile.ZipFile(source) as a, zipfile.ZipFile(output) as b:
                media = [n for n in a.namelist() if n.startswith("word/media/")]
                self.assertTrue(media)
                for name in media:
                    self.assertEqual(a.read(name), b.read(name))


if __name__ == "__main__":
    unittest.main(verbosity=2)
