import contextlib
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import serve

ROOT = Path(serve.__file__).resolve().parent


def _free_port():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


def _wait_for_build(url, predicate, timeout=15):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1) as res:
                data = json.loads(res.read().decode("utf-8"))
            if predicate(data):
                return data
            last = data
        except Exception as exc:  # noqa: BLE001 - server is between execs
            last = exc
        time.sleep(0.1)
    raise AssertionError(f"timed out waiting for /api/build; last={last!r}")


def _post(url, payload):
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as res:
        return res.status, res.read().decode("utf-8")


def _wait_for_log(path, token, timeout=10):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if path.exists():
            try:
                if token in path.read_text(encoding="utf-8", errors="replace"):
                    return
            except OSError:
                pass
        time.sleep(0.05)
    raise AssertionError(f"timed out waiting for {token!r} in {path}")


class _SlowOllama:
    def __init__(self):
        self.started = threading.Event()
        self.release = threading.Event()
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length") or 0)
                if length:
                    self.rfile.read(length)
                outer.started.set()
                outer.release.wait(10)
                body = b'{"message": {"content": "slow-ok"}}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, fmt, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.release.set()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(2)


class ServerSourceBuildTest(unittest.TestCase):
    def test_source_build_tracks_python_files_and_ignores_pycache(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "serve.py").write_text("VALUE = 1\n", encoding="utf-8")
            (root / "server").mkdir()
            (root / "server" / "executor.py").write_text("VALUE = 2\n", encoding="utf-8")
            (root / "server" / "__pycache__").mkdir()
            (root / "server" / "__pycache__" / "executor.py").write_text(
                "VALUE = 3\n", encoding="utf-8"
            )

            first = serve.server_source_build(root)
            self.assertRegex(first, r"^[0-9a-f]{16}$")

            (root / "server" / "__pycache__" / "executor.py").write_text(
                "VALUE = 4\n", encoding="utf-8"
            )
            self.assertEqual(serve.server_source_build(root), first)

            (root / "server" / "executor.py").write_text("VALUE = 5\n", encoding="utf-8")
            self.assertNotEqual(serve.server_source_build(root), first)

    def test_validation_accepts_importable_tree_and_rejects_syntax_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "serve.py").write_text("VALUE = 1\n", encoding="utf-8")
            server = root / "server"
            server.mkdir()
            (server / "__init__.py").write_text("", encoding="utf-8")
            (server / "executor.py").write_text("VALUE = 2\n", encoding="utf-8")
            (server / "studio_run.py").write_text("VALUE = 3\n", encoding="utf-8")

            self.assertTrue(serve.validate_server_sources(root))
            (server / "executor.py").write_text("def broken(:\n", encoding="utf-8")
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertFalse(serve.validate_server_sources(root))


class FakeReloadServer:
    def __init__(self):
        self.shutdown_called = threading.Event()
        self.drain_started = threading.Event()
        self.drain_release = threading.Event()

    def shutdown(self):
        self.shutdown_called.set()

    def wait_for_connections_idle(self, stop_event=None):
        self.drain_started.set()
        self.drain_release.wait(2)


