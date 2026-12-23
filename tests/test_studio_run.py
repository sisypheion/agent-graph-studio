import http.client
import json
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from unittest import mock

import serve
from server.executor import GraphExecutor
from server.studio_run import RunStore, build_executor, prepare_graph


class StubModel:
    def systemone(self, *args, **kwargs):
        return {
            "answers": {
                "decision": {
                    "type": "choice",
                    "choice": "billing",
                    "confidence": 0.95,
                    "probabilities": {"billing": 0.95},
                }
            }
        }

    def chat(self, *args, **kwargs):
        return {"message": {"role": "assistant", "content": "Real local answer"}}

    def request(self, *args, **kwargs):
        return {"message": {"role": "assistant", "content": "Real local answer"}}


def snapshot(extra_nodes=None, extra_edges=None, breakpoints=None, model="local-test"):
    nodes = [
        {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
        {
            "id": "llm",
            "type": "llm",
            "config": {"title": "LLM call", "model": model, "writes": ["messages"]},
        },
        {
            "id": "review",
            "type": "human",
            "config": {
                "title": "Review",
                "prompt": "Approve?",
                "actions": ["approve", "edit", "reject"],
                "writes": ["review_notes"],
            },
        },
        {
            "id": "end",
            "type": "end",
            "config": {"title": "End", "output": "messages[-1]", "writes": []},
        },
    ]
    edges = [
        {"id": "e1", "from": "start", "to": "llm", "kind": "flow"},
        {"id": "e2", "from": "llm", "to": "review", "kind": "flow"},
        {"id": "e3", "from": "review", "to": "end", "kind": "flow"},
    ]
    if extra_nodes:
        nodes.extend(extra_nodes)
    if extra_edges:
        edges.extend(extra_edges)
    data = {
        "name": "studio-test",
        "schema": [
            {"key": "messages", "type": "messages", "reducer": "add_messages"},
            {"key": "review_notes", "type": "str", "reducer": None},
        ],
        "nodes": nodes,
        "edges": edges,
    }
    if breakpoints is not None:
        data["breakpoints"] = breakpoints
    return data


class PrepareGraphTest(unittest.TestCase):
    def test_drops_resource_nodes_and_edges_and_warns_about_tools(self):
        graph = snapshot(
            extra_nodes=[
                {"id": "tool1", "type": "tool", "config": {"title": "SQL"}},
                {"id": "file1", "type": "file", "config": {"title": "Notes"}},
            ],
            extra_edges=[
                {"id": "r1", "from": "tool1", "to": "llm", "kind": "resource"},
                {"id": "r2", "from": "review", "to": "file1", "kind": "resource", "label": "template"},
            ],
            breakpoints=["llm", "tool1", "missing"],
        )
        graph["nodes"][1]["config"]["tools"] = ["sql_query", "file_io"]
        prepared = prepare_graph(graph)
        ids = [node["id"] for node in prepared["graph"]["nodes"]]
        self.assertNotIn("tool1", ids)
        self.assertNotIn("file1", ids)
        self.assertEqual([e["id"] for e in prepared["graph"]["edges"]], ["e1", "e2", "e3"])
        self.assertEqual(prepared["breakpoints"], ["llm"])
        self.assertEqual(len(prepared["warnings"]), 2)
        self.assertTrue(any("resource-only" in w for w in prepared["warnings"]))
        self.assertTrue(any("sql_query" in w and "not invoked" in w for w in prepared["warnings"]))

    def test_refuses_cloud_or_missing_model(self):
        with self.assertRaisesRegex(ValueError, "cloud model"):
            prepare_graph(snapshot(model="qwen3.8:27b:cloud"))
        with self.assertRaisesRegex(ValueError, "no model"):
            prepare_graph(snapshot(model=""))

    def test_refuses_flow_through_resource_node_or_unknown_type(self):
        graph = snapshot(
            extra_nodes=[{"id": "file1", "type": "file", "config": {"title": "Notes"}}],
            extra_edges=[{"id": "bad", "from": "file1", "to": "end", "kind": "flow"}],
        )
        with self.assertRaisesRegex(ValueError, "resource-only"):
            prepare_graph(graph)
        graph2 = snapshot(extra_nodes=[{"id": "sub", "type": "subgraph", "config": {"title": "Sub"}}])
        with self.assertRaisesRegex(ValueError, "does not support"):
            prepare_graph(graph2)

    def test_adds_messages_schema_channel(self):
        graph = snapshot()
        graph["schema"] = [{"key": "review_notes", "type": "str", "reducer": None}]
        prepared = prepare_graph(graph)
        keys = [c["key"] for c in prepared["graph"]["schema"]]
        self.assertIn("messages", keys)

    def test_build_executor_uses_prepared_graph(self):
        executor, prepared = build_executor(snapshot(), "http://127.0.0.1:9", timeout=1)
        self.assertIsInstance(executor, GraphExecutor)
        self.assertEqual(prepared["graph"]["name"], "studio-test")


class BreakpointTest(unittest.TestCase):
    def test_breakpoint_pauses_and_resumes_with_events(self):
        graph = snapshot(breakpoints=["llm"])
        prepared = prepare_graph(graph)
        events = []
        run = GraphExecutor(prepared["graph"], StubModel()).run(
            "hello", breakpoints=prepared["breakpoints"], on_event=events.append
        )
        self.assertEqual(run.status, "waiting_breakpoint")
        self.assertEqual(run.pending_breakpoint, "llm")
        self.assertTrue(any(e["status"] == "waiting_breakpoint" and e["node_id"] == "llm" for e in events))
        self.assertFalse(any(e["status"] == "done" and e["node_id"] == "llm" for e in events))
        run.resume("continue")
        self.assertEqual(run.status, "waiting_human")
        self.assertTrue(any(e["status"] == "done" and e["node_id"] == "llm" for e in events))
        self.assertEqual(run.state["messages"][-1]["content"], "Real local answer")


class RunStoreTest(unittest.TestCase):
    def test_expiry_and_limit(self):
        store = RunStore(ttl=0.01, limit=2)
        store.put(object(), "a")
        store.put(object(), "b")
        self.assertIsNotNone(store.get("a"))
        store.put(object(), "c")
        store.put(object(), "d")
        self.assertIsNone(store.get("a"))
        time.sleep(0.03)
        self.assertIsNone(store.get("c"))
        self.assertIsNone(store.get("d"))


class ServeRunEndpointTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        handler = type("QuietHandler", (serve.Handler,), {"log_message": lambda *a, **k: None})
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        cls.server.daemon_threads = True
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.server.server_port

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def post(self, path, payload):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        body = json.dumps(payload).encode("utf-8")
        conn.request("POST", path, body=body, headers={"Content-Type": "application/json"})
        res = conn.getresponse()
        raw = res.read().decode("utf-8")
        status = res.status
        ctype = res.getheader("Content-Type") or ""
        conn.close()
        return status, ctype, raw

    def fake_build(self, graph, base_url, timeout=300):
        prepared = prepare_graph(graph)
        return GraphExecutor(prepared["graph"], StubModel()), prepared

    def test_execute_streams_events_and_resumes_human(self):
        with mock.patch.object(serve, "build_executor", self.fake_build):
            status, ctype, raw = self.post("/run/execute", {"graph": snapshot(), "input": "hi"})
            self.assertEqual(status, 200)
            self.assertIn("ndjson", ctype)
            lines = [json.loads(line) for line in raw.splitlines() if line.strip()]
            self.assertEqual(lines[0]["type"], "warnings")
            event_nodes = [line["node_id"] for line in lines if line["type"] == "event"]
            self.assertIn("llm", event_nodes)
            result = lines[-1]
            self.assertEqual(result["type"], "result")
            self.assertEqual(result["status"], "waiting_human")
            self.assertEqual(result["pending_human"], "review")
            run_id = result["run_id"]
            self.assertTrue(run_id)

            bad_status, _, bad_raw = self.post(
                "/run/resume", {"run_id": run_id, "action": "explode", "notes": ""}
            )
            self.assertEqual(bad_status, 400)
            self.assertIn("unsupported human action", bad_raw)

            status, ctype, raw = self.post(
                "/run/resume", {"run_id": run_id, "action": "approve", "notes": "ok"}
            )
            self.assertEqual(status, 200)
            lines = [json.loads(line) for line in raw.splitlines() if line.strip()]
            self.assertEqual(lines[-1]["status"], "completed")
            self.assertIsNone(lines[-1]["run_id"])
            self.assertIn("Real local answer", raw)

            again_status, _, _ = self.post(
                "/run/resume", {"run_id": run_id, "action": "approve", "notes": ""}
            )
            self.assertEqual(again_status, 404)

    def test_reject_finishes_run_rejected(self):
        with mock.patch.object(serve, "build_executor", self.fake_build):
            _, _, raw = self.post("/run/execute", {"graph": snapshot(), "input": "hi"})
            run_id = json.loads(raw.splitlines()[-1])["run_id"]
            _, _, raw = self.post(
                "/run/resume", {"run_id": run_id, "action": "reject", "notes": "no"}
            )
            result = json.loads(raw.splitlines()[-1])
            self.assertEqual(result["status"], "rejected")

    def test_breakpoint_resume_continue(self):
        with mock.patch.object(serve, "build_executor", self.fake_build):
            _, _, raw = self.post(
                "/run/execute", {"graph": snapshot(breakpoints=["llm"]), "input": "hi"}
            )
            result = json.loads(raw.splitlines()[-1])
            self.assertEqual(result["status"], "waiting_breakpoint")
            self.assertEqual(result["pending_breakpoint"], "llm")
            _, _, raw = self.post(
                "/run/resume", {"run_id": result["run_id"], "action": "continue", "notes": ""}
            )
            resumed = json.loads(raw.splitlines()[-1])
            self.assertEqual(resumed["status"], "waiting_human")
            _, _, raw = self.post(
                "/run/resume", {"run_id": resumed["run_id"], "action": "approve", "notes": ""}
            )
            self.assertEqual(json.loads(raw.splitlines()[-1])["status"], "completed")

    def test_validation_error_returns_json_400(self):
        with mock.patch.object(serve, "build_executor", self.fake_build):
            status, ctype, raw = self.post(
                "/run/execute", {"graph": snapshot(model="qwen3.8:27b:cloud"), "input": "hi"}
            )
            self.assertEqual(status, 400)
            self.assertIn("json", ctype)
            self.assertIn("cloud model", raw)

    def test_unknown_run_returns_404(self):
        status, _, raw = self.post(
            "/run/resume", {"run_id": "nope", "action": "approve", "notes": ""}
        )
        self.assertEqual(status, 404)
        self.assertIn("not found", raw)


if __name__ == "__main__":
    unittest.main()
