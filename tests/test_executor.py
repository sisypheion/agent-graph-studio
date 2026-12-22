import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from server.executor import (
    GraphValidationError,
    GraphExecutor,
    HttpRequestTool,
    OllamaClient,
)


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


if __name__ == "__main__":
    unittest.main()
