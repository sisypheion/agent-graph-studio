import http.client
import json
import os
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import serve
from server.executor import GraphExecutor, GraphRun
from server import executor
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
    def test_drops_resource_nodes_and_keeps_declared_tools_silent(self):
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
        # Declared tools on LLM nodes now run the agent tool loop, so the only
        # warning is the resource-only one.
        self.assertEqual(len(prepared["warnings"]), 1)
        self.assertTrue(any("resource-only" in w for w in prepared["warnings"]))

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

    def test_allows_non_router_fan_out_and_router_branches(self):
        graph = snapshot(
            extra_nodes=[
                {"id": "llm2", "type": "llm", "config": {"title": "Second LLM", "model": "local-test", "writes": ["messages"]}}
            ],
            extra_edges=[
                {"id": "e-fan", "from": "start", "to": "llm2", "kind": "flow"},
                {"id": "e-join", "from": "llm2", "to": "end", "kind": "flow"},
            ],
        )
        prepared = prepare_graph(graph)
        ids = {(edge["from"], edge["to"]) for edge in prepared["graph"]["edges"]}
        self.assertIn(("start", "llm2"), ids)
        self.assertIn(("llm2", "end"), ids)

        routed = snapshot(
            extra_nodes=[{"id": "router", "type": "router", "config": {"title": "Route", "routes": []}}],
        )
        routed["edges"] = [
            {"id": "e1", "from": "start", "to": "llm", "kind": "flow"},
            {"id": "e2", "from": "llm", "to": "router", "kind": "flow"},
            {"id": "e3", "from": "router", "to": "review", "kind": "flow"},
            {"id": "e4", "from": "router", "to": "end", "kind": "flow"},
            {"id": "e5", "from": "review", "to": "end", "kind": "flow"},
        ]
        prepared = prepare_graph(routed)
        self.assertEqual(len(prepared["graph"]["edges"]), 5)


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


class GraphRunCancelTest(unittest.TestCase):
    def test_cancel_event_interrupts_run_between_nodes(self):
        prepared = prepare_graph(snapshot())
        cancel = threading.Event()

        class CancelAfterChat(StubModel):
            def chat(self, *args, **kwargs):
                response = super().chat(*args, **kwargs)
                cancel.set()
                return response

        run = GraphRun(
            GraphExecutor(prepared["graph"], CancelAfterChat()), "hi", cancel_event=cancel
        ).run()
        self.assertEqual(run.status, "interrupted")
        self.assertIsNone(run.error)
        self.assertIsNone(run.result)
        self.assertIsNone(run.pending_human)
        self.assertIsNone(run.pending_breakpoint)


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

    def test_paused_run_survives_restart_and_resumes(self):
        prepared = prepare_graph(snapshot())
        run = GraphExecutor(prepared["graph"], StubModel()).run(
            "hi", breakpoints=prepared["breakpoints"]
        )
        self.assertEqual(run.status, "waiting_human")
        self.assertEqual(run.pending_human, "review")

        with tempfile.TemporaryDirectory() as tmp:
            first = RunStore(path=tmp)
            run_id = first.put(run)
            self.assertTrue((Path(tmp) / f"{run_id}.json").is_file())
            self.assertEqual([p.name for p in Path(tmp).iterdir()], [f"{run_id}.json"])

            # Simulate a server restart: a brand-new store on the same dir.
            restarted = RunStore(path=tmp, rebuild=lambda graph: GraphExecutor(graph, StubModel()))
            restored = restarted.get(run_id)
            self.assertIsNotNone(restored)
            self.assertEqual(restored.status, "waiting_human")
            self.assertEqual(restored.pending_human, "review")
            self.assertEqual(restored.state, run.state)
            self.assertEqual(restored.events, run.events)
            restored.resume("approve", "looks right")
            self.assertEqual(restored.status, "completed")
            self.assertIn("looks right", restored.state["review_notes"])
            self.assertGreater(restored.events[-1]["seq"], run.events[-1]["seq"])
            restarted.drop(run_id)
            self.assertFalse((Path(tmp) / f"{run_id}.json").exists())

    def test_paused_breakpoint_survives_restart(self):
        prepared = prepare_graph(snapshot(breakpoints=["llm"]))
        run = GraphExecutor(prepared["graph"], StubModel()).run(
            "hi", breakpoints=prepared["breakpoints"]
        )
        self.assertEqual(run.status, "waiting_breakpoint")
        with tempfile.TemporaryDirectory() as tmp:
            first = RunStore(path=tmp)
            run_id = first.put(run)
            restarted = RunStore(path=tmp, rebuild=lambda graph: GraphExecutor(graph, StubModel()))
            restored = restarted.get(run_id)
            self.assertIsNotNone(restored)
            self.assertEqual(restored.pending_breakpoint, "llm")
            restored.resume("continue")
            self.assertEqual(restored.status, "waiting_human")
            self.assertEqual(restored.pending_human, "review")

    def test_disk_store_rejects_traversal_and_corrupt_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = RunStore(path=tmp, rebuild=lambda graph: GraphExecutor(graph, StubModel()))
            self.assertIsNone(store.get("../../outside"))
            bad = Path(tmp) / "bad.json"
            bad.write_text("{not json", encoding="utf-8")
            self.assertIsNone(store.get("bad"))
            self.assertFalse(bad.exists())


class ServeRunEndpointTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        handler = type("QuietHandler", (serve.Handler,), {"log_message": lambda *a, **k: None})
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        cls.server.daemon_threads = True
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.server.server_port
        cls._active_dir = tempfile.TemporaryDirectory()
        cls._previous_store = serve._active_runs
        serve._active_runs = RunStore(
            path=cls._active_dir.name,
            rebuild=lambda graph: serve.build_executor(graph, serve.OLLAMA)[0],
        )

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)
        serve._active_runs = cls._previous_store
        cls._active_dir.cleanup()

    def setUp(self):
        with serve._live_runs_lock:
            serve._live_runs.clear()

    def tearDown(self):
        with serve._live_runs_lock:
            serve._live_runs.clear()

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

    def fake_build(self, graph, base_url, timeout=300, memory=None):
        prepared = prepare_graph(graph)
        return GraphExecutor(prepared["graph"], StubModel()), prepared

    def get(self, path):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.request("GET", path)
        res = conn.getresponse()
        raw = res.read().decode("utf-8")
        status = res.status
        ctype = res.getheader("Content-Type") or ""
        conn.close()
        return status, ctype, raw

    def test_build_endpoint_matches_served_page_meta_and_fingerprints_files(self):
        status, ctype, raw = self.get("/api/build")
        self.assertEqual(status, 200)
        self.assertIn("application/json", ctype)
        build = json.loads(raw)["build"]
        self.assertRegex(build, r"^[0-9a-f]{16}$")
        status, ctype, html = self.get("/")
        self.assertEqual(status, 200)
        self.assertIn("text/html", ctype)
        self.assertIn(f'<meta name="ags-build" content="{build}">', html)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "src").mkdir()
            (root / "src" / "app.js").write_text("one", encoding="utf-8")
            (root / "index.html").write_text("<head></head>", encoding="utf-8")
            first = serve.frontend_build(root)
            self.assertRegex(first, r"^[0-9a-f]{16}$")
            (root / "src" / "app.js").write_text("two", encoding="utf-8")
            self.assertNotEqual(serve.frontend_build(root), first)
            (root / "styles").mkdir()
            (root / "styles" / "app.css").write_text("body{}", encoding="utf-8")
            second = serve.frontend_build(root)
            (root / "styles" / "app.css").write_text("body{color:red}", encoding="utf-8")
            self.assertNotEqual(serve.frontend_build(root), second)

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
        status, _, _ = self.post(
            "/run/resume", {"run_id": "nope", "action": "approve", "notes": ""}
        )
        self.assertEqual(status, 404)

    def test_interrupt_active_run_cancels_execution(self):
        class BlockingModel(StubModel):
            def __init__(self):
                self.started = threading.Event()
                self.release = threading.Event()

            def chat(self, *args, **kwargs):
                self.started.set()
                if not self.release.wait(5):
                    raise AssertionError("blocking model was not released")
                return super().chat(*args, **kwargs)

        model = BlockingModel()

        def build(graph, base_url, timeout=300, memory=None):
            prepared = prepare_graph(graph)
            return GraphExecutor(prepared["graph"], model), prepared

        responses = []
        with mock.patch.object(serve, "build_executor", build):
            thread = threading.Thread(
                target=lambda: responses.append(
                    self.post(
                        "/run/execute",
                        {"graph": snapshot(), "input": "hi", "client_id": "active-client-1"},
                    )
                ),
                daemon=True,
            )
            thread.start()
            try:
                self.assertTrue(model.started.wait(5))
                status, _, raw = self.post(
                    "/run/interrupt", {"client_id": "active-client-1"}
                )
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(raw), {"ok": True, "interrupted": "active"})
            finally:
                model.release.set()
            thread.join(timeout=5)
        self.assertFalse(thread.is_alive())
        self.assertEqual(len(responses), 1)
        status, ctype, raw = responses[0]
        self.assertEqual(status, 200)
        self.assertIn("ndjson", ctype)
        result = json.loads(raw.splitlines()[-1])
        self.assertEqual(result["status"], "interrupted")
        self.assertIsNone(result["run_id"])
        self.assertIsNone(result["pending_human"])

    def test_interrupt_paused_run_drops_it_and_unknown_ids_are_idempotent(self):
        with mock.patch.object(serve, "build_executor", self.fake_build):
            _, _, raw = self.post("/run/execute", {"graph": snapshot(), "input": "hi"})
            run_id = json.loads(raw.splitlines()[-1])["run_id"]
            self.assertTrue(run_id)
            status, _, raw = self.post("/run/interrupt", {"run_id": run_id})
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(raw), {"ok": True, "interrupted": "paused"})
            status, _, _ = self.post(
                "/run/resume", {"run_id": run_id, "action": "approve", "notes": ""}
            )
            self.assertEqual(status, 404)
            status, _, raw = self.post(
                "/run/interrupt", {"client_id": "missing-client", "run_id": "missing-run"}
            )
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(raw), {"ok": True, "interrupted": None})

    def test_interrupt_validates_ids(self):
        status, _, raw = self.post("/run/interrupt", {})
        self.assertEqual(status, 400)
        self.assertIn("client_id or run_id", raw)
        status, _, raw = self.post("/run/interrupt", {"client_id": "bad id!"})
        self.assertEqual(status, 400)
        self.assertIn("client_id", raw)
        with mock.patch.object(serve, "build_executor", self.fake_build):
            status, _, _ = self.post(
                "/run/execute", {"graph": snapshot(), "input": "hi", "client_id": "bad id!"}
            )
            self.assertEqual(status, 400)

    def test_resume_survives_server_restart(self):
        with mock.patch.object(serve, "build_executor", self.fake_build):
            _, _, raw = self.post("/run/execute", {"graph": snapshot(), "input": "hi"})
            run_id = json.loads(raw.splitlines()[-1])["run_id"]
            self.assertTrue(run_id)

            # Replace the store the way a restarted process would: same disk,
            # empty memory, rebuilt by the resume route from the snapshot.
            restarted = RunStore(
                path=self._active_dir.name,
                rebuild=lambda graph: serve.build_executor(graph, serve.OLLAMA)[0],
            )
            previous = serve._active_runs
            self.addCleanup(setattr, serve, "_active_runs", previous)
            serve._active_runs = restarted
            status, _, raw = self.post(
                "/run/resume", {"run_id": run_id, "action": "approve", "notes": "after restart"}
            )
            self.assertEqual(status, 200)
            result = json.loads(raw.splitlines()[-1])
            self.assertEqual(result["status"], "completed")
            self.assertIn("after restart", raw)