class WatchServerSourcesTest(unittest.TestCase):
    def test_invalid_prevalidation_does_not_stop_accepts(self):
        validate_called = threading.Event()
        stop_event = threading.Event()
        reload_event = threading.Event()
        decision_event = threading.Event()
        server = FakeReloadServer()

        def fake_validate():
            validate_called.set()
            return False

        with mock.patch.object(serve, "SERVER_BUILD", "before"), \
             mock.patch.object(serve, "server_source_build", return_value="changed"), \
             mock.patch.object(serve, "validate_server_sources", side_effect=fake_validate), \
             contextlib.redirect_stderr(io.StringIO()):
            watcher = threading.Thread(
                target=serve.watch_server_sources,
                args=(server, stop_event, reload_event, decision_event),
                kwargs={"poll": 0.01},
                daemon=True,
            )
            watcher.start()
            try:
                self.assertTrue(validate_called.wait(1))
                time.sleep(0.05)
                self.assertFalse(server.shutdown_called.is_set())
                self.assertFalse(reload_event.is_set())
                self.assertFalse(decision_event.is_set())
            finally:
                stop_event.set()
                watcher.join(2)

    def test_watcher_stops_accepts_drains_then_reloads(self):
        validate_calls = []
        drained = threading.Event()
        stop_event = threading.Event()
        reload_event = threading.Event()
        decision_event = threading.Event()
        server = FakeReloadServer()

        def fake_validate():
            validate_calls.append(time.time())
            return True

        with mock.patch.object(serve, "SERVER_BUILD", "before"), \
             mock.patch.object(serve, "server_source_build", return_value="changed"), \
             mock.patch.object(serve, "validate_server_sources", side_effect=fake_validate), \
             contextlib.redirect_stdout(io.StringIO()):
            watcher = threading.Thread(
                target=serve.watch_server_sources,
                args=(server, stop_event, reload_event, decision_event),
                kwargs={"poll": 0.01},
                daemon=True,
            )
            watcher.start()
            try:
                self.assertTrue(server.drain_started.wait(1))
                self.assertTrue(server.shutdown_called.is_set())
                self.assertEqual(len(validate_calls), 1)
                self.assertFalse(reload_event.is_set())
                self.assertFalse(decision_event.is_set())
                server.drain_release.set()
                watcher.join(2)
                drained.set()
            finally:
                server.drain_release.set()
                stop_event.set()
                watcher.join(2)
        self.assertTrue(drained.is_set())
        self.assertEqual(len(validate_calls), 2)
        self.assertTrue(reload_event.is_set())
        self.assertTrue(decision_event.is_set())

    def test_watcher_resumes_old_server_if_post_drain_validation_fails(self):
        validate_calls = []
        stop_event = threading.Event()
        reload_event = threading.Event()
        decision_event = threading.Event()
        server = FakeReloadServer()
        server.drain_release.set()

        def fake_validate():
            validate_calls.append(time.time())
            return len(validate_calls) == 1

        with mock.patch.object(serve, "SERVER_BUILD", "before"), \
             mock.patch.object(serve, "server_source_build", return_value="changed"), \
             mock.patch.object(serve, "validate_server_sources", side_effect=fake_validate), \
             contextlib.redirect_stdout(io.StringIO()):
            watcher = threading.Thread(
                target=serve.watch_server_sources,
                args=(server, stop_event, reload_event, decision_event),
                kwargs={"poll": 0.01},
                daemon=True,
            )
            watcher.start()
            try:
                self.assertTrue(decision_event.wait(1))
                self.assertEqual(len(validate_calls), 2)
                self.assertFalse(reload_event.is_set())
                self.assertTrue(server.shutdown_called.is_set())
            finally:
                stop_event.set()
                watcher.join(2)


