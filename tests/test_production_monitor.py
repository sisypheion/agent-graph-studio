"""Tests for the production-monitor routes (/agents/monitor, /agents/store).

Same harness as tests/test_memory_boundaries.py: serve.Handler on an
ephemeral port, env-resolved roots (read per request), http.client
requests. Fixtures are written straight into temp dirs — the routes are
read-only by contract, so the tests never drive a write path.
"""
import http.client
import json
import os
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from pathlib import Path

import serve


def ts(days_ago=0, hour_offset=0):
    stamp = datetime.now(timezone.utc)
    return stamp.strftime("%Y%m%dT%H%M%SZ")


def write_file(path, text, mtime=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    if mtime is not None:
        os.utime(path, (mtime, mtime))
    return path


class MonitorHarness(unittest.TestCase):
    """One server per test method boundary class; env per method."""

    @classmethod
    def setUpClass(cls):
        cls.server = serve.ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def setUp(self):
        self.runs_tmp = tempfile.TemporaryDirectory()
        self.store_tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.runs_tmp.cleanup)
        self.addCleanup(self.store_tmp.cleanup)
        self.runs_root = Path(self.runs_tmp.name)
        self.store_root = Path(self.store_tmp.name)
        self._old = {k: os.environ.get(k) for k in ("AGENTS_RUNS_DIR", "AGENTS_STORE_DIR")}
        os.environ["AGENTS_RUNS_DIR"] = str(self.runs_root)
        os.environ["AGENTS_STORE_DIR"] = str(self.store_root)
        self.addCleanup(self._restore_env)

    def _restore_env(self):
        for key, value in self._old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

    def get(self, path):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request("GET", path)
            res = conn.getresponse()
            body = res.read()
            headers = {k.lower(): v for k, v in res.getheaders()}
        finally:
            conn.close()
        return res.status, headers, body

    def make_stamp(self, graph, name, payload, mtime=None):
        return write_file(self.runs_root / graph / f"{name}.json",
                          json.dumps(payload) + "\n", mtime)

    def make_last(self, graph, first_line, second_line=None, mtime=None):
        text = first_line + "\n" + ("" if second_line is None else second_line + "\n")
        return write_file(self.runs_root / graph / "last.txt", text, mtime)


