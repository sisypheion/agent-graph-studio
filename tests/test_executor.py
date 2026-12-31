import json
import threading
import unittest
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from server.executor import (
    GraphValidationError,
    GraphExecutor,
    HttpRequestTool,
    OllamaClient,
)
from server import executor


def vertical_slice_graph():
    return {
        "name": "vertical-slice",
        "schema": [
            {"key": "messages", "type": "messages", "reducer": "add_messages"},
            {"key": "category", "type": "str", "reducer": None},
            {"key": "review_notes", "type": "str", "reducer": None},
        ],
        "nodes": [
            {
                "id": "start",
                "type": "start",
                "config": {"title": "Start", "inputs": "messages", "writes": []},
            },
            {
                "id": "classify",
                "type": "decider",
                "config": {
                    "title": "Classifier",
                    "model": "local-test",
                    "question": "Classify the request.",
                    "labels": ["billing", "technical"],
                    "minConfidence": 0.5,
                    "writes": ["category"],
                },
            },
            {
                "id": "route",
                "type": "router",
                "config": {
                    "title": "Route",
                    "routes": [
                        {
                            "id": "billing",
                            "label": "billing",
                            "expr": "category == 'billing'",
                        },
                        {"id": "else", "label": "else", "expr": "True"},
                    ],
                    "writes": [],
                },
            },
            {
                "id": "agent",
                "type": "agent",
                "config": {
                    "title": "Agent",
                    "model": "local-test",
                    "tools": ["http_request"],
                    "maxIterations": 3,
                    "writes": ["messages"],
                },
            },
            {
                "id": "review",
                "type": "human",
                "config": {
                    "title": "Review",
                    "prompt": "Approve the result?",
                    "actions": ["approve", "edit", "reject"],
                    "writes": ["review_notes"],
                },
            },
            {
                "id": "end",
                "type": "end",
                "config": {"title": "End", "output": "messages[-1]", "writes": []},
            },
        ],
        "edges": [
            {"from": "start", "to": "classify", "kind": "flow"},
            {"from": "classify", "to": "route", "kind": "flow"},
            {
                "from": "route",
                "to": "agent",
                "fromPort": "billing",
                "kind": "flow",
            },
            {
                "from": "route",
                "to": "end",
                "fromPort": "else",
                "kind": "flow",
            },
            {"from": "agent", "to": "review", "kind": "flow"},
            {"from": "review", "to": "end", "kind": "flow"},
        ],
    }


class StubModel:
    def __init__(self, choice="billing"):
        self.choice = choice

    def systemone(self, *args, **kwargs):
        self.state = args[1]
        return {
            "answers": {
                "decision": {
                    "type": "choice",
                    "choice": self.choice,
                    "confidence": 0.95,
                    "probabilities": {self.choice: 0.95},
                }
            }
        }

    def chat(self, *args, **kwargs):
        return {"message": {"role": "assistant", "content": "done"}}


class RecordingChatModel(StubModel):
    def __init__(self):
        super().__init__()
        self.calls = []

    def chat(self, model, messages, **kwargs):
        self.calls.append([dict(message) for message in messages])
        return {"message": {"role": "assistant", "content": f"answer {len(self.calls)}"}}


