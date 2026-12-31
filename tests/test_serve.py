"""HTTP surface guards: every API route is loopback-gated; statics allowlisted.

Each test runs a real server on 127.0.0.1:<ephemeral> with a temporary ROOT,
so the gate contract is exercised exactly as a browser or a rebinding page
would present it: an arbitrary Host header, an Origin header on cross-site
posts, and paths that may or may not exist on disk.
"""

import http.client
import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory

import serve


class HandlerGateAndStaticTest(unittest.TestCase):
    def setUp(self):
        self._tmp = TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        root = Path(self._tmp.name)
        (root / "src" / "core").mkdir(parents=True)
        (root / "styles").mkdir()
        (root / "data").mkdir()
        (root / "server").mkdir()
        (root / "index.html").write_text(
            "<html><body>ags-test-app</body></html>", encoding="utf-8"
        )
        (root / "src" / "core" / "store.js").write_text(
            "export const APP = 'store';", encoding="utf-8"
        )
        (root / "styles" / "app.css").write_text("body{}", encoding="utf-8")
        (root / "data" / "secret.txt").write_text("secret-token", encoding="utf-8")
        (root / "server" / "nothing.txt").write_text("server-side", encoding="utf-8")
        self._saved_root = serve.ROOT
        serve.ROOT = root
        self.addCleanup(setattr, serve, "ROOT", self._saved_root)
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
        self._port = self._server.server_address[1]
        thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(self._server.shutdown)
        self.addCleanup(self._server.server_close)

    def request(self, method, path, headers=None, body=None):
        connection = http.client.HTTPConnection("127.0.0.1", self._port, timeout=5)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def post(self, path, headers=None, body=b"{}"):
        return self.request("POST", path, headers=headers, body=body)

    def test_post_endpoints_reject_non_loopback_host(self):
        paths = [
            "/run/execute",
            "/run/resume",
            "/run/interrupt",
            "/systemone",
            "/runs/records",
            "/components/subgraphs/notes",
            "/ollama/api/chat",
        ]
        for path in paths:
            with self.subTest(path=path):
                status, data = self.post(path, headers={"Host": "evil.example"})
                self.assertEqual(status, 403)
                self.assertIn(b"loopback-only API", data)

    def test_put_delete_reject_non_loopback_host(self):
        for method in ("PUT", "DELETE"):
            with self.subTest(method=method):
                status, data = self.request(
                    method, "/api/memory/items/x", headers={"Host": "evil.example"}
                )
                self.assertEqual(status, 403)
                self.assertIn(b"loopback-only API", data)

    def test_post_rejects_foreign_origin(self):
        for path in ("/run/execute", "/ollama/api/chat"):
            with self.subTest(path=path):
                status, data = self.post(
                    path, headers={"Origin": "http://evil.example"}
                )
                self.assertEqual(status, 403)
                self.assertIn(b"loopback-only API", data)

    def test_get_api_routes_reject_non_loopback_host(self):
        paths = [
            "/api/build",
            "/api/models",
            "/api/memory",
            "/api/memory/export",
            "/runs",
            "/output-templates",
            "/components/agents",
            "/components/subgraphs",
            "/agents/monitor",
            "/agents/runs",
            "/agents/store/briefs",
        ]
        for path in paths:
            with self.subTest(path=path):
                status, data = self.request("GET", path, headers={"Host": "evil.example"})
                self.assertEqual(status, 403)
                self.assertIn(b"loopback-only API", data)

    def test_local_post_clients_pass_the_gate(self):
        status, data = self.post("/ollama/api/chat")
        self.assertEqual(status, 400)
        self.assertIn(b"a model name is required", data)
        status, data = self.post(
            "/ollama/api/chat", headers={"Origin": f"http://127.0.0.1:{self._port}"}
        )
        self.assertEqual(status, 400)
        self.assertIn(b"a model name is required", data)

    def test_cloud_model_names_refused_on_chat_bridge(self):
        status, data = self.post(
            "/ollama/api/chat", body=json.dumps({"model": "qwen:cloud"}).encode("utf-8")
        )
        self.assertEqual(status, 400)
        self.assertIn(b"cloud models are not available", data)

    def test_static_allowlist_serves_app_sources_only(self):
        status, data = self.request("GET", "/src/core/store.js")
        self.assertEqual((status, data), (200, b"export const APP = 'store';"))
        status, data = self.request("GET", "/styles/app.css")
        self.assertEqual((status, data), (200, b"body{}"))
        for path in (
            "/data/secret.txt",
            "/server/nothing.txt",
            "/../data/secret.txt",
            "/..%2Fdata/secret.txt",
            "//data/secret.txt",
            "/runs/../data/secret.txt",
        ):
            with self.subTest(path=path):
                status, data = self.request("GET", path)
                self.assertEqual(status, 404)
                self.assertNotIn(b"secret-token", data)

    def test_head_mirrors_the_static_gate(self):
        status, _ = self.request("HEAD", "/src/core/store.js")
        self.assertEqual(status, 200)
        status, _ = self.request("HEAD", "/data/secret.txt")
        self.assertEqual(status, 404)

    def test_static_stays_open_but_index_still_served(self):
        # Deliberate boundary: static assets are the published app itself and
        # carry no secrets; the gate exists for the API routes, not for files.
        status, _ = self.request("GET", "/", headers={"Host": "evil.example"})
        self.assertEqual(status, 200)
        status, data = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn(b"ags-test-app", data)


if __name__ == "__main__":
    unittest.main()
