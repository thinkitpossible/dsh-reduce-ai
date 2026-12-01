#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""webapp.py 的标准库单元测试；全部文件写入系统临时目录。"""
from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import webapp  # noqa: E402


class WebappTestCase(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory(prefix="sop-webapp-unit-")
        self.root = Path(self.tempdir.name)
        for directory in ("00_config", "03_report", "05_draft", "08_final", "09_acceptance", "logs"):
            (self.root / directory).mkdir(parents=True)
        self.state = {
            "status": "completed",
            "current_step": 5,
            "progress": 100,
            "current_round": 2,
            "max_rounds": 3,
            "message": "fixture 已完成",
            "run_id": "unit-run",
            "verdict": "PASS",
            "stages": {f"step{i}": {"status": "completed"} for i in range(6)},
            "metrics": {"change_ratio_doc": 0.0219},
            "errors": [],
            "log_file": "logs/unit.log",
            "artifacts": [],
            "waiting_for": None,
        }
        self.write_state(self.state)
        (self.root / "logs/unit.log").write_text("first\nsecond\nthird\n", encoding="utf-8")
        for tag, score in (("v0", 0.1612), ("v2", 0.1128)):
            (self.root / f"03_report/report_{tag}.json").write_text(
                json.dumps({"tag": tag, "run_id": tag, "metrics": {"composite": score, "mean_disagree": 0.6914}, "rows": []}),
                encoding="utf-8",
            )
        (self.root / "08_final/final.docx").write_bytes(b"DOCX fixture")
        (self.root / "08_final/final.md").write_text("# final fixture\n", encoding="utf-8")
        (self.root / "08_final/证据包.zip").write_bytes(b"ZIP fixture")
        (self.root / "09_acceptance/acceptance.json").write_text('{"all_pass":true}', encoding="utf-8")
        self.server = webapp.create_server("127.0.0.1", 0, root=self.root)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.token = self.server.session_token

    def tearDown(self):
        self.server.stop_managed()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.tempdir.cleanup()

    def write_state(self, value):
        (self.root / "00_config/state.json").write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")

    def request(self, path, method="GET", payload=None, raw=False, extra_headers=None):
        body = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {"Content-Type": "application/json"}
        if method == "POST":
            headers["X-SOP-Token"] = self.token
        if extra_headers:
            headers.update(extra_headers)
        request = Request(self.base + path, data=body, method=method, headers=headers)
        try:
            with urlopen(request, timeout=5) as response:
                content = response.read()
                status = response.status
                headers = response.headers
        except HTTPError as error:
            content = error.read()
            status = error.code
            headers = error.headers
        if raw:
            return status, content, headers
        return status, json.loads(content.decode("utf-8"))

    def test_health_static_page_and_idle_defaults(self):
        status, health = self.request("/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["ok"])
        self.assertIn("server_time", health)
        status, page, headers = self.request("/", raw=True)
        self.assertEqual(status, 200)
        self.assertIn("text/html", headers["Content-Type"])
        self.assertIn("论文实验室", page.decode("utf-8"))
        (self.root / "00_config/state.json").unlink()
        status, idle = self.request("/api/status")
        self.assertEqual(status, 200)
        self.assertEqual(idle["status"], "idle")
        for key in webapp.STATE_DEFAULTS:
            self.assertIn(key, idle)
        self.assertIn("log_tail", idle)

    def test_status_superset_and_log_tail(self):
        status, payload = self.request("/api/status")
        self.assertEqual(status, 200)
        self.assertEqual(payload["status"], "completed")
        self.assertEqual(payload["verdict"], "PASS")
        self.assertEqual(payload["active_log_file"], "logs/unit.log")
        self.assertTrue(payload["log_tail"].endswith("third"))
        self.assertFalse(payload["process_running"])
        status, logs = self.request("/api/logs?tail=2")
        self.assertEqual(status, 200)
        self.assertEqual(logs["lines"], ["second", "third"])
        self.assertEqual(logs["text"], "second\nthird")
        status, _ = self.request("/api/logs?tail=0")
        self.assertEqual(status, 400)

    def test_reports_and_artifacts(self):
        status, report = self.request("/api/report?tag=v2")
        self.assertEqual(status, 200)
        self.assertAlmostEqual(report["metrics"]["composite"], 0.1128)
        status, _ = self.request("/api/report?tag=v4")
        self.assertEqual(status, 400)
        status, _ = self.request("/api/report?tag=v3")
        self.assertEqual(status, 404)
        status, payload = self.request("/api/artifacts")
        self.assertEqual(status, 200)
        names = {item["name"] for item in payload["artifacts"]}
        self.assertEqual(names, {"final.docx", "final.md", "证据包.zip", "acceptance.json"})
        self.assertTrue(all(item["relpath"].startswith(("08_final/", "09_acceptance/")) for item in payload["artifacts"]))

    def test_download_allowlist_and_traversal(self):
        status, body, headers = self.request("/api/file?relpath=08_final/final.docx", raw=True)
        self.assertEqual(status, 200)
        self.assertEqual(body, b"DOCX fixture")
        self.assertIn("attachment", headers["Content-Disposition"])
        denied = (
            "../sop.py",
            "08_final/../../sop.py",
            "00_config/state.json",
            str(self.root / "sop.py"),
        )
        for relpath in denied:
            with self.subTest(relpath=relpath):
                status, payload = self.request("/api/file?relpath=" + quote(relpath))
                self.assertEqual(status, 403, payload)
        status, _ = self.request("/api/file?relpath=08_final/missing.pdf")
        self.assertEqual(status, 404)

    def test_cross_site_and_bad_token_cannot_start_or_stop(self):
        status, _ = self.request("/api/run", "POST", {"mode": "auto", "fresh": True},
                                 extra_headers={"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"})
        self.assertEqual(status, 403)
        status, _ = self.request("/api/stop", "POST", extra_headers={"X-SOP-Token": "wrong"})
        self.assertEqual(status, 403)
        status, _ = self.request("/api/run", "POST", {"mode": "auto", "fresh": True},
                                 extra_headers={"Content-Type": "text/plain"})
        self.assertEqual(status, 403)

    def test_run_validation_conflict_command_and_owned_stop(self):
        with mock.patch.object(webapp, "PYTHON_EXECUTABLE", sys.executable):
            status, _ = self.request("/api/run", "POST", {"mode": "invalid", "fresh": True})
            self.assertEqual(status, 400)
            status, _ = self.request("/api/run", "POST", {"mode": "auto", "fresh": "true"})
            self.assertEqual(status, 400)

            fake_sop = self.root / "sop.py"
            fake_sop.write_text(
                "import json, pathlib, sys, time\n"
                "pathlib.Path(__file__).with_name('run_args.json').write_text(json.dumps(sys.argv[1:]), encoding='utf-8')\n"
                "print('FAKE SOP STARTED', flush=True)\n"
                "time.sleep(30)\n",
                encoding="utf-8",
            )
            status, started = self.request("/api/run", "POST", {"mode": "manual", "fresh": False})
            self.assertEqual(status, 202, started)
            self.assertTrue(started["accepted"])
            deadline = time.time() + 4
            while not (self.root / "run_args.json").exists() and time.time() < deadline:
                time.sleep(0.05)
            self.assertTrue((self.root / "run_args.json").exists())
            self.assertEqual(
                json.loads((self.root / "run_args.json").read_text(encoding="utf-8")),
                ["run", "--mode", "manual", "--resume"],
            )
            status, conflict = self.request("/api/run", "POST", {"mode": "auto", "fresh": True})
            self.assertEqual(status, 409)
            self.assertFalse(conflict["accepted"])
            status, stopped = self.request("/api/stop", "POST")
            self.assertEqual(status, 200)
            self.assertTrue(stopped["stopped"])
            self.assertEqual(stopped["run_id"], started["run_id"])
            self.assertIsNotNone(self.server.process.poll())
            status, again = self.request("/api/stop", "POST")
            self.assertEqual(status, 200)
            self.assertFalse(again["stopped"])

    def test_fresh_command(self):
        fake_sop = self.root / "sop.py"
        fake_sop.write_text(
            "import json, pathlib, sys\n"
            "pathlib.Path(__file__).with_name('run_args.json').write_text(json.dumps(sys.argv[1:]), encoding='utf-8')\n",
            encoding="utf-8",
        )
        with mock.patch.object(webapp, "PYTHON_EXECUTABLE", sys.executable):
            status, _ = self.request("/api/run", "POST", {"mode": "auto", "fresh": True})
            self.assertEqual(status, 202)
            self.server.process.wait(timeout=4)
        self.assertEqual(
            json.loads((self.root / "run_args.json").read_text(encoding="utf-8")),
            ["run", "--mode", "auto", "--fresh"],
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