class MonitorRouteTest(MonitorHarness):
    def test_status_word_comes_from_stamp_line_not_finished(self):
        stamp = {
            "graph": "trade-proposal-v1", "run_id": "20261221T080055Z",
            "finished": False, "awaiting_review": True,
            "trace": "20261221T080055Z.trace.jsonl",
            "stamp_line": "FAILED graph=trade-proposal-v1 error=regather budget exhausted"
                          " after 1 round with no new evidence",
        }
        self.make_stamp("trade-proposal-v1", "20261221T080115Z", stamp)
        self.make_last("trade-proposal-v1",
                       "FAILED graph=trade-proposal-v1 error=regather budget exhausted",
                       "reason regather budget exhausted")
        status, headers, body = self.get("/agents/monitor")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("cache-control"), "no-store")
        data = json.loads(body)
        row = next(r for r in data["graphs"] if r["graph"] == "trade-proposal-v1")
        self.assertEqual(row["status"], "FAILED")
        esc = next(e for e in data["escalations"] if e["graph"] == "trade-proposal-v1")
        self.assertEqual(esc["kind"], "failed")
        self.assertEqual(esc["run_id"], "20261221T080055Z")
        self.assertEqual(esc["stamp"], "20261221T080115Z.json")
        self.assertEqual(esc["trace_path"], "20261221T080055Z.trace.jsonl")
        self.assertEqual(esc["artifact_rel"], "trade-proposal-v1/last.txt")
        self.assertIsNone(esc["announced"])

    def test_honest_stop_is_neutral_even_with_failed_prefix(self):
        # S135: a NOPROPOSAL run stamps finished:false. The line word would
        # read FAILED-prefixed only if a prefix got baked in; honest_stop wins.
        stamp = {"graph": "quant-v1", "run_id": ts(), "finished": False,
                 "honest_stop": True, "wall_ms": 20.0,
                 "stamp_line": "NOPROPOSAL graph=quant-v1 reason=Identical inputs re-judged"}
        self.make_stamp("quant-v1", ts(), stamp)
        self.make_last("quant-v1", "NOPROPOSAL graph=quant-v1 reason=Identical inputs")
        status, _h, body = self.get("/agents/monitor")
        data = json.loads(body)
        row = next(r for r in data["graphs"] if r["graph"] == "quant-v1")
        self.assertEqual(row["status"], "NOPROPOSAL")
        self.assertEqual(data["escalations"], [])

    def test_awaiting_review_stamp_reads_waiting(self):
        stamp = {"graph": "critic-v1", "run_id": ts(), "finished": False,
                 "awaiting_review": True,
                 "stamp_line": "WAITING graph=critic-v1 node=decider needs=['review decision']"}
        self.make_stamp("critic-v1", ts(), stamp)
        self.make_last("critic-v1", "WAITING graph=critic-v1 needs=['review decision']")
        data = json.loads(self.get("/agents/monitor")[2])
        row = next(r for r in data["graphs"] if r["graph"] == "critic-v1")
        self.assertEqual(row["status"], "WAITING")
        self.assertEqual(data["escalations"], [])  # fresh gate: no escalation

    def test_waiting_gate_escalates_past_max_days(self):
        old = __import__("time").time()
        stamp = {"graph": "researcher-v1", "run_id": ts(), "finished": False,
                 "awaiting_review": True,
                 "stamp_line": "WAITING graph=researcher-v1 needs=['decision']"}
        self.make_stamp("researcher-v1", ts(), stamp, mtime=old)
        self.make_last("researcher-v1", "WAITING graph=researcher-v1 needs=['decision']",
                       mtime=old - 20 * 86400.0)
        data = json.loads(self.get("/agents/monitor")[2])
        esc = next(e for e in data["escalations"] if e["graph"] == "researcher-v1")
        self.assertEqual(esc["kind"], "waiting")
        self.assertGreater(esc["days"], serve.AGENTS_MONITOR_WAITING_MAX_DAYS)

    def test_stale_graph_escalates_on_age_of_last_write(self):
        old = __import__("time").time() - 9 * 86400.0
        stamp = {"graph": "policy-watch-v1", "run_id": ts(), "finished": True,
                 "stamp_line": "OK graph=policy-watch-v1 wall_ms=100.0"}
        self.make_stamp("policy-watch-v1", ts(), stamp, mtime=old)
        self.make_last("policy-watch-v1", "OK graph=policy-watch-v1 wall_ms=100.0", mtime=old)
        data = json.loads(self.get("/agents/monitor")[2])
        esc = next(e for e in data["escalations"] if e["graph"] == "policy-watch-v1")
        self.assertEqual(esc["kind"], "stale")
        self.assertGreater(esc["days"], serve.AGENTS_MONITOR_STALE_DAYS)

    def test_noproposal_rewrites_count_against_stale(self):
        # A NOPROPOSAL tick still rewrote last.txt 1 day ago: no stale, no
        # escalation of any kind (an honest stop is not a lapse).
        fresh = __import__("time").time() - 1 * 86400.0
        stamp = {"graph": "quant-v2", "run_id": ts(), "finished": False,
                 "honest_stop": True, "stamp_line": "NOPROPOSAL graph=quant-v2"}
        self.make_stamp("quant-v2", ts(), stamp, mtime=fresh)
        self.make_last("quant-v2", "NOPROPOSAL graph=quant-v2", mtime=fresh)
        data = json.loads(self.get("/agents/monitor")[2])
        self.assertEqual([e for e in data["escalations"] if e["graph"] == "quant-v2"], [])

    def test_never_run_graph_is_unknown_and_not_an_escalation(self):
        (self.runs_root / "fresh-graph").mkdir(parents=True)
        data = json.loads(self.get("/agents/monitor")[2])
        row = next(r for r in data["graphs"] if r["graph"] == "fresh-graph")
        self.assertEqual(row["status"], "unknown")
        self.assertIsNone(row["age_days"])
        self.assertEqual(row["runs"], 0)
        self.assertEqual(data["escalations"], [])

    def test_runs_count_groups_stamp_and_trace_by_run_id(self):
        now = ts()
        base = __import__("time").time()
        # One run: stamp named for its end ts, run_id + trace for its start.
        self.make_stamp("critic-v2", "20261221T080115Z",
                        {"graph": "critic-v2", "run_id": "20261221T080055Z", "finished": True},
                        mtime=base)
        write_file(self.runs_root / "critic-v2" / "20261221T080055Z.trace.jsonl",
                   "{}\n", mtime=base)
        # A second run, stamp-only.
        self.make_stamp("critic-v2", "20261220T220340Z",
                        {"graph": "critic-v2", "run_id": "20261220T220311Z", "finished": True},
                        mtime=base - 100)
        data = json.loads(self.get("/agents/monitor")[2])
        row = next(r for r in data["graphs"] if r["graph"] == "critic-v2")
        self.assertEqual(row["runs"], 2)
        # run_ids carries the set itself (openRef resolves deep links against it):
        # one run's stamp (end ts) does not duplicate its trace (start ts).
        self.assertEqual(row["run_ids"],
                         ["20261220T220311Z", "20261221T080055Z"])

    def test_attention_first_sort_puts_failed_graph_on_top(self):
        base = __import__("time").time()
        self.make_stamp("a-ok-graph", ts(),
                        {"graph": "a-ok-graph", "run_id": ts(), "finished": True,
                         "stamp_line": "OK graph=a-ok-graph wall_ms=1.0"}, mtime=base)
        self.make_last("a-ok-graph", "OK graph=a-ok-graph wall_ms=1.0", mtime=base)
        self.make_stamp("z-fail-graph", ts(),
                        {"graph": "z-fail-graph", "run_id": ts(), "finished": False,
                         "stamp_line": "FAILED graph=z-fail-graph error=boom"}, mtime=base)
        self.make_last("z-fail-graph", "FAILED graph=z-fail-graph error=boom", mtime=base)
        data = json.loads(self.get("/agents/monitor")[2])
        self.assertEqual(data["graphs"][0]["graph"], "z-fail-graph")

    def test_announced_comes_from_ledger_keyed_graph_kind(self):
        base = __import__("time").time()
        self.make_stamp("critic-v3", ts(),
                        {"graph": "critic-v3", "run_id": ts(), "finished": False,
                         "stamp_line": "FAILED graph=critic-v3 error=boom"}, mtime=base)
        self.make_last("critic-v3", "FAILED graph=critic-v3 error=boom", mtime=base)
        announced_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        write_file(self.store_root / "research" / "notified.json",
                   json.dumps({"critic-v3:failed": announced_at}) + "\n")
        data = json.loads(self.get("/agents/monitor")[2])
        esc = next(e for e in data["escalations"] if e["graph"] == "critic-v3")
        self.assertEqual(esc["announced"], announced_at)
        self.assertEqual(data["alerts_ledger"]["critic-v3:failed"], announced_at)

    def test_unreadable_stamp_degrades_to_last_line_word(self):
        base = __import__("time").time()
        write_file(self.runs_root / "critic-v4" / f"{ts()}.json", "{corrupt", mtime=base)
        self.make_last("critic-v4", "NOPROPOSAL graph=critic-v4", mtime=base)
        data = json.loads(self.get("/agents/monitor")[2])
        row = next(r for r in data["graphs"] if r["graph"] == "critic-v4")
        self.assertEqual(row["status"], "NOPROPOSAL")
        self.assertIsNone(row["stamp"])

    def test_symlinked_stamp_is_ignored(self):
        real = self.make_stamp("critic-v5", ts(),
                               {"graph": "critic-v5", "run_id": ts(), "finished": True,
                                "stamp_line": "OK graph=critic-v5 wall_ms=1"})
        other = self.store_root / "outside" / "elsewhere.json"
        other.parent.mkdir(parents=True, exist_ok=True)
        other.write_text("{}", encoding="utf-8")
        os.symlink(other, self.runs_root / "critic-v5" / "20260101T000000Z.json")
        data = json.loads(self.get("/agents/monitor")[2])
        row = next(r for r in data["graphs"] if r["graph"] == "critic-v5")
        self.assertEqual(row["runs"], 1)
        self.assertEqual(row["last_stamp"], real.name)
        self.assertEqual(data["graphs"][0]["graph"], "critic-v5")


