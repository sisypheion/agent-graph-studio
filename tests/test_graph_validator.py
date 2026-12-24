from __future__ import annotations

import copy
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from server.graph_validator import main, validate_graph


FIXTURE = ROOT / "tests" / "fixtures" / "graph-json-seed.json"


def load_fixture() -> dict:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def findings(issues: list[dict[str, str]], level: str, text: str) -> list[dict[str, str]]:
    return [issue for issue in issues if issue["level"] == level and text in issue["text"]]


class GraphValidatorTests(unittest.TestCase):
    def test_canonical_export_has_no_findings(self) -> None:
        self.assertEqual(validate_graph(load_fixture()), [])

    def test_undeclared_write_is_a_warning(self) -> None:
        graph = load_fixture()
        graph["nodes"][1]["config"]["writes"].append("ghost_channel")
        issues = validate_graph(graph)
        matches = findings(issues, "warn", "ghost_channel")
        self.assertEqual(len(matches), 1)
        self.assertEqual(matches[0]["path"], "nodes[1].config.writes[2]")

    def test_duplicate_nodes_and_unknown_edge_targets_are_errors(self) -> None:
        graph = load_fixture()
        graph["nodes"].append(copy.deepcopy(graph["nodes"][0]))
        graph["edges"][0]["to"] = "missing-node"
        issues = validate_graph(graph)
        self.assertTrue(findings(issues, "error", "duplicate node id"))
        self.assertTrue(any(issue["path"] == "edges[0].to" for issue in issues))

    def test_unconditional_cycle_is_an_error(self) -> None:
        graph = load_fixture()
        graph["edges"].append(
            {"id": "cycle", "from": "writer", "to": "intake", "fromPort": None, "kind": "flow"}
        )
        issues = validate_graph(graph)
        self.assertTrue(findings(issues, "error", "Cycle detected"))

    def test_conditional_router_cycle_is_a_warning(self) -> None:
        graph = load_fixture()
        graph["edges"].append(
            {
                "id": "loop",
                "from": "router",
                "to": "intake",
                "fromPort": "r_billing",
                "kind": "flow",
            }
        )
        issues = validate_graph(graph)
        self.assertTrue(findings(issues, "warn", "Conditional loop detected"))
        self.assertFalse(findings(issues, "error", "Cycle detected"))

    def test_gap_ask_router_loop_is_conditional(self) -> None:
        graph = load_fixture()
        graph["nodes"].extend(
            [
                {"id": "ask", "type": "ask", "config": {"title": "Ask", "writes": []}},
                {"id": "gap", "type": "gap", "config": {"title": "Gap", "writes": []}},
                {
                    "id": "gap_router",
                    "type": "router",
                    "config": {
                        "title": "Gap route",
                        "routes": [
                            {"id": "more", "label": "needs_more", "expr": "info_status == 'needs_more'"},
                            {"id": "ok", "label": "sufficient", "expr": "True"},
                        ],
                        "writes": [],
                    },
                },
            ]
        )
        graph["edges"].extend(
            [
                {"from": "writer", "to": "gap", "kind": "flow"},
                {"from": "gap", "to": "gap_router", "kind": "flow"},
                {"from": "gap_router", "to": "ask", "fromPort": "more", "kind": "flow"},
                {"from": "ask", "to": "gap", "kind": "flow"},
                {"from": "gap_router", "to": "end", "fromPort": "ok", "kind": "flow"},
            ]
        )
        issues = validate_graph(graph)
        self.assertTrue(findings(issues, "warn", "Conditional loop detected"))
        self.assertFalse(findings(issues, "error", "Cycle detected"))

    def test_external_template_binding_is_valid(self) -> None:
        graph = {
            "schema": [{"key": "messages", "type": "messages", "reducer": "add_messages"}],
            "nodes": [
                {"id": "start", "type": "start", "config": {"writes": []}},
                {"id": "file", "type": "file", "config": {"writes": []}},
                {"id": "end", "type": "end", "config": {"writes": []}},
            ],
            "edges": [
                {"from": "start", "to": "file", "kind": "flow"},
                {"from": "template-1", "to": "file", "kind": "resource", "label": "template"},
                {"from": "file", "to": "end", "kind": "flow"},
            ],
        }
        self.assertEqual(validate_graph(graph), [])

    def test_unknown_router_port_is_an_error(self) -> None:
        graph = load_fixture()
        graph["edges"].append(
            {"from": "router", "to": "billing_agent", "fromPort": "missing-route", "kind": "flow"}
        )
        issues = validate_graph(graph)
        self.assertTrue(findings(issues, "error", "unknown route port"))

    def test_template_binding_must_target_a_file_node(self) -> None:
        graph = load_fixture()
        graph["edges"].append(
            {"from": "external-template", "to": "writer", "kind": "resource", "label": "template"}
        )
        issues = validate_graph(graph)
        self.assertTrue(findings(issues, "error", "template bindings must target a file node"))

    def test_malformed_node_type_with_valid_start_is_safe(self) -> None:
        graph = load_fixture()
        graph["nodes"][1]["type"] = []
        issues = validate_graph(graph)
        self.assertTrue(any(issue["level"] == "error" for issue in issues))

    def test_malformed_json_types_return_findings_not_exceptions(self) -> None:
        graph = {
            "schema": [{"key": "bad", "type": [], "reducer": {}}],
            "nodes": [{"id": "node", "type": [], "config": {"writes": []}}],
            "edges": [{"from": "node", "to": "node", "kind": {}}],
        }
        issues = validate_graph(graph)
        self.assertTrue(any(issue["level"] == "error" for issue in issues))
        self.assertEqual(validate_graph([])[0]["path"], "graph")

    def test_cli_exit_codes_and_json_output(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            valid = root / "valid.json"
            valid.write_text(json.dumps(load_fixture()), encoding="utf-8")
            output = io.StringIO()
            with redirect_stdout(output):
                self.assertEqual(main(["--json", str(valid)]), 0)
            self.assertTrue(json.loads(output.getvalue())["ok"])

            invalid = root / "invalid.json"
            invalid.write_text(json.dumps({"nodes": [], "edges": [], "schema": []}), encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                self.assertEqual(main([str(invalid)]), 1)

            malformed = root / "malformed.json"
            malformed.write_text("{not json", encoding="utf-8")
            with redirect_stderr(io.StringIO()):
                self.assertEqual(main([str(malformed)]), 2)


if __name__ == "__main__":
    unittest.main()
