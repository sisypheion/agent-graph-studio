import json
import tempfile
import unittest
from pathlib import Path

from server.eval_targets import (
    agent_graph_from_def,
    agent_runner,
    build_agent_graph,
    graph_runner,
    load_agent,
    resolve_agent_def,
)
from server.evals import (
    load_suite,
    run_suite,
    save_report,
    score,
    summarize,
    verdict,
    wilson,
)


def make_cases(n=20):
    return [
        {
            "id": f"c{index:02d}",
            "prompt": f"question {index}",
            "expect": f"answer{index}",
            "scorer": "exact",
        }
        for index in range(n)
    ]


def half_right(case):
    index = int(case["id"][1:])
    return case["expect"] if index % 2 == 0 else "wrong"


class StubChatModel:
    def __init__(self):
        self.calls = []

    def chat(self, model, messages, **kwargs):
        self.calls.append({"model": model, "messages": messages, "kwargs": kwargs})
        return {"message": {"role": "assistant", "content": f"answer-{len(self.calls)}"}}


class ScoreTest(unittest.TestCase):
    def test_exact_strips_whitespace_but_not_numeric_equivalence(self):
        self.assertTrue(score({"scorer": "exact", "expect": "42"}, "  42 ")["passed"])
        self.assertFalse(score({"scorer": "exact", "expect": "42"}, "42.0")["passed"])
        self.assertFalse(score({"scorer": "exact", "expect": "yes"}, "YES")["passed"])

    def test_contains_supports_list_and_case_insensitive_default(self):
        result = score({"scorer": "contains", "expect": ["ALPHA", "beta"]}, "alpha and BETA")
        self.assertTrue(result["passed"])
        self.assertEqual(result["score"], 1.0)
        missing = score({"scorer": "contains", "expect": ["alpha", "gamma"]}, "alpha only")
        self.assertFalse(missing["passed"])
        self.assertIn("gamma", missing["reason"])

    def test_regex_default_and_case_sensitive(self):
        self.assertTrue(score({"scorer": "regex", "pattern": r"\b42\b"}, "value: 42")["passed"])
        self.assertFalse(score({"scorer": "regex", "pattern": r"^answer$", "case_sensitive": True}, "Answer")["passed"])

    def test_json_schema_accepts_fenced_and_embedded_json(self):
        case = {
            "scorer": "json_schema",
            "required": ["verdict", "reason"],
            "expected": {"verdict": "sound"},
        }
        fenced = "Here is the result:\n```json\n{\"verdict\": \"sound\", \"reason\": \"none fired\"}\n```"
        embedded = "Result: {\"verdict\": \"sound\", \"reason\": \"none fired\"} done"
        self.assertTrue(score(case, fenced)["passed"])
        self.assertTrue(score(case, embedded)["passed"])

    def test_json_schema_reports_missing_key_and_value_mismatch(self):
        case = {"scorer": "json_schema", "required": ["verdict"], "expected": {"verdict": "sound"}}
        missing = score(case, "not json")
        self.assertFalse(missing["passed"])
        self.assertIn("not valid JSON", missing["reason"])
        wrong = score(case, '{"verdict": "unsound"}')
        self.assertFalse(wrong["passed"])
        self.assertIn("mismatch", wrong["reason"])

    def test_rubric_weights_partial_score_and_threshold(self):
        case = {
            "scorer": "rubric",
            "threshold": 0.25,
            "criteria": [
                {"id": "verdict", "scorer": "contains", "expect": "sound", "weight": 1},
                {"id": "magnitude", "scorer": "regex", "pattern": r"\d+%", "weight": 3},
            ],
        }
        partial = score(case, "sound but no number")
        self.assertTrue(partial["passed"])
        self.assertAlmostEqual(partial["score"], 0.25)
        self.assertIn("magnitude", partial["reason"])
        strict = {**case, "threshold": 0.5}
        self.assertFalse(score(strict, "sound but no number")["passed"])
        full = score(case, "sound with 12% impact")
        self.assertTrue(full["passed"])
        self.assertAlmostEqual(full["score"], 1.0)

    def test_empty_output_and_unknown_scorer(self):
        empty = score({"scorer": "exact", "expect": "x"}, "   ")
        self.assertFalse(empty["passed"])
        self.assertIn("empty output", empty["reason"])
        with self.assertRaises(ValueError):
            score({"scorer": "llm_judge", "expect": "x"}, "x")

    def test_negative_and_length_scorers(self):
        self.assertTrue(score({"scorer": "not_contains", "expect": ["unsound", "reject"]}, "sound verdict")["passed"])
        blocked = score({"scorer": "not_contains", "expect": ["unsound"]}, "VERDICT: unsound")
        self.assertFalse(blocked["passed"])
        self.assertIn("unsound", blocked["reason"])
        self.assertTrue(score({"scorer": "not_regex", "pattern": r"^\s*VERDICT:\s*unsound\b"}, "VERDICT: sound")["passed"])
        self.assertFalse(score({"scorer": "not_regex", "pattern": r"^\s*VERDICT:\s*unsound\b"}, "VERDICT: unsound")["passed"])
        self.assertTrue(score({"scorer": "min_length", "min_length": 5}, "  abcde  ")["passed"])
        self.assertFalse(score({"scorer": "min_length", "min_length": 6}, "abcde")["passed"])

    def test_stage_selects_transcript_step_and_missing_stage_fails(self):
        steps = [
            {"title": "Steelman", "content": "The strongest honest case is withdrawal safety."},
            {"title": "Attack with magnitudes", "content": "Sequence risk could cut success by 4%."},
            {"title": "Verdict", "content": "VERDICT: unsound"},
        ]
        positive = score({"scorer": "regex", "pattern": r"VERDICT:\s*unsound", "stage": "verdict"}, "ignored", steps)
        self.assertTrue(positive["passed"])
        negative = score({"scorer": "not_contains", "expect": "unsound", "stage": "Verdict"}, "VERDICT: sound", steps)
        self.assertFalse(negative["passed"])
        missing = score({"scorer": "not_contains", "expect": "unsound", "stage": "Missing"}, "VERDICT: sound", steps)
        self.assertFalse(missing["passed"])
        self.assertIn("missing transcript stage", missing["reason"])
        no_transcript = score({"scorer": "not_contains", "expect": "unsound", "stage": "Verdict"}, "VERDICT: sound")
        self.assertFalse(no_transcript["passed"])
        self.assertIn("no transcript", no_transcript["reason"])

    def test_rubric_criteria_can_score_named_stages(self):
        case = {
            "scorer": "rubric",
            "criteria": [
                {"id": "verdict", "scorer": "regex", "pattern": r"VERDICT:\s*unsound", "stage": "Verdict", "weight": 2},
                {"id": "steelman", "scorer": "min_length", "min_length": 10, "stage": "Steelman"},
                {"id": "no-sound", "scorer": "not_regex", "pattern": r"VERDICT:\s*sound", "stage": "Verdict"},
            ],
        }
        steps = [
            {"title": "Steelman", "content": "A substantive steelman case."},
            {"title": "Verdict", "content": "VERDICT: unsound"},
        ]
        result = score(case, "VERDICT: unsound", steps)
        self.assertTrue(result["passed"])
        self.assertAlmostEqual(result["score"], 1.0)


