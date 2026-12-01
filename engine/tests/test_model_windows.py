# -*- coding: utf-8 -*-
"""D2b/D3 窗口、去重、聚合与文件入口的纯 CPU 单元测试。"""
from __future__ import annotations

import math
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

import torch

ENGINE = Path(__file__).resolve().parents[1] / "02_engine"
sys.path.insert(0, str(ENGINE))

import d2b_bert  # noqa: E402
import d3_likelihood  # noqa: E402


class FakeD2bTokenizer:
    cls_token_id = 101
    sep_token_id = 102
    pad_token_id = 0

    def __call__(self, text, add_special_tokens=False):
        ids = list(range(len(text)))
        if add_special_tokens:
            ids = self.build_inputs_with_special_tokens(ids)
        return {"input_ids": ids}

    def num_special_tokens_to_add(self, pair=False):
        return 2

    def build_inputs_with_special_tokens(self, ids):
        return [self.cls_token_id, *ids, self.sep_token_id]


class FakeD3Tokenizer:
    def __call__(self, text, add_special_tokens=True):
        return {"input_ids": list(range(len(text)))}


class FakeCausalLM:
    """均匀词表 logits 使 PPL 和 GLTR 有可手算的确定结果。"""

    def __init__(self, vocab_size=16):
        self.vocab_size = vocab_size
        self.calls = []

    def __call__(self, input_ids):
        self.calls.append(input_ids.detach().cpu().tolist())
        shape = (input_ids.shape[0], input_ids.shape[1], self.vocab_size)
        return type("Output", (), {"logits": torch.zeros(shape, dtype=torch.float32)})()

    def to(self, _device):
        return self

    def eval(self):
        return self


def make_d2b(max_len=8, overlap=4):
    scorer = d2b_bert.D2bScorer.__new__(d2b_bert.D2bScorer)
    scorer.max_len = max_len
    scorer.overlap = overlap
    scorer.stride = max_len - overlap
    scorer.special_tokens = 2
    scorer.temp = 0.8165
    scorer.bs = 64
    scorer.tok = FakeD2bTokenizer()
    return scorer


def make_d3(max_len=6, overlap=2, curvature=False):
    scorer = d3_likelihood.D3Scorer.__new__(d3_likelihood.D3Scorer)
    scorer.max_len = max_len
    scorer.overlap = overlap
    scorer.stride = max_len - overlap
    scorer.curvature = curvature
    scorer.curvature_samples = 3
    scorer.curvature_seed = 20261128
    scorer.tok = FakeD3Tokenizer()
    scorer.model = FakeCausalLM()
    return scorer


def paras_fixture():
    return {
        "paras": [
            {
                "para_id": "P001",
                "kind": "body",
                "text": "第一段" * 20,
                "skip": False,
                "protected": False,
                "scoring_members": ["P001", "P002"],
                "windows": [],
            },
            {
                "para_id": "P002",
                "kind": "body",
                "text": "短段",
                "skip": False,
                "protected": False,
                "scoring_members": [],
                "merge_into": "P001",
                "windows": [],
            },
            {
                "para_id": "P003",
                "kind": "heading",
                "text": "标题",
                "skip": True,
                "protected": False,
                "scoring_members": [],
                "windows": [],
            },
        ]
    }