class StoreRouteTest(MonitorHarness):
    def row(self, i, created):
        return {"claim_id": f"brief-{i}", "claim": f"claim {i}", "created": created,
                "topic": "portfolio", "priority": 2, "note": ""}

    def test_newest_first_truncated_and_degrade_to_raw(self):
        lines = [json.dumps(self.row(i, f"2026-12-{10 + i:02d}")) for i in range(320)]
        lines.insert(120, "{ not json")
        text = "\n".join(lines) + "\n"
        write_file(self.store_root / "briefs.jsonl", text)
        status, headers, body = self.get("/agents/store/briefs")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("cache-control"), "no-store")
        data = json.loads(body)
        self.assertEqual(data["collection"], "briefs")
        self.assertEqual(data["file"], str(self.store_root / "briefs.jsonl"))
        self.assertTrue(data["truncated"])
        self.assertEqual(len(data["items"]), serve._AGENTS_STORE_MAX_ITEMS)
        first = data["items"][0]
        self.assertEqual(first["claim_id"], "brief-319")  # newest line = 319
        raw = [r for r in data["items"] if r.get("parsed") is False]
        self.assertEqual(len(raw), 1)
        self.assertIn("not json", raw[0]["raw"])

    def test_unknown_collection_404s_fail_closed(self):
        for suffix in ("../", "%2e%2e", "notified-", "."):
            status, _h, _b = self.get(f"/agents/store/{suffix}briefs")
            self.assertEqual(status, 404, suffix)
        status, _h, body = self.get("/agents/store/notified")
        self.assertEqual(status, 404)
        json.loads(body)  # a JSON error body, not an exception page

    def test_missing_file_is_empty_listing(self):
        status, _h, body = self.get("/agents/store/verdicts")
        self.assertEqual(status, 200)
        data = json.loads(body)
        self.assertEqual(data["items"], [])
        self.assertFalse(data["truncated"])

    def test_parked_reads_the_research_subtree(self):
        row = {"claim_id": "c-run-20261221T080055Z-1", "claim": "x",
               "created": "2026-12-21"}
        write_file(self.store_root / "research" / "parked.jsonl",
                   json.dumps(row) + "\n")
        status, _h, body = self.get("/agents/store/parked")
        self.assertEqual(status, 200)
        data = json.loads(body)
        self.assertEqual(data["file"], str(self.store_root / "research" / "parked.jsonl"))
        self.assertEqual(data["items"][0]["claim_id"], row["claim_id"])

    def test_store_line_that_is_not_an_object_degrades(self):
        write_file(self.store_root / "verdicts.jsonl", '["a list"]\n')
        status, _h, body = self.get("/agents/store/verdicts")
        self.assertEqual(status, 200)
        data = json.loads(body)
        self.assertEqual(data["items"][0]["parsed"], False)


