import http.client
import json
import re
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

import serve
from server.executor import GraphExecutor
from server.memory_vault import MemoryVault
from server.studio_run import RunStore


class StubModel:
    def chat(self, *args, **kwargs):
        return {"message": {"role": "assistant", "content": "done"}}


def memory_graph():
    fields = [
        {"field": "red_flags", "text": "Any red-flag symptoms?", "why": "safety"},
        {"field": "duration", "text": "How long has this lasted?", "why": "context"},
        {"field": "severity", "text": "How severe is it?", "why": "context"},
        {"field": "fever", "text": "Any fever?", "why": "context"},
        {"field": "medications", "text": "Any medications?", "why": "context"},
    ]
    return {
        "name": "ask-test",
        "schema": [
            {"key": "messages", "type": "messages", "reducer": "add_messages"},
            {"key": "user_memory", "type": "dict", "reducer": None},
            {"key": "memory_used", "type": "list", "reducer": None},
            {"key": "info_status", "type": "str", "reducer": None},
            {"key": "missing_info", "type": "list", "reducer": None},
            {"key": "questions", "type": "list", "reducer": None},
            {"key": "answers", "type": "dict", "reducer": None},
            {"key": "asked_fields", "type": "list", "reducer": "add"},
            {"key": "clarify_round", "type": "int", "reducer": None},
            {"key": "resume_target", "type": "str", "reducer": None},
        ],
        "nodes": [
            {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
            {
                "id": "recall",
                "type": "recall",
                "config": {
                    "title": "Recall memory",
                    "keys": ["health.allergies"],
                    "keywords": ["medication"],
                    "writes": ["user_memory", "memory_used"],
                },
            },
            {
                "id": "gap",
                "type": "gap",
                "config": {
                    "title": "Gap check",
                    "fields": fields,
                    "criticalFields": ["red_flags"],
                    "maxQuestions": 2,
                    "maxRounds": 2,
                    "writes": ["info_status", "missing_info", "questions"],
                },
            },
            {
                "id": "router",
                "type": "router",
                "config": {
                    "title": "Route",
                    "routes": [
                        {"id": "r_more", "label": "needs_more", "expr": "info_status == 'needs_more'"},
                        {"id": "r_ok", "label": "sufficient", "expr": "info_status == 'sufficient'"},
                        {"id": "r_bad", "label": "insufficient", "expr": "info_status == 'insufficient'"},
                    ],
                    "writes": [],
                },
            },
            {
                "id": "ask",
                "type": "ask",
                "config": {"title": "Ask user", "questions": [], "writes": []},
            },
            {
                "id": "end_ok",
                "type": "end",
                "config": {"title": "Ready", "output": "messages[-1]", "writes": []},
            },
            {
                "id": "end_handoff",
                "type": "end",
                "config": {"title": "Hand off", "output": "messages[-1]", "writes": []},
            },
        ],
        "edges": [
            {"id": "e1", "from": "start", "to": "recall", "kind": "flow"},
            {"id": "e2", "from": "recall", "to": "gap", "kind": "flow"},
            {"id": "e3", "from": "gap", "to": "router", "kind": "flow"},
            {"id": "e4", "from": "router", "to": "ask", "fromPort": "r_more", "kind": "flow"},
            {"id": "e5", "from": "router", "to": "end_ok", "fromPort": "r_ok", "kind": "flow"},
            {"id": "e6", "from": "router", "to": "end_handoff", "fromPort": "r_bad", "kind": "flow"},
            {"id": "e7", "from": "ask", "to": "gap", "kind": "flow"},
        ],
    }


class ResumeTargetTest(unittest.TestCase):
    def test_gap_sets_resume_target_and_ask_returns_to_gap_over_static_edge(self):
        with tempfile.TemporaryDirectory() as tmp:
            vault = MemoryVault(Path(tmp) / "memory.vault.json")
            item = vault.add(
                {
                    "kind": "allergy",
                    "key": "health.allergies",
                    "value": "penicillin",
                }
            )["item"]
            graph = memory_graph()
            ask_edge = next(edge for edge in graph["edges"] if edge["id"] == "e7")
            ask_edge["to"] = "end_ok"
            executor = GraphExecutor(graph, StubModel(), memory=vault)
            run = executor.run("I have a headache")
            self.assertEqual(run.status, "waiting_ask")
            self.assertEqual(run.state["resume_target"], "gap")
            self.assertEqual(run.state["memory_used"], [item["id"]])
            snapshot = run.to_snapshot()
            self.assertEqual(snapshot["state"]["resume_target"], "gap")
            self.assertNotIn("penicillin", json.dumps(snapshot))

            run.resume(
                "answer",
                answers={
                    "red_flags": {"status": "answered", "value": "no"},
                    "duration": {"status": "answered", "value": "2 days"},
                },
            )
            self.assertEqual(run.status, "waiting_ask")
            self.assertEqual(run.state["resume_target"], "gap")
            done_nodes = [
                event["node_id"]
                for event in run.events
                if event.get("node_id") == "gap" and event.get("status") == "done"
            ]
            self.assertGreaterEqual(len(done_nodes), 2)

            run.resume(
                "answer",
                answers={
                    "severity": {"status": "answered", "value": "mild"},
                    "fever": {"status": "answered", "value": "no"},
                },
            )
            self.assertEqual(run.status, "completed")
            self.assertEqual(run.state["info_status"], "insufficient")
            self.assertEqual(run.state["resume_target"], "")
            nodes = [event["node_id"] for event in run.events]
            self.assertIn("end_handoff", nodes)
            self.assertNotIn("end_ok", nodes)

    def test_sufficient_gap_clears_resume_target_and_static_edge_still_works(self):
        with tempfile.TemporaryDirectory() as tmp:
            vault = MemoryVault(Path(tmp) / "memory.vault.json")
            graph = memory_graph()
            gap = next(node for node in graph["nodes"] if node["id"] == "gap")
            gap["config"]["fields"] = [
                {
                    "field": "red_flags",
                    "text": "Any red-flag symptoms?",
                    "why": "safety",
                }
            ]
            gap["config"]["maxQuestions"] = 1
            executor = GraphExecutor(graph, StubModel(), memory=vault)
            run = executor.run("I have a headache")
            self.assertEqual(run.status, "waiting_ask")
            self.assertEqual(run.state["resume_target"], "gap")
            run.resume(
                "answer",
                answers={"red_flags": {"status": "answered", "value": "no"}},
            )
            self.assertEqual(run.status, "completed")
            self.assertEqual(run.state["info_status"], "sufficient")
            self.assertEqual(run.state["resume_target"], "")
            self.assertIn("end_ok", [event["node_id"] for event in run.events])

    def test_invalid_resume_target_falls_back_to_ask_static_edge(self):
        with tempfile.TemporaryDirectory() as tmp:
            vault = MemoryVault(Path(tmp) / "memory.vault.json")
            graph = memory_graph()
            executor = GraphExecutor(graph, StubModel(), memory=vault)
            run = executor.run("I have a headache")
            self.assertEqual(run.status, "waiting_ask")
            run.state["resume_target"] = "missing_node"
            run.resume(
                "answer",
                answers={
                    "red_flags": {"status": "answered", "value": "no"},
                    "duration": {"status": "answered", "value": "2 days"},
                },
            )
            self.assertEqual(run.status, "waiting_ask")
            self.assertEqual(run.state["resume_target"], "gap")


class MemoryBoundaryTest(unittest.TestCase):
    ROOT = Path(__file__).resolve().parent.parent
    FORBIDDEN_IN_CLOUD = (
        "memory_vault",
        "memory.vault",
        "MEMORY_VAULT",
        "AGS_MEMORY_VAULT",
        "/api/memory",
        "user_memory",
        "memory_used",
    )

    @classmethod
    def setUpClass(cls):
        cls.logs = []

        class CaptureHandler(serve.Handler):
            def log_message(self, format, *args):
                MemoryBoundaryTest.logs.append(format % args)

        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), CaptureHandler)
        cls.server.daemon_threads = True
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.server.server_port

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.previous_vault = serve.MEMORY_VAULT
        serve.MEMORY_VAULT = MemoryVault(Path(self.tmp.name) / "memory.vault.json")
        MemoryBoundaryTest.logs.clear()

    def tearDown(self):
        serve.MEMORY_VAULT = self.previous_vault
        self.tmp.cleanup()

    def request(self, method, path, payload=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        body = None if payload is None else json.dumps(payload).encode("utf-8")
        send_headers = dict(headers or {})
        if body is not None:
            send_headers["Content-Type"] = "application/json"
        conn.request(method, path, body=body, headers=send_headers)
        res = conn.getresponse()
        raw = res.read().decode("utf-8")
        status = res.status
        res_headers = dict(res.getheaders())
        conn.close()
        return status, res_headers, raw

    def test_every_memory_route_refuses_non_loopback_host_and_origin(self):
        routes = [
            ("GET", "/api/memory", None),
            ("GET", "/api/memory/export", None),
            ("POST", "/api/memory/items", {}),
            ("PUT", "/api/memory/items/mem_000000000000", {}),
            ("DELETE", "/api/memory/items/mem_000000000000", None),
            ("POST", "/api/memory/import", {}),
            ("POST", "/api/memory/reveal", {}),
        ]
        for method, path, payload in routes:
            for headers in (
                {"Host": "evil.example"},
                {"Origin": "https://evil.example"},
            ):
                status, _, raw = self.request(method, path, payload, headers=headers)
                self.assertEqual(status, 403, f"{method} {path} {headers}: {raw}")
                self.assertIn("loopback", raw)
        self.assertEqual(serve.MEMORY_VAULT.list_items()["items"], [])

    def test_trace_writer_and_pause_snapshot_keep_only_opaque_ids(self):
        previous_root = serve.ROOT
        previous_runs = serve._active_runs
        tmp_path = Path(self.tmp.name)
        serve.ROOT = tmp_path
        serve._active_runs = RunStore(
            path=tmp_path / "runs" / "active",
            rebuild=lambda graph: serve.build_executor(
                graph, serve.OLLAMA, memory=serve.MEMORY_VAULT
            )[0],
        )
        try:
            item = serve.MEMORY_VAULT.add(
                {
                    "kind": "allergy",
                    "key": "health.allergies",
                    "value": "penicillin",
                }
            )["item"]
            status, headers, raw = self.request(
                "POST",
                "/run/execute",
                {"graph": memory_graph(), "input": "I have a headache"},
            )
            self.assertEqual(status, 200)
            self.assertIn("ndjson", headers.get("Content-Type", ""))
            self.assertNotIn("penicillin", raw)
            result = json.loads(raw.strip().splitlines()[-1])
            self.assertEqual(result["status"], "waiting_ask")
            self.assertEqual(result["memory_used"], [item["id"]])
            run_id = result["run_id"]
            self.assertTrue(run_id)
            snapshot_text = (
                tmp_path / "runs" / "active" / f"{run_id}.json"
            ).read_text(encoding="utf-8")
            self.assertNotIn("penicillin", snapshot_text)
            snapshot = json.loads(snapshot_text)
            self.assertEqual(snapshot["state"]["memory_used"], [item["id"]])
            self.assertNotIn("user_memory", snapshot["state"])

            record = {
                "run_id": "trace-boundary",
                "seq": 0,
                "event": "node",
                "node_id": "recall",
                "preview": "remembered penicillin",
                "memory_used": [item["id"]],
                "user_memory": {"health.allergies": "penicillin"},
            }
            status, _, raw = self.request("POST", "/runs/records", record)
            self.assertEqual(status, 200)
            trace_text = (
                tmp_path / "runs" / "trace-boundary.jsonl"
            ).read_text(encoding="utf-8")
            self.assertNotIn("penicillin", trace_text)
            stored = json.loads(trace_text.strip())
            self.assertEqual(stored["memory_used"], [item["id"]])
            self.assertNotIn("user_memory", stored)
            self.assertIn("[redacted memory]", stored["preview"])
            self.assertNotIn("penicillin", "\n".join(MemoryBoundaryTest.logs))
            self.assertNotIn("health.allergies", "\n".join(MemoryBoundaryTest.logs))
        finally:
            serve._active_runs = previous_runs
            serve.ROOT = previous_root

    def test_cloud_and_deploy_code_never_touches_memory_vault(self):
        files = [
            path
            for folder in (".github", "scripts")
            for path in (self.ROOT / folder).rglob("*")
            if path.is_file()
        ]
        self.assertTrue(any(path.name == "deploy.yml" for path in files))
        self.assertTrue(any(path.name == "cloudflare_hardening.sh" for path in files))
        for path in files:
            # errors='replace': the scan may cross a binary (a stray .pyc, a
            # fixture blob); decoded-to-replacement text still carries any
            # marker token, so the for-the-token invariant keeps holding.
            text = path.read_text(encoding="utf-8", errors="replace")
            for token in self.FORBIDDEN_IN_CLOUD:
                self.assertNotIn(token, text, f"{path.relative_to(self.ROOT)} references {token}")

    def test_memory_code_has_no_cloud_endpoint_and_serve_defaults_loopback(self):
        endpoint = re.compile(r"https?://|workers\.dev|api\.cloudflare\.com|pages\.dev")
        for rel in ("src/features/memory.js", "server/memory_vault.py"):
            text = (self.ROOT / rel).read_text(encoding="utf-8")
            self.assertIsNone(endpoint.search(text), f"{rel} contains a cloud endpoint")

        source = (self.ROOT / "serve.py").read_text(encoding="utf-8")
        blocks = re.findall(
            r'if (?:path == "/api/memory[^"]*"|path\.startswith\("/api/memory/items/"\)):\n'
            r"((?: {12}.*\n)+)",
            source,
        )
        self.assertEqual(len(blocks), 7)
        for block in blocks:
            self.assertIsNone(endpoint.search(block))
            self.assertNotIn("cloudflare", block.lower())
            self.assertNotIn("workers.dev", block.lower())
        # Every API route carries one shared loopback gate: method-level for
        # POST/PUT/DELETE, prefix-level in do_GET. The memory routes above are
        # a subset; the per-route gate they used to pin is gone on purpose.
        self.assertIn("def loopback_gate(self):", source)
        self.assertIn(
            "path.startswith(_API_GET_PREFIXES) and not self.loopback_gate()", source
        )
        self.assertEqual(len(re.findall(r"if not self\.loopback_gate\(\):", source)), 3)
        self.assertNotIn("memory_loopback_ok", source)
        self.assertIn('parser.add_argument("--host", default="127.0.0.1")', source)


if __name__ == "__main__":
    unittest.main()