class SuiteTest(unittest.TestCase):
    def test_run_suite_preserves_order_and_counts_half(self):
        cases = make_cases(20)
        results = run_suite(cases, half_right)
        self.assertEqual([result["id"] for result in results], [case["id"] for case in cases])
        self.assertEqual(sum(1 for result in results if result["passed"]), 10)
        self.assertTrue(all(result["answered"] for result in results))

    def test_run_suite_is_deterministic(self):
        first = json.dumps(run_suite(make_cases(20), half_right), sort_keys=True)
        second = json.dumps(run_suite(make_cases(20), half_right), sort_keys=True)
        self.assertEqual(first, second)

    def test_agent_exception_and_empty_output_do_not_abort_suite(self):
        cases = [{"id": "bad", "prompt": "p", "scorer": "exact", "expect": "x"}, {"id": "blank", "prompt": "p", "scorer": "exact", "expect": "x"}]

        def agent(case):
            if case["id"] == "bad":
                raise RuntimeError("model offline")
            return "   "

        results = run_suite(cases, agent)
        self.assertEqual(len(results), 2)
        self.assertFalse(results[0]["passed"])
        self.assertIn("model offline", results[0]["error"])
        self.assertFalse(results[0]["answered"])
        self.assertFalse(results[1]["answered"])

    def test_non_string_output_is_recorded_as_error(self):
        results = run_suite([{"id": "c", "prompt": "p", "scorer": "exact", "expect": "x"}], lambda case: {"x": 1})
        self.assertFalse(results[0]["passed"])
        self.assertIn("non-string", results[0]["error"])

    def test_run_suite_preserves_structured_output_and_steps(self):
        case = {
            "id": "c",
            "prompt": "p",
            "scorer": "rubric",
            "criteria": [
                {"id": "verdict", "scorer": "regex", "pattern": r"VERDICT:\s*sound", "stage": "Verdict"},
                {"id": "steelman", "scorer": "min_length", "min_length": 10, "stage": "Steelman"},
            ],
        }
        raw = {
            "output": "VERDICT: sound",
            "steps": [
                {"title": "Steelman", "content": "A substantive steelman case."},
                {"title": "Verdict", "content": "VERDICT: sound", "node_id": "n2"},
            ],
        }
        results = run_suite([case], lambda item: raw)
        self.assertTrue(results[0]["passed"])
        self.assertEqual(results[0]["steps"][1]["node_id"], "n2")
        malformed = run_suite([case], lambda item: {"output": "VERDICT: sound", "steps": [{"title": "", "content": "x"}]})
        self.assertFalse(malformed[0]["passed"])
        self.assertIn("malformed step", malformed[0]["error"])