class AttachmentPathPolicyTest(unittest.TestCase):
    """Attachment paths (read and write) must resolve inside the workspace."""

    def setUp(self):
        import tempfile

        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name).resolve()
        self._saved_workspace_root = executor._WORKSPACE_ROOT
        executor._WORKSPACE_ROOT = self.root
        self.addCleanup(setattr, executor, "_WORKSPACE_ROOT", self._saved_workspace_root)

    def node(self, files):
        return {
            "id": "note-taker",
            "type": "llm",
            "config": {"title": "Note Taker", "files": files},
        }

    def test_relative_path_inside_workspace_writes(self):
        target = "data/agents/demo/notes.md"
        written, refused = executor._write_output_files(
            self.node([{"path": target, "purpose": "write"}]), "body"
        )
        self.assertEqual(written, [target])
        self.assertEqual(refused, [])
        self.assertIn("Note Taker", (self.root / target).read_text(encoding="utf-8"))

    def test_parent_escape_is_refused_and_reported(self):
        written, refused = executor._write_output_files(
            self.node([{"path": "../escape.md", "purpose": "write"}]), "body"
        )
        self.assertEqual(written, [])
        self.assertEqual(refused, ["../escape.md: outside the workspace"])
        self.assertFalse((self.root.parent / "escape.md").exists())

    def test_absolute_and_home_paths_are_refused(self):
        for raw in ("/etc/hostname", "~/escape.md"):
            with self.subTest(path=raw):
                written, refused = executor._write_output_files(
                    self.node([{"path": raw, "purpose": "write"}]), "body"
                )
                self.assertEqual(written, [])
                self.assertEqual(len(refused), 1)
                self.assertIn("outside the workspace", refused[0])

    def test_refusal_surfaces_in_run_output(self):
        graph = {
            "name": "write-refusal",
            "schema": [
                {"key": "messages", "type": "messages", "reducer": "add_messages"},
            ],
            "nodes": [
                {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
                {
                    "id": "researcher",
                    "type": "llm",
                    "config": {
                        "title": "Portfolio Researcher",
                        "model": "local-test",
                        "system": "Research system.",
                        "writes": ["messages"],
                        "files": [{"path": "../escape.md", "name": "notes", "purpose": "write"}],
                    },
                },
                {"id": "end", "type": "end", "config": {"title": "End", "writes": []}},
            ],
            "edges": [
                {"from": "start", "to": "researcher", "kind": "flow"},
                {"from": "researcher", "to": "end", "kind": "flow"},
            ],
        }
        model = RecordingChatModel(contents=("note body",))
        run = GraphExecutor(graph, model).run("go")
        self.assertEqual(run.status, "completed")
        researcher = next(
            e for e in run.events
            if e["node_id"] == "researcher" and e.get("status") == "done"
        )
        self.assertNotIn("written_files", researcher["output"])
        self.assertEqual(
            researcher["output"]["write_refused"],
            ["../escape.md: outside the workspace"],
        )

    def test_grounding_read_outside_workspace_warns_and_skips(self):
        outside = str(self.root.parent / "briefs.md")
        blocks, refs, warns = executor._grounding_blocks(
            self.node([{"path": outside, "name": "brief", "purpose": "read"}])
        )
        self.assertEqual(blocks, [])
        self.assertEqual(refs, {})
        self.assertEqual(len(warns), 1)
        self.assertIn("outside the workspace", warns[0])

    def test_grounding_read_inside_workspace_reads(self):
        brief = self.root / "data" / "brief.md"
        brief.parent.mkdir(parents=True, exist_ok=True)
        brief.write_text("brief body", encoding="utf-8")
        blocks, refs, warns = executor._grounding_blocks(
            self.node([{"path": str(brief), "name": "brief", "purpose": "read"}])
        )
        self.assertIn("brief body", blocks[0])
        self.assertEqual(warns, [])
class ExecutorTest(unittest.TestCase):
    def test_real_http_adapters_and_human_approval(self):
        chat_requests = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def reply(self, value):
                raw = json.dumps(value).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                payload = json.loads(self.rfile.read(length))
                if self.path == "/v1/systemone":
                    self.reply(
                        {
                            "answers": {
                                "decision": {
                                    "type": "choice",
                                    "choice": "billing",
                                    "confidence": 0.95,
                                    "probabilities": {"billing": 0.95},
                                }
                            }
                        }
                    )
                    return
                if self.path == "/api/chat":
                    chat_requests.append(payload)
                    if len(chat_requests) == 1:
                        url = f"http://127.0.0.1:{self.server.server_port}/tool"
                        self.reply(
                            {
                                "message": {
                                    "role": "assistant",
                                    "content": "",
                                    "tool_calls": [
                                        {
                                            "function": {
                                                "name": "http_request",
                                                "arguments": {"url": url},
                                            }
                                        }
                                    ],
                                }
                            }
                        )
                    else:
                        self.reply(
                            {
                                "message": {
                                    "role": "assistant",
                                    "content": "Billing refund found.",
                                }
                            }
                        )
                    return
                self.send_error(404)

            def do_GET(self):
                if self.path == "/tool":
                    self.reply({"title": "Refund policy", "snippet": "Duplicate charges are refunded."})
                else:
                    self.send_error(404)

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.daemon_threads = True
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base_url = f"http://127.0.0.1:{server.server_port}"
            model = OllamaClient(base_url=base_url, timeout=5)
            tool = HttpRequestTool(allowed_hosts=("127.0.0.1",), timeout=5)
            run = GraphExecutor(
                vertical_slice_graph(), model, {"http_request": tool}
            ).run("I was charged twice")

            self.assertEqual(run.status, "waiting_human")
            self.assertEqual(run.pending_human, "review")
            self.assertEqual(run.state["category"], "billing")
            self.assertEqual(len(chat_requests), 2)
            self.assertTrue(all(req.get("think") is False for req in chat_requests))
            self.assertEqual(
                [event["node_id"] for event in run.events if event["status"] == "done"],
                ["start", "classify", "route", "agent"],
            )

            run.resume("approve", "looks right")
            self.assertEqual(run.status, "completed")
            self.assertEqual(run.state["review_notes"], "looks right")
            self.assertEqual(run.result["messages"][-1]["content"], "Billing refund found.")
            self.assertEqual(run.events[-1]["node_id"], "end")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)

    def test_second_llm_node_ends_with_a_user_turn(self):
        graph = {
            "name": "two-llm",
            "schema": [{"key": "messages", "type": "messages", "reducer": "add_messages"}],
            "nodes": [
                {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
                {
                    "id": "first",
                    "type": "llm",
                    "config": {
                        "title": "First",
                        "model": "local-test",
                        "system": "First step.",
                        "writes": ["messages"],
                    },
                },
                {
                    "id": "second",
                    "type": "llm",
                    "config": {
                        "title": "Second",
                        "model": "local-test",
                        "system": "Second step.",
                        "writes": ["messages"],
                    },
                },
                {"id": "end", "type": "end", "config": {"title": "End", "writes": []}},
            ],
            "edges": [
                {"from": "start", "to": "first", "kind": "flow"},
                {"from": "first", "to": "second", "kind": "flow"},
                {"from": "second", "to": "end", "kind": "flow"},
            ],
        }
        model = RecordingChatModel()
        run = GraphExecutor(graph, model).run("Proposal for review")
        self.assertEqual(run.status, "completed")
        self.assertEqual(run.result["messages"][-1]["content"], "answer 2")
        self.assertEqual([m["role"] for m in model.calls[0]], ["system", "user"])
        self.assertEqual(
            [m["role"] for m in model.calls[1]],
            ["system", "user", "assistant", "user"],
        )
        self.assertEqual(model.calls[1][2]["content"], "answer 1")
        self.assertIn("Continue", model.calls[1][-1]["content"])

    def test_human_rejection_stops_before_end(self):
        graph = vertical_slice_graph()
        graph["nodes"][3]["config"]["tools"] = []
        model = StubModel()
        run = GraphExecutor(graph, model).run("billing question")
        self.assertEqual(run.status, "waiting_human")
        self.assertEqual(model.state, "billing question")

        run.resume("reject", "not correct")
        self.assertEqual(run.status, "rejected")
        self.assertIsNone(run.pending_human)
        self.assertFalse(any(event["node_id"] == "end" for event in run.events))

    def test_technical_route_skips_agent_and_review(self):
        graph = vertical_slice_graph()
        graph["nodes"][3]["config"]["tools"] = []
        run = GraphExecutor(graph, StubModel(choice="technical")).run("help with code")
        self.assertEqual(run.status, "completed")
        self.assertIsNone(run.pending_human)
        self.assertFalse(any(event["node_id"] == "agent" for event in run.events))

    def test_fan_out_runs_every_branch_and_combines_end_output(self):
        labels = ["FIRE Critic", "Risk Critic", "Tax Critic"]
        graph = {
            "name": "overview-test",
            "schema": [{"key": "messages", "type": "messages", "reducer": "add_messages"}],
            "nodes": [
                {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
                *[
                    {
                        "id": f"agent-{index}",
                        "type": "llm",
                        "config": {
                            "title": label,
                            "model": "local-test",
                            "system": f"You are {label}.",
                            "writes": ["messages"],
                        },
                    }
                    for index, label in enumerate(labels)
                ],
                {"id": "end", "type": "end", "config": {"title": "End", "writes": []}},
            ],
            "edges": [
                {"from": "start", "to": f"agent-{index}", "kind": "flow"}
                for index in range(len(labels))
            ]
            + [
                {"from": f"agent-{index}", "to": "end", "kind": "flow"}
                for index in range(len(labels))
            ],
        }

        class BranchModel(StubModel):
            def __init__(self):
                super().__init__()
                self.calls = []

            def chat(self, model, messages, **kwargs):
                self.calls.append([dict(message) for message in messages])
                joined = " ".join(message["content"] for message in messages)
                label = next(label for label in labels if label in joined)
                return {"message": {"role": "assistant", "content": f"{label} response"}}

        model = BranchModel()
        run = GraphExecutor(graph, model).run("Assess the portfolio")
        self.assertEqual(run.status, "completed")
        self.assertEqual(len(model.calls), len(labels))
        for call in model.calls:
            self.assertEqual([message["role"] for message in call], ["system", "user"])
            self.assertEqual(call[-1]["content"], "Assess the portfolio")
        end_events = [
            event for event in run.events if event["node_id"] == "end" and event["status"] == "done"
        ]
        self.assertEqual(len(end_events), 1)
        expected = "\n\n".join(
            f"{label}:\n\n{label} response" for label in labels
        )
        self.assertEqual(end_events[0]["output"]["output"], expected)
        self.assertEqual(
            [message["content"] for message in run.result["messages"]],
            ["Assess the portfolio", *[f"{label} response" for label in labels]],
        )

    def test_fan_out_receives_prior_overview_history(self):
        graph = {
            "name": "overview-history-test",
            "schema": [{"key": "messages", "type": "messages", "reducer": "add_messages"}],
            "nodes": [
                {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
                {
                    "id": "agent-a",
                    "type": "llm",
                    "config": {
                        "title": "Agent A",
                        "model": "local-test",
                        "system": "You are Agent A.",
                        "writes": ["messages"],
                    },
                },
                {
                    "id": "agent-b",
                    "type": "llm",
                    "config": {
                        "title": "Agent B",
                        "model": "local-test",
                        "system": "You are Agent B.",
                        "writes": ["messages"],
                    },
                },
                {"id": "end", "type": "end", "config": {"title": "End", "writes": []}},
            ],
            "edges": [
                {"from": "start", "to": "agent-a", "kind": "flow"},
                {"from": "start", "to": "agent-b", "kind": "flow"},
                {"from": "agent-a", "to": "end", "kind": "flow"},
                {"from": "agent-b", "to": "end", "kind": "flow"},
            ],
        }
        history = [
            {"role": "user", "content": "Earlier question"},
            {"role": "assistant", "content": "Earlier overview answer"},
            {"role": "user", "content": "Follow-up question"},
        ]
        model = RecordingChatModel()
        run = GraphExecutor(graph, model).run({"messages": history})
        self.assertEqual(run.status, "completed")
        self.assertEqual(len(model.calls), 2)
        for call in model.calls:
            self.assertEqual(
                [message["role"] for message in call],
                ["system", "user", "assistant", "user"],
            )
            self.assertEqual(
                [message["content"] for message in call[1:]],
                ["Earlier question", "Earlier overview answer", "Follow-up question"],
            )
        self.assertEqual(
            [message["content"] for message in run.result["messages"]],
            [
                "Earlier question",
                "Earlier overview answer",
                "Follow-up question",
                "answer 1",
                "answer 2",
            ],
        )

    def test_llm_reports_truncation_from_done_reason(self):
        class TruncatedModel(StubModel):
            def chat(self, *args, **kwargs):
                return {
                    "message": {"role": "assistant", "content": "cut"},
                    "done_reason": "length",
                }

        graph = {
            "name": "truncation",
            "schema": [{"key": "messages", "type": "messages", "reducer": "add_messages"}],
            "nodes": [
                {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
                {
                    "id": "draft",
                    "type": "llm",
                    "config": {
                        "title": "Draft",
                        "model": "local-test",
                        "maxTokens": 2,
                        "writes": ["messages"],
                    },
                },
                {"id": "end", "type": "end", "config": {"title": "End", "writes": []}},
            ],
            "edges": [
                {"from": "start", "to": "draft", "kind": "flow"},
                {"from": "draft", "to": "end", "kind": "flow"},
            ],
        }

        def draft_done(run):
            return next(
                event for event in run.events
                if event["node_id"] == "draft" and event["status"] == "done"
            )

        truncated = GraphExecutor(graph, TruncatedModel()).run("hi")
        self.assertEqual(truncated.status, "completed")
        self.assertTrue(draft_done(truncated)["output"].get("truncated"))
        normal = GraphExecutor(graph, StubModel()).run("hi")
        self.assertNotIn("truncated", draft_done(normal)["output"])

    def test_validation_errors_are_refused_before_execution(self):
        with self.assertRaises(GraphValidationError):
            GraphExecutor({"name": "bad", "schema": [], "nodes": [], "edges": []}, StubModel())

    def test_http_tool_refuses_unapproved_hosts_without_fetching(self):
        with self.assertRaises(ValueError):
            HttpRequestTool()({"url": "https://example.com/"})

    def test_graph_declared_allowed_hosts_build_the_tool(self):
        graph = vertical_slice_graph()
        graph["nodes"][3]["config"]["allowedHosts"] = ["api.github.com"]
        executor = GraphExecutor(graph, StubModel())
        tool = executor.tools["http_request"]
        self.assertIsInstance(tool, HttpRequestTool)
        self.assertEqual(tool.allowed_hosts, frozenset({"api.github.com"}))
        with self.assertRaises(ValueError):
            tool({"url": "https://example.com/"})

    def test_graph_without_allowed_hosts_keeps_loopback_default(self):
        graph = vertical_slice_graph()
        executor = GraphExecutor(graph, StubModel())
        tool = executor.tools["http_request"]
        self.assertIsInstance(tool, HttpRequestTool)
        self.assertEqual(
            tool.allowed_hosts,
            frozenset({"127.0.0.1", "localhost", "::1"}),
        )
        with self.assertRaises(ValueError):
            tool({"url": "https://example.com/"})

    def test_injected_tools_win_over_graph_declared_hosts(self):
        graph = vertical_slice_graph()
        graph["nodes"][3]["config"]["allowedHosts"] = ["api.github.com"]
        sentinel = HttpRequestTool(allowed_hosts=("127.0.0.1",))
        executor = GraphExecutor(graph, StubModel(), {"http_request": sentinel})
        self.assertIs(executor.tools["http_request"], sentinel)

    def test_malformed_allowed_hosts_are_rejected_before_execution(self):
        graph = vertical_slice_graph()
        graph["nodes"][3]["config"]["allowedHosts"] = "api.github.com"
        with self.assertRaises(GraphValidationError):
            GraphExecutor(graph, StubModel())


class RecordingChatModel(StubModel):
    """StubModel subclass recording every chat call for prompt assertions."""

    def __init__(self, contents=("answer 1", "answer 2")):
        super().__init__()
        self.calls = []
        self.contents = list(contents)

    def chat(self, model, messages, **kwargs):
        self.calls.append([dict(message) for message in messages])
        if len(self.calls) > len(self.contents):
            raise AssertionError("unplanned model call")
        return {"message": {"role": "assistant", "content": self.contents[len(self.calls) - 1]}}


class ToolCallingModel:
    """Scripted chat model: 'TOOLCALL' emits one tool call, a string answers."""

    _DEFAULT_LAST = "Portfolio drift is 3.2pp against targets."

    def __init__(self, script=None, tool_name="probe", tool_args=None):
        self.calls = []
        self.tool_name = tool_name
        self.tool_args = tool_args or {"q": "weights"}
        self.script = list(script) if script else ["TOOLCALL", self._DEFAULT_LAST]

    def chat(self, model, messages, tools=None, **kwargs):
        self.calls.append([dict(message) for message in messages])
        step = self.script[min(len(self.calls), len(self.script)) - 1]
        if step == "TOOLCALL":
            return {
                "message": {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [
                        {"function": {"name": self.tool_name, "arguments": self.tool_args}}
                    ],
                }
            }
        return {"message": {"role": "assistant", "content": step}}


class FakeTool:
    description = "probe"
    schema = {"type": "object", "properties": {"q": {"type": "string"}}}

    def __call__(self, arguments):
        return {"drift": "3.2pp"}


class ExecutorAgentModeTest(unittest.TestCase):
    def test_context_keys_replace_the_shared_thread(self):
        graph = {
            "name": "context-keys",
            "schema": [
                {"key": "messages", "type": "messages", "reducer": "add_messages"},
                {"key": "quant", "type": "str"},
            ],
            "nodes": [
                {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
                {
                    "id": "quantiser",
                    "type": "llm",
                    "config": {
                        "title": "Quant",
                        "model": "local-test",
                        "system": "Quant system.",
                        "writes": ["quant"],
                    },
                },
                {
                    "id": "director",
                    "type": "llm",
                    "config": {
                        "title": "Director",
                        "model": "local-test",
                        "system": "Director system.",
                        "contextKeys": ["quant"],
                        "writes": ["messages"],
                    },
                },
                {"id": "end", "type": "end", "config": {"title": "End", "writes": []}},
            ],
            "edges": [
                {"from": "start", "to": "quantiser", "kind": "flow"},
                {"from": "quantiser", "to": "director", "kind": "flow"},
                {"from": "director", "to": "end", "kind": "flow"},
            ],
        }
        model = RecordingChatModel()
        run = GraphExecutor(graph, model).run("Check the drift")
        self.assertEqual(run.status, "completed")
        self.assertEqual(run.result["messages"][-1]["content"], "answer 2")
        # The director's prompt carries the labeled block, not the raw thread.
        self.assertEqual([m["role"] for m in model.calls[1]], ["system", "user"])
        user = model.calls[1][-1]
        self.assertIn("=== quant ===", user["content"])
        self.assertIn("answer 1", user["content"])
        self.assertNotIn("Check the drift", user["content"])
        # The quantiser's prompt is the ordinary thread (system + user input).
        self.assertEqual([m["role"] for m in model.calls[0]], ["system", "user"])
        self.assertEqual(model.calls[0][-1]["content"], "Check the drift")

    def test_llm_node_with_declared_tools_runs_the_tool_loop(self):
        graph = {
            "name": "llm-with-tools",
            "schema": [
                {"key": "messages", "type": "messages", "reducer": "add_messages"},
                {"key": "report", "type": "str"},
            ],
            "nodes": [
                {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
                {
                    "id": "researcher",
                    "type": "llm",
                    "config": {
                        "title": "Researcher",
                        "model": "local-test",
                        "system": "Research system.",
                        "tools": ["probe"],
                        "maxIterations": 3,
                        "writes": ["report"],
                    },
                },
                {"id": "end", "type": "end", "config": {"title": "End", "writes": []}},
            ],
            "edges": [
                {"from": "start", "to": "researcher", "kind": "flow"},
                {"from": "researcher", "to": "end", "kind": "flow"},
            ],
        }
        model = ToolCallingModel()
        run = GraphExecutor(graph, model, {"probe": FakeTool()}).run("Read the drift")
        self.assertEqual(run.status, "completed")
        self.assertEqual(run.result["report"], "Portfolio drift is 3.2pp against targets.")
        self.assertEqual(len(model.calls), 2, "loop: tool call, then final content")
        tool_turns = [m for m in model.calls[1] if m.get("role") == "tool"]
        self.assertTrue(
            tool_turns and "3.2pp" in tool_turns[0]["content"],
            "the tool result must reach the follow-up call",
        )
        # Tool chatter stays out of the shared thread: report is the only write.
        shared = [m.get("content") for m in run.state["messages"] if isinstance(m, dict)]
        self.assertEqual(shared, ["Read the drift"])

    def test_declared_missing_tool_answers_unavailable_instead_of_failing(self):
        graph = {
            "name": "llm-ghost-tool",
            "schema": [{"key": "messages", "type": "messages", "reducer": "add_messages"}],
            "nodes": [
                {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
                {
                    "id": "researcher",
                    "type": "llm",
                    "config": {
                        "title": "Researcher",
                        "model": "local-test",
                        "system": "Research system.",
                        "tools": ["probe", "ghost"],
                        "maxIterations": 3,
                        "writes": ["messages"],
                    },
                },
                {"id": "end", "type": "end", "config": {"title": "End", "writes": []}},
            ],
            "edges": [
                {"from": "start", "to": "researcher", "kind": "flow"},
                {"from": "researcher", "to": "end", "kind": "flow"},
            ],
        }
        model = ToolCallingModel(tool_name="ghost")
        run = GraphExecutor(graph, model, {"probe": FakeTool()}).run("Read the drift")
        self.assertEqual(run.status, "completed")
        self.assertEqual(run.result["messages"][-1]["content"], "Portfolio drift is 3.2pp against targets.")
        tool_turns = [m for m in model.calls[1] if m.get("role") == "tool"]
        self.assertTrue(
            tool_turns and "unavailable in this runtime" in tool_turns[0]["content"],
            "the unavailable tool must answer, not abort the run",
        )

    def test_write_purpose_attachment_appends_stamped_content(self):
        import os
        import tempfile

        graph = {
            "name": "writes-file",
            "schema": [{"key": "messages", "type": "messages", "reducer": "add_messages"}],
            "nodes": [
                {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
                {
                    "id": "researcher",
                    "type": "llm",
                    "config": {
                        "title": "Portfolio Researcher",
                        "model": "local-test",
                        "system": "Research system.",
                        "writes": ["messages"],
                        "files": [],
                    },
                },
                {"id": "end", "type": "end", "config": {"title": "End", "writes": []}},
            ],
            "edges": [
                {"from": "start", "to": "researcher", "kind": "flow"},
                {"from": "researcher", "to": "end", "kind": "flow"},
            ],
        }
        with tempfile.TemporaryDirectory() as tmp:
            self._saved_workspace_root = executor._WORKSPACE_ROOT
            executor._WORKSPACE_ROOT = Path(tmp).resolve()
            self.addCleanup(
                setattr, executor, "_WORKSPACE_ROOT", self._saved_workspace_root
            )
            path = os.path.join(tmp, "agents", "notes.md")
            graph["nodes"][1]["config"]["files"] = [
                {"path": path, "name": "notes", "purpose": "write"}
            ]
            model = RecordingChatModel(contents=("note body",))
            run = GraphExecutor(graph, model).run("go")
            self.assertEqual(run.status, "completed")
            self.assertEqual(run.result["messages"][-1]["content"], "note body")
            researcher = next(
                e for e in run.events
                if e["node_id"] == "researcher" and e.get("status") == "done"
            )
            self.assertEqual(researcher["output"]["written_files"], [path])
            self.assertEqual(researcher["output"]["content"], "note body")
            with open(path, encoding="utf-8") as fh:
                text = fh.read()
            self.assertIn("## ", text)
            self.assertIn("Portfolio Researcher", text)
            self.assertIn("note body", text)

    def test_director_dispatch_runs_member_and_respects_budget(self):
        graph = {
            "name": "director-dispatch",
            "schema": [
                {"key": "messages", "type": "messages", "reducer": "add_messages"},
                {"key": "risk-verdict", "type": "str"},
            ],
            "nodes": [
                {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
                {
                    "id": "dept-risk",
                    "type": "llm",
                    "config": {
                        "title": "Risk Critic",
                        "model": "local-test",
                        "system": "Risk system.",
                        "writes": ["risk-verdict"],
                    },
                },
                {
                    "id": "director",
                    "type": "llm",
                    "config": {
                        "title": "Finance Director",
                        "model": "local-test",
                        "system": "Brief the owner.",
                        "writes": ["messages"],
                        "maxDispatches": 1,
                        "dispatches": [
                            {"agent": "risk", "node": "dept-risk", "tool": "ask_risk"}
                        ],
                    },
                },
                {"id": "end", "type": "end", "config": {"title": "End", "writes": []}},
            ],
            "edges": [
                {"from": "start", "to": "director", "kind": "flow"},
                {"from": "director", "to": "end", "kind": "flow"},
            ],
        }
        model = ToolCallingModel(
            script=[
                "TOOLCALL",
                "QQQ 27.8% confirmed by the risk critic.",
                "TOOLCALL",
                "Brief: drawdown inside budget.",
            ],
            tool_name="ask_risk",
            tool_args={"question": "confirm today's QQQ weight"},
        )
        run = GraphExecutor(graph, model).run("What drifted today?")
        self.assertEqual(run.status, "completed")

        # The member ran as a dispatch, never as a parent node.
        self.assertFalse(any(e["node_id"] == "dept-risk" for e in run.events))
        self.assertNotIn("risk-verdict", run.result)

        kinds = [(e["status"], e["output"]) for e in run.events if e["status"].startswith("dispatch")]
        self.assertIn(
            ("dispatch", {"agent": "risk", "node": "dept-risk", "question": "confirm today's QQQ weight"}),
            kinds,
        )
        done = [o for s, o in kinds if s == "dispatch_done"]
        self.assertEqual(len(done), 1)
        self.assertEqual(done[0]["agent"], "risk")
        self.assertEqual(done[0]["chars"], len("QQQ 27.8% confirmed by the risk critic."))

        # Call 2 is the dispatched member asking fresh with just the question.
        dispatched = model.calls[1]
        self.assertEqual(
            [m["content"] for m in dispatched if m.get("role") == "user"],
            ["confirm today's QQQ weight"],
        )

        # The sub answer reached the director's conversation...
        director_call3 = model.calls[2]
        tool_turns = [m for m in director_call3 if m.get("role") == "tool"]
        self.assertTrue(any("QQQ 27.8%" in m["content"] for m in tool_turns))
        # ...and the second ask hit the budget instead of running the member again:
        # the budget-exhausted note is the newest tool answer in the conversation.
        second_call_tool_turns = [m for m in model.calls[3] if m.get("role") == "tool"]
        self.assertEqual(len(second_call_tool_turns), 2)
        self.assertIn("Dispatch budget exhausted", second_call_tool_turns[-1]["content"])
        self.assertIn("QQQ 27.8%", second_call_tool_turns[0]["content"])
        self.assertEqual(len(model.calls), 4)

    def test_dispatch_without_budget_degrades_to_plain_llm(self):
        graph = {
            "name": "director-no-budget",
            "schema": [{"key": "messages", "type": "messages", "reducer": "add_messages"}],
            "nodes": [
                {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
                {
                    "id": "director",
                    "type": "llm",
                    "config": {
                        "title": "Finance Director",
                        "model": "local-test",
                        "system": "Brief the owner.",
                        "writes": ["messages"],
                        "dispatches": [{"agent": "risk", "node": "dept-risk", "tool": "ask_risk"}],
                        # maxDispatches unset -> 0 -> no dispatch tools.
                    },
                },
                {"id": "end", "type": "end", "config": {"title": "End", "writes": []}},
            ],
            "edges": [
                {"from": "start", "to": "director", "kind": "flow"},
                {"from": "director", "to": "end", "kind": "flow"},
            ],
        }
        model = RecordingChatModel(contents=("plain brief",))
        run = GraphExecutor(graph, model).run("hi")
        self.assertEqual(run.status, "completed")
        self.assertEqual(run.result["messages"][-1]["content"], "plain brief")
        self.assertEqual(len(model.calls), 1)


if __name__ == "__main__":
    unittest.main()