class GroundingTest(unittest.TestCase):
    """LLM/Agent read-purpose file attachments: local grounding, env-resolved."""

    def _prepared(self, files):
        graph = snapshot()
        graph["nodes"][1]["config"]["files"] = files
        return prepare_graph(graph)

    def test_read_purpose_injects_file_and_reports_reference_not_content(self):
        with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False) as handle:
            handle.write("GOALMARKER-7391 financial independence by 45\n")
            path = handle.name
        saved_root = executor._WORKSPACE_ROOT
        executor._WORKSPACE_ROOT = Path(path).parent.resolve()
        self.addCleanup(setattr, executor, "_WORKSPACE_ROOT", saved_root)
        capture = {}

        class CaptureChat(StubModel):
            def chat(self, model, messages, **kwargs):
                capture["messages"] = messages
                return {"message": {"role": "assistant", "content": "grounded picture"}}

        try:
            os.environ["AGS_GROUNDING_TEST_FILE"] = path
            run = GraphRun(
                GraphExecutor(
                    self._prepared(
                        [{"name": "Goals", "path": "$AGS_GROUNDING_TEST_FILE", "purpose": "read"}]
                    )["graph"],
                    CaptureChat(),
                ),
                "what is possible",
            ).run()
        finally:
            os.environ.pop("AGS_GROUNDING_TEST_FILE", None)
        self.assertIn(run.status, ("waiting_human",))
        system_text = "\n".join(
            str(m.get("content", "")) for m in capture["messages"] if m.get("role") == "system"
        )
        self.assertIn("GOALMARKER-7391", system_text)
        # Artifact hygiene: the file content rides the prompt only; the run
        # state and outputs must not gain a copy of it.
        state_text = "\n".join(str(m.get("content", "")) for m in run.state["messages"])
        self.assertNotIn("GOALMARKER-7391", state_text)
        grounded_ref = next(
            (e.get("output", {}).get("grounded") for e in run.events
             if e.get("node_id") == "llm" and isinstance(e.get("output"), dict)),
            None,
        )
        self.assertTrue(grounded_ref and grounded_ref.get(path) == len(
            open(path, encoding="utf-8").read()
        ))

    def test_unresolved_and_nonread_paths_warn_and_continue_ungrounded(self):
        capture = {}

        class CaptureChat(StubModel):
            def chat(self, model, messages, **kwargs):
                capture["messages"] = messages
                return {"message": {"role": "assistant", "content": "picture without grounding"}}

        os.environ.pop("AGS_TEST_UNSET_VAR", None)
        run = GraphRun(
            GraphExecutor(
                self._prepared(
                    [
                        {"name": "Extra", "path": "/tmp/never-read.txt", "purpose": "reference"},
                        {"name": "Goals", "path": "$AGS_TEST_UNSET_VAR", "purpose": "read"},
                    ]
                )["graph"],
                CaptureChat(),
            ),
            "what is possible",
        ).run()
        self.assertIn(run.status, ("waiting_human",))
        outputs = [
            e.get("output", {})
            for e in run.events
            if e.get("node_id") == "llm" and isinstance(e.get("output"), dict)
        ]
        warns = [w for out in outputs for w in out.get("grounding_warnings", [])]
        self.assertTrue(any("AGS_TEST_UNSET_VAR" in w for w in warns))
        self.assertTrue(any("not executed" in w for w in warns))
        self.assertFalse(any(out.get("grounded") for out in outputs))
        system_text = "\n".join(
            str(m.get("content", "")) for m in capture["messages"] if m.get("role") == "system"
        )
        self.assertNotIn("AGS_TEST_UNSET_VAR", system_text)


if __name__ == "__main__":
    unittest.main()