class D2bWindowTest(unittest.TestCase):
    def test_special_tokens_stride_and_unique_weights(self):
        scorer = make_d2b(max_len=8, overlap=4)
        self.assertEqual(scorer.stride, 4)
        specs = scorer._token_windows(list(range(14)))
        self.assertEqual(len(specs), 3)
        self.assertTrue(all(len(w["input_ids"]) <= 8 for w in specs))
        for spec in specs:
            self.assertEqual(spec["input_ids"][0], 101)
            self.assertEqual(spec["input_ids"][-1], 102)
        self.assertEqual(specs[1]["input_ids"][1], 4)  # 每窗重新补 CLS，而非沿用旧序列。
        self.assertEqual([w["weight"] for w in specs], [6, 4, 4])
        self.assertEqual(sum(w["weight"] for w in specs), 14)
        self.assertEqual(
            [(w["scored_start"], w["scored_end"]) for w in specs],
            [(0, 6), (6, 10), (10, 14)],
        )

    def test_overlap_is_not_weighted_twice(self):
        scorer = make_d2b(max_len=8, overlap=4)
        with mock.patch.object(
            scorer,
            "_p_ai",
            return_value=([0.2, 0.8, 0.4], [8, 8, 8], [2.0, 8.0, 4.0]),
        ):
            result = scorer._score_segment("x" * 14)
        expected = (0.2 * 6 + 0.8 * 4 + 0.4 * 4) / 14
        self.assertAlmostEqual(result["score_0_1"], round(expected, 4))
        self.assertEqual(result["windows"], 3)
        self.assertEqual(sum(w["weight"] for w in result["token_windows"]), 14)
        with mock.patch.object(scorer, "_p_ai", return_value=([0.3], [5], [1.0])):
            public = scorer.score_text("短文本")
        self.assertIsInstance(public, tuple)
        self.assertEqual(len(public), 3)

    def test_character_windows_use_median_max_and_keep_details(self):
        scorer = make_d2b()
        segments = [
            {
                "score_0_1": 0.2,
                "margin": 1.0,
                "windows": 2,
                "temperature": scorer.temp,
                "token_windows": [{"weight": 3}],
                "n_sentences": 1,
                "per_sentence": [{"text": "共同句", "p": 0.2}],
                "top_sentences": [{"text": "共同句", "p": 0.2}],
            },
            {
                "score_0_1": 0.8,
                "margin": 3.0,
                "windows": 3,
                "temperature": scorer.temp,
                "token_windows": [{"weight": 4}],
                "n_sentences": 1,
                "per_sentence": [{"text": "共同句", "p": 0.8}],
                "top_sentences": [{"text": "共同句", "p": 0.8}],
            },
        ]
        with mock.patch.object(scorer, "_score_segment", side_effect=segments):
            result = scorer.score_unit({"text": "abcdef", "windows": [(0, 3), (2, 6)]})
        self.assertEqual(result["score_0_1"], 0.65)
        self.assertEqual(result["margin"], 2.5)
        self.assertEqual(result["windows"], 5)
        self.assertEqual(result["window_scores"], [0.2, 0.8])
        self.assertEqual(result["window_aggregation"], "(median+max)/2")
        self.assertEqual([w["char_span"] for w in result["per_window"]], [[0, 3], [2, 6]])
        self.assertEqual(result["per_sentence"], [{"text": "共同句", "p": 0.8}])

    def test_run_materializes_every_merged_para_id_and_provenance(self):
        class FakeScorer:
            id2label = {0: "human-written", 1: "AI-generated"}
            temp = 0.8165
            model_info = {"source": "fixture-d2b"}
            load_seconds = 0.01

            def score_unit(self, unit):
                return {
                    "score_0_1": 0.25,
                    "margin": 0.0,
                    "windows": len(unit["windows"]),
                    "temperature": self.temp,
                    "n_sentences": 0,
                    "per_sentence": [],
                    "top_sentences": [],
                    "token_windows": [],
                }

        with (
            mock.patch.object(d2b_bert, "D2bScorer", return_value=FakeScorer()),
            mock.patch.object(d2b_bert, "runtime_info", return_value={"device": "cpu"}),
            mock.patch.object(d2b_bert, "clear_cuda"),
            tempfile.TemporaryDirectory(prefix="model-window-d2b-") as tmp,
        ):
            out = Path(tmp) / "scores.json"
            meta = d2b_bert.run(paras_fixture(), {"models": {}}, out)
            self.assertTrue(out.exists())
        self.assertEqual(set(meta["scores"]), {"P001", "P002"})
        self.assertEqual(meta["paragraphs"], 2)
        self.assertEqual(meta["scoring_units"], 1)
        self.assertEqual(meta["scores"]["P001"]["scoring_members"], ["P001", "P002"])
        self.assertIsNot(meta["scores"]["P001"], meta["scores"]["P002"])
        self.assertEqual(meta["provenance"], {"source": "fixture-d2b"})