class AutoReloadEndToEndTest(unittest.TestCase):
    def test_request_during_reload_waits_for_new_process(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            shutil.copy2(ROOT / "serve.py", root / "serve.py")
            shutil.copytree(
                ROOT / "server",
                root / "server",
                ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
            )
            ollama = _SlowOllama()
            log_path = root / "server.log"
            port = _free_port()
            base = f"http://127.0.0.1:{port}"
            env = os.environ.copy()
            env.pop(serve.LISTEN_FD_ENV, None)
            env["OLLAMA_HOST"] = f"http://127.0.0.1:{ollama.port}"
            proc = None
            slow_thread = None
            queued_thread = None
            try:
                with log_path.open("w", encoding="utf-8") as log_file:
                    proc = subprocess.Popen(
                        [sys.executable, str(root / "serve.py"), "--port", str(port)],
                        cwd=root,
                        env=env,
                        stdout=log_file,
                        stderr=subprocess.STDOUT,
                        text=True,
                    )
                first = _wait_for_build(
                    f"{base}/api/build",
                    lambda d: isinstance(d.get("server_build"), str) and d.get("auto_reload") is True,
                )
                slow_result = {}

                def call_slow():
                    try:
                        req = urllib.request.Request(
                            f"{base}/ollama/api/chat",
                            data=json.dumps(
                                {"model": "probe", "messages": [{"role": "user", "content": "hi"}]}
                            ).encode("utf-8"),
                            headers={"Content-Type": "application/json"},
                            method="POST",
                        )
                        with urllib.request.urlopen(req, timeout=15) as res:
                            slow_result["status"] = res.status
                            slow_result["body"] = res.read().decode("utf-8")
                    except Exception as exc:  # noqa: BLE001 - asserted below
                        slow_result["error"] = exc

                slow_thread = threading.Thread(target=call_slow, daemon=True)
                slow_thread.start()
                self.assertTrue(ollama.started.wait(5))
                source = root / "server" / "executor.py"
                source.write_text(
                    source.read_text(encoding="utf-8") + "\n# held-request probe\n",
                    encoding="utf-8",
                )
                _wait_for_log(log_path, "draining active requests")

                queued_result = {}

                def call_queued():
                    try:
                        req = urllib.request.Request(f"{base}/api/build", method="GET")
                        with urllib.request.urlopen(req, timeout=15) as res:
                            queued_result["status"] = res.status
                            queued_result["body"] = res.read().decode("utf-8")
                    except Exception as exc:  # noqa: BLE001 - asserted below
                        queued_result["error"] = exc

                queued_thread = threading.Thread(target=call_queued, daemon=True)
                queued_thread.start()
                time.sleep(0.2)
                self.assertTrue(queued_thread.is_alive(), "request during reload was not held open")

                ollama.release.set()
                slow_thread.join(5)
                queued_thread.join(15)
                self.assertNotIn("error", slow_result)
                self.assertEqual(slow_result.get("status"), 200)
                self.assertIn("slow-ok", slow_result.get("body", ""))
                self.assertNotIn("error", queued_result)
                self.assertEqual(queued_result.get("status"), 200)
                after = json.loads(queued_result["body"])
                self.assertNotEqual(after["server_build"], first["server_build"])
                self.assertNotEqual(after["started"], first["started"])
                self.assertIsNone(proc.poll())
            finally:
                ollama.release.set()
                if proc is not None:
                    proc.terminate()
                    try:
                        proc.communicate(timeout=5)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.communicate(timeout=5)
                if slow_thread is not None:
                    slow_thread.join(2)
                if queued_thread is not None:
                    queued_thread.join(2)
                ollama.close()

    def test_backend_change_reloads_while_paused_run_survives(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            shutil.copy2(ROOT / "serve.py", root / "serve.py")
            shutil.copytree(
                ROOT / "server",
                root / "server",
                ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
            )
            port = _free_port()
            base = f"http://127.0.0.1:{port}"
            proc = subprocess.Popen(
                [sys.executable, str(root / "serve.py"), "--port", str(port)],
                cwd=root,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
            )
            try:
                first = _wait_for_build(
                    f"{base}/api/build",
                    lambda d: isinstance(d.get("server_build"), str) and d.get("auto_reload") is True,
                )
                graph = {
                    "name": "reload-check",
                    "schema": [
                        {"key": "messages", "type": "messages", "reducer": "add_messages"},
                        {"key": "review_notes", "type": "str", "reducer": None},
                    ],
                    "nodes": [
                        {"id": "start", "type": "start", "config": {"title": "Start", "writes": []}},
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
                        {"id": "end", "type": "end", "config": {"title": "End", "writes": []}},
                    ],
                    "edges": [
                        {"id": "e1", "from": "start", "to": "review", "kind": "flow"},
                        {"id": "e2", "from": "review", "to": "end", "kind": "flow"},
                    ],
                }
                status, raw = _post(f"{base}/run/execute", {"graph": graph, "input": "pause"})
                self.assertEqual(status, 200)
                result = json.loads(raw.splitlines()[-1])
                self.assertEqual(result["status"], "waiting_human")
                run_id = result["run_id"]
                snapshot = root / "runs" / "active" / f"{run_id}.json"
                self.assertTrue(snapshot.is_file())

                source = root / "server" / "executor.py"
                source.write_text(
                    source.read_text(encoding="utf-8") + "\n# auto-reload probe\n",
                    encoding="utf-8",
                )
                second = _wait_for_build(
                    f"{base}/api/build",
                    lambda d: d.get("server_build", first["server_build"]) != first["server_build"],
                )
                self.assertNotEqual(second["started"], first["started"])
                self.assertIsNone(proc.poll())

                status, raw = _post(
                    f"{base}/run/resume",
                    {"run_id": run_id, "action": "approve", "notes": "after reload"},
                )
                self.assertEqual(status, 200)
                result = json.loads(raw.splitlines()[-1])
                self.assertEqual(result["status"], "completed")
                self.assertIn("after reload", raw)
                self.assertFalse(snapshot.exists())
            finally:
                proc.terminate()
                try:
                    proc.communicate(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.communicate(timeout=5)


if __name__ == "__main__":
    unittest.main()