class StatisticsTest(unittest.TestCase):
    def test_wilson_bounds(self):
        low20, high20 = wilson(20, 20)
        low14, high14 = wilson(14, 20)
        self.assertGreater(low20, 0.8)
        self.assertLess(low20, 0.95)
        self.assertGreaterEqual(high20, 0.999)
        self.assertLess(low14, 0.7)
        self.assertGreater(high14, 0.7)
        self.assertLess(high14, 1.0)
        self.assertEqual(wilson(0, 0), (0.0, 1.0))

    def test_verdict_cases(self):
        self.assertEqual(verdict(0.50, 0.50, 20), "same")
        self.assertEqual(verdict(0.95, 0.50, 40), "regression")
        self.assertEqual(verdict(0.50, 0.95, 40), "improved")
        self.assertEqual(verdict(0.60, 0.70, 20), "inconclusive")
        self.assertEqual(verdict(0.5, 0.5, 0), "inconclusive")

    def test_summary_reports_coverage_and_optional_verdict(self):
        results = [
            {"passed": True, "answered": True},
            {"passed": False, "answered": False},
            {"passed": True, "answered": True},
            {"passed": False, "answered": True},
        ]
        summary = summarize(results, baseline_rate=0.25)
        self.assertEqual(summary["total"], 4)
        self.assertEqual(summary["answered"], 3)
        self.assertAlmostEqual(summary["coverage"], 0.75)
        self.assertAlmostEqual(summary["pass_rate"], 0.5)
        self.assertAlmostEqual(summary["pass_rate_answered"], 2 / 3)
        self.assertIn("verdict", summary)