class D3WindowTest(unittest.TestCase):
    def setUp(self):
        self.cpu = mock.patch.object(d3_likelihood, "device", return_value=torch.device("cpu"))
        self.cpu.start()

    def tearDown(self):
        self.cpu.stop()

    def test_every_target_token_is_scored_exactly_once(self):
        scorer = make_d3(max_len=6, overlap=2)
        self.assertEqual(scorer.stride, 4)
        features = scorer._features("x" * 14)
        targets = []
        for detail in features["window_details"]:
            targets.extend(range(detail["target_start"], detail["target_end"]))
        self.assertEqual(targets, list(range(1, 14)))
        self.assertEqual(len(targets), len(set(targets)))
        self.assertEqual(features["tokens"], 13)
        self.assertEqual(features["windows"], 3)
        self.assertAlmostEqual(features["ppl"], 16.0)
        self.assertEqual(features["nll"], round(13 * math.log(16), 2))
        self.assertEqual(features["top10"], 1.0)
        self.assertEqual(features["top100"], 1.0)
        self.assertEqual(features["tail"], 0.0)
        self.assertNotIn("curvature_score", features)

    def test_zero_overlap_has_no_boundary_gap(self):
        scorer = make_d3(max_len=5, overlap=0)
        features = scorer._features("x" * 12)
        targets = []
        for detail in features["window_details"]:
            targets.extend(range(detail["target_start"], detail["target_end"]))
        self.assertEqual(targets, list(range(1, 12)))
        self.assertEqual(features["tokens"], 11)

    def test_curvature_executes_real_cpu_sampling_and_reports_statistics(self):
        scorer = make_d3(max_len=8, overlap=2, curvature=True)
        with mock.patch("torch.multinomial", wraps=torch.multinomial) as sampler:
            result = scorer.score_paragraph("abcde")
        self.assertTrue(sampler.called)
        self.assertEqual(result["curvature"]["method"], "experimental_conditional_token_sampling")
        self.assertEqual(result["curvature"]["samples"], 4)
        self.assertEqual(result["curvature"]["samples_per_token"], 3)
        self.assertEqual(result["curvature"]["sample_draws"], 12)
        self.assertEqual(result["curvature_mean"], 0.0)
        self.assertEqual(result["curvature_variance"], 0.0)
        self.assertEqual(result["curvature_score"], 0.5)
        self.assertEqual(result["curvature"]["score"], 0.5)
        empty = scorer.score_paragraph("")
        self.assertEqual(empty["curvature_samples"], 0)
        self.assertEqual(empty["curvature_mean"], 0.0)
        self.assertEqual(empty["curvature_variance"], 0.0)
        self.assertEqual(empty["curvature_score"], 0.0)
        self.assertEqual(sampler.call_count, 1)  # 空文本不伪造额外采样。

    def test_long_character_windows_only_median_max_the_segment_score(self):
        scorer = make_d3()
        full = {
            "ppl": 12.345,
            "top10": 0.4,
            "top100": 0.7,
            "top1000": 0.9,
            "tail": 0.1,
            "tokens": 20,
            "windows": 4,
            "nll": 40.0,
            "window_details": [],
        }
        segments = [
            {"score_0_1": 0.1, "ppl": 30.0, "tokens": 8, "windows": 2},
            {"score_0_1": 0.9, "ppl": 5.0, "tokens": 8, "windows": 2},
        ]
        with (
            mock.patch.object(scorer, "_features", return_value=full) as full_features,
            mock.patch.object(scorer, "_score_segment", side_effect=segments),
        ):
            result = scorer.score_unit({"text": "abcdef", "windows": [(0, 3), (2, 6)]})
        full_features.assert_called_once_with("abcdef", include_curvature=False)
        self.assertEqual(result["score_0_1"], 0.7)
        self.assertEqual(result["ppl"], 12.345)
        self.assertEqual(result["tokens"], 20)
        self.assertEqual(result["window_scores"], [0.1, 0.9])
        self.assertEqual([w["char_span"] for w in result["per_window"]], [[0, 3], [2, 6]])

    def test_new_config_keys_and_legacy_fallback(self):
        fake_model = FakeCausalLM()
        common = (
            mock.patch.object(d3_likelihood, "resolve", return_value="fixture-d3"),
            mock.patch.object(d3_likelihood.AutoTokenizer, "from_pretrained", return_value=FakeD3Tokenizer()),
            mock.patch.object(d3_likelihood.AutoModelForCausalLM, "from_pretrained", return_value=fake_model),
            mock.patch.object(d3_likelihood, "model_provenance", return_value={"source": "fixture-d3"}),
        )
        for patch in common:
            patch.start()
        try:
            scorer = d3_likelihood.D3Scorer({"models": {
                "d3_max_len": 7,
                "d3_window_overlap": 3,
                "max_len": 99,
                "window_overlap": 88,
            }})
            self.assertEqual((scorer.max_len, scorer.overlap, scorer.stride), (7, 3, 4))
            legacy = d3_likelihood.D3Scorer({"models": {"max_len": 9, "window_overlap": 4}})
            self.assertEqual((legacy.max_len, legacy.overlap, legacy.stride), (9, 4, 5))
            self.assertFalse(legacy.curvature)
        finally:
            for patch in reversed(common):
                patch.stop()

    def test_run_materializes_every_merged_para_id_and_provenance(self):
        class FakeScorer:
            curvature = False
            curvature_samples = 10
            model_info = {"source": "fixture-d3"}
            load_seconds = 0.01

            def score_unit(self, unit):
                return {
                    "score_0_1": 0.25,
                    "ppl": 1.0,
                    "top10": 0.0,
                    "top100": 0.0,
                    "top1000": 0.0,
                    "tail": 1.0,
                    "tokens": 0,
                    "windows": len(unit["windows"]),
                    "nll": 0.0,
                    "window_details": [],
                }

        with (
            mock.patch.object(d3_likelihood, "D3Scorer", return_value=FakeScorer()),
            mock.patch.object(d3_likelihood, "runtime_info", return_value={"device": "cpu"}),
            mock.patch.object(d3_likelihood, "clear_cuda"),
            tempfile.TemporaryDirectory(prefix="model-window-d3-") as tmp,
        ):
            out = Path(tmp) / "scores.json"
            meta = d3_likelihood.run(paras_fixture(), {"models": {}}, out)
            self.assertTrue(out.exists())
        self.assertEqual(set(meta["scores"]), {"P001", "P002"})
        self.assertEqual(meta["paragraphs"], 2)
        self.assertEqual(meta["scoring_units"], 1)
        self.assertEqual(meta["scores"]["P001"]["scoring_group"], "P001")
        self.assertEqual(meta["scores"]["P002"]["scoring_members"], ["P001", "P002"])
        self.assertEqual(meta["provenance"], {"source": "fixture-d3"})
        self.assertFalse(meta["curvature"])


if __name__ == "__main__":
    unittest.main()