class PureHelpersTest(unittest.TestCase):
    """Unit checks for the status vocabulary without any server."""

    def test_status_word_order_priority(self):
        self.assertEqual(
            serve.agents_status_word(
                {"honest_stop": True, "stamp_line": "FAILED graph=g error=x"}, "OK"),
            "NOPROPOSAL")
        self.assertEqual(
            serve.agents_status_word(
                {"awaiting_review": False, "finished": False,
                 "stamp_line": "FAILED graph=g error=x"}, "WAITING"),
            "FAILED")
        self.assertEqual(
            serve.agents_status_word({"awaiting_review": True, "finished": False}, None),
            "WAITING")
        self.assertEqual(
            serve.agents_status_word({"finished": True}, None), "OK")
        self.assertEqual(serve.agents_status_word({}, "NOPROPOSAL graph=g"), "NOPROPOSAL")
        self.assertEqual(serve.agents_status_word(None, None), "unknown")

    def test_stamp_run_id_spelling(self):
        self.assertEqual(
            serve.agents_stamp_run_id("20261221T080115Z.json",
                                      {"run_id": "20261221T080055Z"}),
            "20261221T080055Z")
        self.assertEqual(
            serve.agents_stamp_run_id("20261221T080115Z.json", None), "20261221T080115Z")
        self.assertEqual(serve.agents_stamp_run_id(None, None), None)


if __name__ == "__main__":
    unittest.main()