class PersistenceAndSuiteLoadingTest(unittest.TestCase):
    def test_load_suite_accepts_object_and_rejects_bad_inputs(self):
        good = {
            "name": "example",
            "agent": "critic",
            "baseline_rate": 0.5,
            "cases": [{"id": "c1", "prompt": "p", "scorer": "exact", "expect": "x"}],
        }
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "suite.json"
            path.write_text(json.dumps(good), encoding="utf-8")
            suite = load_suite(path)
            self.assertEqual(suite["name"], "example")
            self.assertEqual(suite["agent"], "critic")
            self.assertEqual(len(suite["cases"]), 1)

            duplicate = dict(good, cases=good["cases"] + good["cases"])
            path.write_text(json.dumps(duplicate), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "duplicate case id"):
                load_suite(path)

            bad_regex = {"cases": [{"id": "c1", "prompt": "p", "scorer": "regex", "pattern": "("}]}
            path.write_text(json.dumps(bad_regex), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "not valid regex"):
                load_suite(path)

            bad_scorer = {"cases": [{"id": "c1", "prompt": "p", "scorer": "vibes"}]}
            path.write_text(json.dumps(bad_scorer), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "scorer must be one of"):
                load_suite(path)

    def test_save_report_is_atomic_and_sorted(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "nested" / "report.json"
            save_report({"b": 1, "a": 2}, path)
            self.assertEqual(path.read_text(encoding="utf-8"), '{\n  "a": 2,\n  "b": 1\n}\n')
            self.assertFalse(path.with_name(path.name + ".tmp").exists())


class AgentGraphTargetTest(unittest.TestCase):
    def test_template_instance_resolves_steps_and_substitutes_params(self):
        resolved = load_agent("finance-fire-critic")
        self.assertEqual(len(resolved["steps"]), 3)
        self.assertIn("FIRE readiness and withdrawal planning", resolved["steps"][0]["system"])
        self.assertEqual(resolved["steps"][0]["model"], "qwen3.8:27b-mxfp8")
        self.assertEqual(
            resolved["memory"]["threadId"],
            "critic-fire-readiness-and-withdrawal-planning",
        )
        self.assertEqual(
            resolved["files"][0]["path"],
            "data/agents/fire-readiness-and-withdrawal-planning/critiques.md",
        )

    def test_flat_agent_resolves_to_one_step(self):
        resolved = load_agent("critic")
        self.assertEqual(len(resolved["steps"]), 1)
        self.assertIn("steelman", resolved["steps"][0]["system"].lower())

    def test_agent_graph_has_start_steps_end_and_flow_edges(self):
        graph = build_agent_graph("finance-fire-critic")
        types = [node["type"] for node in graph["nodes"]]
        self.assertEqual(types, ["start", "llm", "llm", "llm", "end"])
        self.assertTrue(all(edge["kind"] == "flow" for edge in graph["edges"]))
        self.assertEqual(len(graph["edges"]), 4)
        self.assertEqual(graph["schema"][0]["key"], "messages")

    def test_runner_executes_all_llm_steps_with_injected_model(self):
        model = StubChatModel()
        runner, prepared = agent_runner("finance-fire-critic", model=model)
        result = runner({"prompt": "Evaluate this proposal."})
        self.assertEqual(result["output"], "answer-3")
        self.assertEqual([step["title"] for step in result["steps"]], ["Steelman", "Attack with magnitudes", "Verdict"])
        self.assertEqual([step["content"] for step in result["steps"]], ["answer-1", "answer-2", "answer-3"])
        self.assertEqual(len(model.calls), 3)
        self.assertIn("steelman", model.calls[0]["messages"][0]["content"].lower())
        self.assertIn("FIRE readiness", model.calls[0]["messages"][0]["content"])
        self.assertTrue(any("not invoked" in warning for warning in prepared["warnings"]))

    def test_graph_runner_rejects_missing_prompt(self):
        runner, _ = graph_runner(build_agent_graph("critic"), model=StubChatModel())
        with self.assertRaises(KeyError):
            runner({})


if __name__ == "__main__":
    unittest.main()
