# -*- coding: utf-8 -*-
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "02_engine"))
import fuse
import gate
import reviewer
import sop


def write(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")


def body_doc(ids=("P001",)):
    return {"source": "fixture.docx", "chars": sum(len(x) for x in ids),
            "paragraphs_nonempty": len(ids), "paragraphs_body": len(ids), "terms": [],
            "paras": [{"para_id": pid, "kind": "body", "chars": 20, "text": "本文分析系统性能。",
                       "protected": False, "skip": False, "r6": False, "protected_spans": []} for pid in ids]}


class MissingAndSemanticTests(unittest.TestCase):
    def test_missing_channel_cannot_be_zero_scored_pass(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = body_doc()
            write(root / "01_input/paras.json", doc)
            write(root / "03_report/d1_scores.json", {})
            for name in ("d2a_scores", "d2b_scores", "d3_scores"):
                write(root / "03_report" / f"{name}.json", {"scores": {}})
            old = fuse.ROOT
            try:
                fuse.ROOT = root
                report = fuse.build_report({"bands": {}, "weights": {}, "gate": {}}, None, "v0")
            finally:
                fuse.ROOT = old
            self.assertEqual(report["metrics"]["missing_para_count"], 1)
            self.assertEqual(report["metrics"]["judgeable_paras"], 0)
            write(root / "03_report/report_v0.json", report)
            write(root / "03_report/report_v1.json", report)
            review = {"round": 1, "machine_pass": True, "structural": {"pass": True}, "drift": 0,
                      "residual": {}, "style_pass": True, "checks": {"style": True},
                      "change": {"doc_char_ratio": 0.2, "full_doc_char_ratio": 0.2, "plan_char_ratio": 0.2}}
            write(root / "06_review/review_v1.json", review)
            write(root / "04_plan/plan_v0.json", {"target_value": 0.4, "items": []})
            cfg = {"gate": {"T1_ai_ratio": 0.2, "T2_top_risk": 0.45, "T3_mean_disagree": 0.3,
                            "T4_high_frac": 0.0, "T5_d2_disagree": 0.3,
                            "change_ratio_min": 0.15, "change_ratio_max": 0.45}}
            result = gate.evaluate(cfg, 1, "v1", root=root)
            self.assertEqual(result["verdict"], "FAIL_TEXT")
            self.assertIn("missing_scores", result["fail_items"])

    def test_historical_plan_cannot_bypass_current_scope(self):
        doc = body_doc(("P001", "P002"))
        plan = {
            "P001": {"protected_spans": [], "_plan_rounds": [1]},
            "P002": {"protected_spans": [], "_plan_rounds": [0]},
        }
        draft = {"round": 2, "paras": {"P002": "本文分析系统性能。该系统已在三家医院部署。"}}
        result = reviewer.evaluate(doc, draft, plan, round_no=2, min_change=0.0)
        self.assertIn("out_of_round_scope", result["per_para"]["P002"]["fail_checks"])
        self.assertFalse(result["machine_pass"])

    def test_new_deployment_fact_defaults_unverified(self):
        doc = body_doc()
        plan = {"P001": {"protected_spans": [], "_plan_rounds": [0]}}
        draft = {"round": 1, "paras": {"P001": "本文分析系统性能。该系统已在三家医院部署。"}}
        result = reviewer.evaluate(doc, draft, plan, round_no=1, min_change=0.0)
        self.assertFalse(result["per_para"]["P001"]["checks"]["unsupported_claims"]["pass"])
        self.assertEqual(result["per_para"]["P001"]["state"], "UNVERIFIED")
        self.assertFalse(result["machine_pass"])


class ResumeTests(unittest.TestCase):
    def test_resume_skips_completed_round_and_reuses_existing_draft(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for sub in ("03_report", "04_plan", "05_draft", "07_gate"):
                (root / sub).mkdir(parents=True)
            write(root / "03_report/report_v0.json", {"metrics": {}})
            write(root / "03_report/report_v2.json", {"metrics": {}})
            write(root / "04_plan/plan_v0.json", {"items": []})
            write(root / "04_plan/plan_v1.json", {"items": []})
            write(root / "05_draft/draft_v2.json", {"round": 2, "paras": {"P001": "保留人工delta"}})
            draft_time = (root / "05_draft/draft_v2.json").stat().st_mtime
            (root / "03_report/report_v2.json").touch()
            write(root / "07_gate/gate_round1.json", {"verdict": "FAIL_TEXT", "next_scope": []})
            calls = []
            args = argparse.Namespace(resume=True, fresh=False, mode="auto", force_polish=False)
            state = {"waiting_for": None, "current_round": 1, "metrics": {}}

            def fake_gate(args):
                calls.append(("gate", args.round))
                write(root / f"07_gate/gate_round{args.round}.json", {"verdict": "PASS"})

            with mock.patch.object(sop, "ROOT", root), \
                 mock.patch.object(sop, "cfg", return_value={"gate": {"max_rounds": 3}, "input": {}}), \
                 mock.patch.object(sop, "get_state", return_value=state), \
                 mock.patch.object(sop, "update_state"), \
                 mock.patch.object(sop, "cmd_init"), \
                 mock.patch.object(sop, "cmd_detect") as detect, \
                 mock.patch.object(sop, "cmd_calibrate") as calibrate, \
                 mock.patch.object(sop, "cmd_polish") as polish, \
                 mock.patch.object(sop, "cmd_stage") as stage, \
                 mock.patch.object(sop, "cmd_review", side_effect=lambda a: calls.append(("review", a.round))), \
                 mock.patch.object(sop, "cmd_changelog", side_effect=lambda a: calls.append(("changelog", a.round))), \
                 mock.patch.object(sop, "cmd_gate", side_effect=fake_gate), \
                 mock.patch.object(sop, "_finish_pass", side_effect=lambda n, tag: calls.append(("finish", n)) or 0), \
                 mock.patch.object(sop, "_finish_unconverged", return_value=0):
                code = sop.cmd_run(args)
            self.assertEqual(code, 0)
            detect.assert_not_called()
            calibrate.assert_not_called()
            polish.assert_not_called()
            stage.assert_not_called()
            self.assertIn(("finish", 2), calls)
            self.assertEqual(json.loads((root / "05_draft/draft_v2.json").read_text(encoding="utf-8"))["paras"]["P001"], "保留人工delta")
            self.assertEqual((root / "05_draft/draft_v2.json").stat().st_mtime, draft_time)


if __name__ == "__main__":
    unittest.main()
