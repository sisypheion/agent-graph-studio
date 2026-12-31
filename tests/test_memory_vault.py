import copy
import http.client
import json
import re
import stat
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

import serve
from server.executor import GraphExecutor, GraphRun
from server.memory_vault import KINDS, MemoryVault, VaultError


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


class MemoryVaultTest(unittest.TestCase):
    def test_round_trip_permissions_atomic_write_update_delete_and_recall(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "nested" / "memory.vault.json"
            vault = MemoryVault(path)
            self.assertEqual(vault.list_items()["items"], [])
            added = vault.add(
                {
                    "kind": "allergy",
                    "key": "health.allergies",
                    "value": "penicillin",
                    "status": "active",
                }
            )
            item_id = added["item"]["id"]
            self.assertRegex(item_id, r"^mem_[0-9a-f]{12}$")
            self.assertIsNone(added["replaced_id"])
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(path.parent.stat().st_mode), 0o700)
            self.assertEqual(list(path.parent.glob(".memory-vault-*.tmp")), [])

            replaced = vault.add(
                {
                    "kind": "allergy",
                    "key": "health.allergies",
                    "value": "sulfa",
                    "status": "active",
                }
            )
            self.assertEqual(replaced["replaced_id"], item_id)
            self.assertEqual(replaced["item"]["id"], item_id)
            self.assertEqual(replaced["item"]["source"], "user_typed")
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)

            paused = vault.update(item_id, {"status": "paused"})
            self.assertEqual(paused["status"], "paused")
            self.assertEqual(vault.recall(keys=["health.allergies"]), [])
            self.assertEqual(vault.rehydrate([item_id]), [])

            vault.update(item_id, {"status": "active", "value": "sulfa antibiotics"})
            self.assertEqual(vault.recall(keys=["health.allergies"])[0]["value"], "sulfa antibiotics")
            self.assertEqual(vault.rehydrate([item_id])[0]["id"], item_id)

            note = vault.add({"kind": "note", "key": "diet", "value": "vegetarian"})["item"]
            self.assertEqual(
                [item["key"] for item in vault.recall(keywords=["vegetarian"])],
                ["diet"],
            )
            vault.delete(item_id)
            self.assertEqual(vault.rehydrate([item_id]), [])
            self.assertEqual(
                [item["id"] for item in vault.list_items()["items"]], [note["id"]]
            )

    def test_curated_kinds_match_ui_and_unknown_kinds_are_soft_accepted(self):
        source = (Path(__file__).resolve().parent.parent / "src/features/memory.js").read_text()
        match = re.search(r"const KIND_GROUPS = \{(.*?)\};", source, flags=re.S)
        self.assertIsNotNone(match, "memory.js carries the KIND_GROUPS registry")
        groups = re.findall(r"\[([^\]]+)\]", match.group(1))
        ui_kinds = frozenset(k.strip().strip("'") for group in groups for k in group.split(","))
        self.assertEqual(ui_kinds, KINDS)
        for kind in ("income", "expense", "asset", "liability", "goal"):
            self.assertIn(kind, KINDS)

        with tempfile.TemporaryDirectory() as tmp:
            vault = MemoryVault(Path(tmp) / "vault.json")
            added = vault.add({"kind": "income", "key": "income.gross", "value": "gross pay for the year"})
            self.assertEqual(added["item"]["kind"], "income")
            self.assertIsNone(added["replaced_id"])
            custom = vault.add({"kind": "Career ", "key": "career.certificate", "value": "AWS SA Pro"})
            self.assertEqual(custom["item"]["kind"], "career")
            missing = vault.add({"key": "notes.taste", "value": "prefers prose"})
            self.assertEqual(missing["item"]["kind"], "note")
            replaced = vault.add({"kind": "income", "key": "income.gross", "value": "updated gross pay estimate"})
            self.assertEqual(replaced["replaced_id"], added["item"]["id"])
            recalled = vault.list_items()["items"]
            self.assertEqual(len([it for it in recalled if it["kind"] == "income"]), 1)

    def test_malformed_wrong_version_and_import_confirmation(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "memory.vault.json"
            vault = MemoryVault(path)
            path.write_text("{not json", encoding="utf-8")
            with self.assertRaises(VaultError):
                vault.list_items()
            path.write_text(json.dumps({"version": 99, "items": []}), encoding="utf-8")
            with self.assertRaises(VaultError):
                vault.list_items()

            incoming = {
                "version": 1,
                "owner_label": "Local user",
                "items": [
                    {
                        "id": "mem_aaaaaaaaaaaa",
                        "kind": "medication",
                        "key": "health.medications",
                        "value": "ibuprofen",
                        "status": "active",
                        "source": "user_typed",
                    }
                ],
            }
            clean_path = Path(tmp) / "import.vault.json"
            clean = MemoryVault(clean_path)
            with self.assertRaises(VaultError):
                clean.import_vault(incoming, mode="replace", confirm=False)
            summary = clean.import_vault(incoming, mode="replace", confirm=True)
            self.assertEqual(summary["added"], 1)
            self.assertEqual(clean.list_items()["items"][0]["value"], "ibuprofen")

            conflict = copy.deepcopy(incoming)
            conflict["items"][0]["id"] = "mem_bbbbbbbbbbbb"
            conflict["items"][0]["value"] = "naproxen"
            with self.assertRaises(VaultError):
                clean.import_vault(conflict, mode="merge")
            merged = clean.import_vault(incoming, mode="merge")
            self.assertEqual(merged["updated"], 1)

    def test_snapshot_redacts_values_and_deleted_items_stay_deleted(self):
        with tempfile.TemporaryDirectory() as tmp:
            vault = MemoryVault(Path(tmp) / "memory.vault.json")
            allergy = vault.add(
                {
                    "kind": "allergy",
                    "key": "health.allergies",
                    "value": "penicillin",
                }
            )["item"]
            executor = GraphExecutor(memory_graph(), StubModel(), memory=vault)
            run = executor.run("I have a headache")
            self.assertEqual(run.status, "waiting_ask")
            self.assertEqual(run.state["user_memory"], {"health.allergies": "penicillin"})
            snapshot = run.to_snapshot()
            serialized = json.dumps(snapshot)
            self.assertNotIn("penicillin", serialized)
            self.assertIn(allergy["id"], snapshot["state"]["memory_used"])
            self.assertEqual(snapshot["state"].get("user_memory"), None)

            vault.delete(allergy["id"])
            restored = GraphRun.from_snapshot(snapshot, executor)
            self.assertEqual(restored.state["user_memory"], {})

    def test_ask_pause_asks_new_fields_then_handles_round_cap(self):
        with tempfile.TemporaryDirectory() as tmp:
            vault = MemoryVault(Path(tmp) / "memory.vault.json")
            vault.add({"kind": "allergy", "key": "health.allergies", "value": "penicillin"})
            executor = GraphExecutor(memory_graph(), StubModel(), memory=vault)
            run = executor.run("I have a headache")
            self.assertEqual(run.status, "waiting_ask")
            self.assertEqual(run.pending_ask, "ask")
            first_fields = [q["field"] for q in run.state["questions"]]
            self.assertEqual(first_fields, ["red_flags", "duration"])
            self.assertTrue(any(e.get("status") == "waiting_ask" for e in run.events))

            run.resume(
                "answer",
                answers={
                    "red_flags": {"status": "answered", "value": "no"},
                    "duration": {"status": "answered", "value": "2 days"},
                },
            )
            self.assertEqual(run.status, "waiting_ask")
            second_fields = [q["field"] for q in run.state["questions"]]
            self.assertEqual(second_fields, ["severity", "fever"])
            self.assertEqual(run.state["clarify_round"], 1)

            run.resume(
                "answer",
                answers={
                    "severity": {"status": "answered", "value": "mild"},
                    "fever": {"status": "answered", "value": "no"},
                },
            )
            self.assertEqual(run.status, "completed")
            self.assertIn("end_handoff", [e["node_id"] for e in run.events])
            self.assertEqual(len(vault.list_items()["items"]), 1)

    def test_unknown_critical_answer_ends_in_insufficient_handoff(self):
        with tempfile.TemporaryDirectory() as tmp:
            vault = MemoryVault(Path(tmp) / "memory.vault.json")
            executor = GraphExecutor(memory_graph(), StubModel(), memory=vault)
            run = executor.run("I have a headache")
            self.assertEqual(run.status, "waiting_ask")
            run.resume(
                "answer",
                answers={
                    "red_flags": {"status": "unknown", "value": ""},
                    "duration": {"status": "answered", "value": "2 days"},
                },
            )
            self.assertEqual(run.status, "completed")
            self.assertEqual(run.state["info_status"], "insufficient")
            self.assertEqual(run.state["missing_info"], ["red_flags"])
            self.assertIn("end_handoff", [e["node_id"] for e in run.events])


class MemoryApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.logs = []

        class CaptureHandler(serve.Handler):
            def log_message(self, format, *args):
                MemoryApiTest.logs.append(format % args)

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
        MemoryApiTest.logs.clear()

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

    def test_crud_export_import_and_loopback_refusal(self):
        status, _, raw = self.request("GET", "/api/memory")
        self.assertEqual(status, 200)
        listing = json.loads(raw)
        self.assertEqual(listing["version"], 1)
        self.assertEqual(listing["items"], [])
        self.assertIn("memory.vault.json", listing["path"])

        status, _, raw = self.request(
            "POST",
            "/api/memory/items",
            {
                "kind": "allergy",
                "key": "health.allergies",
                "value": "penicillin",
                "source": "question_answer",
            },
        )
        self.assertEqual(status, 200)
        item = json.loads(raw)["item"]
        item_id = item["id"]

        status, _, raw = self.request(
            "PUT", f"/api/memory/items/{item_id}", {"status": "paused"}
        )
        self.assertEqual(status, 200)
        paused = json.loads(raw)["item"]
        self.assertEqual(paused["status"], "paused")
        self.assertEqual(paused["source"], "question_answer")

        status, headers, raw = self.request("GET", "/api/memory/export")
        self.assertEqual(status, 200)
        self.assertIn("memory.vault.json", headers.get("Content-Disposition", ""))
        exported = json.loads(raw)
        self.assertEqual(exported["version"], 1)
        self.assertEqual(exported["items"][0]["value"], "penicillin")
        self.assertNotIn("path", exported)

        status, _, raw = self.request("DELETE", f"/api/memory/items/{item_id}")
        self.assertEqual(status, 200)
        self.assertEqual(serve.MEMORY_VAULT.list_items()["items"], [])

        status, _, raw = self.request(
            "POST",
            "/api/memory/import",
            {"vault": exported, "mode": "replace", "confirm": False},
        )
        self.assertEqual(status, 400)
        self.assertIn("confirmation", raw)

        status, _, raw = self.request(
            "POST",
            "/api/memory/import",
            {"vault": exported, "mode": "replace", "confirm": True},
        )
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)["items"], 1)

        status, _, raw = self.request(
            "GET", "/api/memory", headers={"Host": "evil.example"}
        )
        self.assertEqual(status, 403)
        self.assertIn("loopback", raw)
        status, _, raw = self.request(
            "GET", "/api/memory", headers={"Origin": "https://evil.example"}
        )
        self.assertEqual(status, 403)
        self.assertIn("loopback", raw)

        joined = "\n".join(MemoryApiTest.logs)
        self.assertNotIn("penicillin", joined)
        self.assertNotIn("health.allergies", joined)


if __name__ == "__main__":
    unittest.main()
