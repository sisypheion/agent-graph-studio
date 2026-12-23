#!/usr/bin/env python3
"""Serve Agent Graph Studio and bridge the copilot to a local Ollama daemon.

The page itself is static; this server exists for two reasons: a browser
opened from file:// cannot call http://127.0.0.1:11434 reliably (CORS/private
network rules), so model mode runs from the same origin as the page, and the
System-One bridge lives here so the page never talks to the daemon directly.

    python3 serve.py            # http://127.0.0.1:8770
    python3 serve.py --port 9000

Only three Ollama routes are exposed, and only on loopback:
  GET  /api/models      -> installed local models that advertise tool support
  POST /ollama/api/chat -> chat completion pass-through
  POST /systemone       -> System-One decision pass-through
"""

import argparse
import json
import os
import re
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

from server.executor import GraphRun, GraphValidationError
from server.studio_run import RunStore, build_executor

ROOT = Path(__file__).resolve().parent
OLLAMA = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/")
MAX_BODY = 4 * 1024 * 1024
MAX_TRACE_BODY = 256 * 1024  # run-trace records stay small; rejects runaway bodies
MODEL_TTL = 120.0

_models_cache = {"at": 0.0, "payload": None}
_models_lock = threading.Lock()
_runs_lock = threading.Lock()  # serializes appends and retention on runs/*.jsonl
_component_graphs_lock = threading.Lock()  # serializes save-back writes to finance graphs
_active_runs = RunStore()  # paused real executions awaiting /run/resume


def prune_runs(runs_dir, keep=200):
    """Delete the oldest *.jsonl run traces when the directory exceeds keep files."""
    files = sorted(Path(runs_dir).glob("*.jsonl"))
    while len(files) > keep:
        files.pop(0).unlink()

# Read-only research run evidence under /agents/runs: one directory per graph,
# each holding cadence stamps (\d{8}T\d{6}Z.json), per-call traces
# (\d{8}T\d{6}Z.trace.jsonl), aborted records (\d{8}T\d{6}Z.aborted.txt) and
# last.txt. AGENTS_RUNS_DIR is read per request, so repointing the evidence
# tree never needs a restart.
# All name checks run via fullmatch (not match/$): "$" also matches before a
# trailing newline, which would let "20261220T203419Z.json\n" sneak past an
# anchored match. The whitelists below are the whole guard, applied before any
# filesystem access: "/", "\\", ".." and whitespace fit no allowed name, so a
# path carrying any of them fails closed with a 404.
AGENTS_RUNS_DIR_ENV = "AGENTS_RUNS_DIR"
_AGENTS_GRAPH_RE = re.compile(r"[A-Za-z0-9_-]{1,48}")
_AGENTS_STAMP_RE = re.compile(r"\d{8}T\d{6}Z\.json")
_AGENTS_TRACE_RE = re.compile(r"\d{8}T\d{6}Z\.trace\.jsonl")
_AGENTS_ABORTED_RE = re.compile(r"\d{8}T\d{6}Z\.aborted\.txt")

# Studio output templates under /output-templates: flat *.json files, one per
# template. Same guard philosophy as the runs routes, and the same per-request
# directory resolution, so repointing the template tree never needs a restart.
AGENTS_TEMPLATES_DIR_ENV = "AGENTS_OUTPUT_TEMPLATES_DIR"
_AGENTS_TEMPLATE_FILE_RE = re.compile(r"[A-Za-z0-9_-]{1,64}\.json")

# Studio component listings under /components: agent definitions (flat *.json,
# one tracked definition per file, like the output-templates route) and
# subgraph sources (the *.graph.json exports of a graphs directory, listed by
# the graph name each file carries). Both directories resolve at request time,
# so repointing either tree never needs a restart.
AGENTS_COMPONENTS_DIR_ENV = "AGENTS_COMPONENTS_DIR"
_AGENTS_COMPONENT_FILE_RE = re.compile(r"[A-Za-z0-9_-]{1,64}\.json")
AGENTS_COMPONENTS_GRAPHS_DIR_ENV = "AGENTS_COMPONENTS_GRAPHS_DIR"
# No "." in the charset: a whitelisted name can never carry a traversal path.
_AGENTS_COMPONENT_GRAPH_FILE_RE = re.compile(r"[A-Za-z0-9_-]{1,64}\.graph\.json")


def ollama_json(path, payload=None, timeout=20):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        OLLAMA + path,
        data=data,
        headers={"Content-Type": "application/json"},
        method="GET" if data is None else "POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.loads(res.read().decode("utf-8"))


def is_cloud_name(name):
    return name.endswith(":cloud") or name.endswith("-cloud")


def discover_models():
    now = time.time()
    with _models_lock:
        cached = _models_cache["payload"]
        if cached is not None and now - _models_cache["at"] < MODEL_TTL:
            return cached
    try:
        tags = ollama_json("/api/tags").get("models", [])
    except Exception as err:  # noqa: BLE001 - reported to the page
        return {"models": [], "error": f"Ollama is not reachable at {OLLAMA}: {err}"}

    models = []
    for tag in tags:
        name = tag.get("name", "")
        if not name or is_cloud_name(name):
            continue
        try:
            info = ollama_json("/api/show", {"model": name})
        except Exception:
            continue
        caps = sorted(info.get("capabilities") or [])
        # Chat models advertise `completion`; System One decision models (nimble)
        # advertise `decision` and are NOT chat-capable. Both belong in the
        # catalog: the page narrows per node type (LLM/Agent on completion,
        # Decider on decision), so dropping one side hides a whole node class.
        if "completion" not in caps and "decision" not in caps:
            continue
        details = tag.get("details") or {}
        models.append(
            {
                "name": name,
                "capabilities": caps,
                "family": details.get("family", ""),
                "parameter_size": details.get("parameter_size", ""),
                "quantization": details.get("quantization_level", ""),
                "size": tag.get("size", 0),
            }
        )
    models.sort(key=lambda m: m["name"].lower())
    payload = {"models": models}
    with _models_lock:
        _models_cache["at"] = time.time()
        _models_cache["payload"] = payload
    return payload


def agents_runs_root():
    # Resolved at request time, never at import: pointing AGENTS_RUNS_DIR at a
    # moved evidence tree takes effect without a server restart.
    return Path(os.environ.get(AGENTS_RUNS_DIR_ENV) or "./agent-runs").expanduser()


def agents_templates_root():
    # Resolved at request time, never at import: pointing
    # AGENTS_OUTPUT_TEMPLATES_DIR at a moved template tree takes effect
    # without a server restart, exactly like AGENTS_RUNS_DIR above.
    return Path(os.environ.get(AGENTS_TEMPLATES_DIR_ENV) or "./output-templates").expanduser()


def agents_templates_rows():
    # A missing or unreadable directory is an empty listing, not an error: the
    # studio renders an "unavailable" hint from an empty list. Only whitelisted
    # *.json names reach the filesystem (the fullmatch above is the whole
    # guard), and one unparseable template degrades to an {"id", "parsed",
    # "error"} row instead of failing the listing.
    rows = []
    try:
        files = sorted(
            (e for e in agents_templates_root().iterdir()
             if not e.is_symlink() and e.is_file() and _AGENTS_TEMPLATE_FILE_RE.fullmatch(e.name)),
            key=lambda e: e.name,
        )
    except OSError:
        return rows
    for file in files:
        stem = file.name[:-len(".json")]
        try:
            row = json.loads(file.read_text(encoding="utf-8"))
            if not isinstance(row, dict) or not row:
                raise ValueError("template file is not a non-empty JSON object")
            row["id"] = str(row.get("id") or stem)
            row["parsed"] = True
            rows.append(row)
        except (OSError, ValueError) as exc:
            rows.append({"id": stem, "parsed": False, "error": f"{type(exc).__name__}: {exc}"})
    return rows


def agents_components_root():
    # Resolved at request time, never at import, like the trees above.
    return Path(os.environ.get(AGENTS_COMPONENTS_DIR_ENV) or str(ROOT / "components" / "agents")).expanduser()


def agents_components_rows():
    # Same contract as agents_templates_rows: a missing or unreadable
    # directory is an empty listing, only whitelisted names reach the
    # filesystem, and one unparseable definition degrades to its own
    # parsed:false row instead of failing the listing.
    rows = []
    try:
        files = sorted(
            (e for e in agents_components_root().iterdir()
             if not e.is_symlink() and e.is_file() and _AGENTS_COMPONENT_FILE_RE.fullmatch(e.name)),
            key=lambda e: e.name,
        )
    except OSError:
        return rows
    for file in files:
        stem = file.name[:-len(".json")]
        try:
            row = json.loads(file.read_text(encoding="utf-8"))
            if not isinstance(row, dict) or not row:
                raise ValueError("agent definition file is not a non-empty JSON object")
            row["id"] = str(row.get("id") or stem)
            row["parsed"] = True
            rows.append(row)
        except (OSError, ValueError) as exc:
            rows.append({"id": stem, "parsed": False, "error": f"{type(exc).__name__}: {exc}"})
    return rows


AGENTS_TEMPLATES_DIR_ENV = "AGENTS_TEMPLATES_DIR"


def agent_templates_root():
    # Resolved at request time, never at import, like the trees above.
    return Path(os.environ.get(AGENTS_TEMPLATES_DIR_ENV) or str(ROOT / "components" / "agent-templates")).expanduser()


def agent_templates_rows():
    # Same contract as agents_components_rows: a missing or unreadable
    # directory is an empty listing, and one unparseable template degrades
    # to its own parsed:false row instead of failing the listing.
    rows = []
    try:
        files = sorted(
            (e for e in agent_templates_root().iterdir()
             if not e.is_symlink() and e.is_file() and _AGENTS_COMPONENT_FILE_RE.fullmatch(e.name)),
            key=lambda e: e.name,
        )
    except OSError:
        return rows
    for file in files:
        stem = file.name[:-len(".json")]
        try:
            row = json.loads(file.read_text(encoding="utf-8"))
            if not isinstance(row, dict) or not row:
                raise ValueError("agent template file is not a non-empty JSON object")
            row["id"] = str(row.get("id") or stem)
            row["parsed"] = True
            rows.append(row)
        except (OSError, ValueError) as exc:
            rows.append({"id": stem, "parsed": False, "error": f"{type(exc).__name__}: {exc}"})
    return rows


def agents_component_graphs_root():
    # Resolved at request time, never at import; the default is the repo-local
    # agents-graphs directory whose *.graph.json exports are the subgraph
    # sources the studio composes against (AGENTS_COMPONENTS_GRAPHS_DIR
    # repoints it).
    return Path(os.environ.get(AGENTS_COMPONENTS_GRAPHS_DIR_ENV) or "./agent-graphs").expanduser()


def agents_component_graph_rows():
    # One row per*.graph.json: the graph *name* the file carries (falling back
    # to its stem). A file that will not parse stays in the listing as
    # parsed:false, so one broken export never hides the rest.
    rows = []
    try:
        files = sorted(
            (e for e in agents_component_graphs_root().iterdir()
             if not e.is_symlink() and e.is_file() and _AGENTS_COMPONENT_GRAPH_FILE_RE.fullmatch(e.name)),
            key=lambda e: e.name,
        )
    except OSError:
        return rows
    for file in files:
        stem = file.name[:-len(".graph.json")]
        try:
            row = json.loads(file.read_text(encoding="utf-8"))
            name = row.get("name") if isinstance(row, dict) else None
            rows.append({"name": str(name or stem), "file": file.name, "parsed": True})
        except (OSError, ValueError) as exc:
            rows.append({"name": stem, "file": file.name, "parsed": False, "error": f"{type(exc).__name__}: {exc}"})
    return rows


def agents_component_graph_row(name):
    # One whitelisted *.graph.json by its declared graph name or file stem.
    # The lookup runs against the listing rows (already restricted to
    # [A-Za-z0-9_-]{1,64}\.graph\.json filenames), so the request name never
    # reaches the filesystem as a path segment.
    for row in agents_component_graph_rows():
        if not row.get("parsed"):
            continue
        file_name = row.get("file") or ""
        stem = file_name[: -len(".graph.json")] if file_name.endswith(".graph.json") else file_name
        if name in (row.get("name"), stem):
            return row
    return None


def agents_component_graph(name):
    row = agents_component_graph_row(name)
    if row is None:
        return None
    file_name = row.get("file") or ""
    try:
        graph = json.loads((agents_component_graphs_root() / file_name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return graph if isinstance(graph, dict) else None


def save_agents_component_graph(name, graph):
    # Overwrite one already-listed *.graph.json atomically. The target file is
    # taken from the whitelisted listing row, never from the request name, and
    # the write goes through a sibling temp file so a reader never sees half.
    row = agents_component_graph_row(name)
    if row is None:
        return None
    file_name = row.get("file") or ""
    if not _AGENTS_COMPONENT_GRAPH_FILE_RE.fullmatch(file_name):
        return None
    root = agents_component_graphs_root()
    target = root / file_name
    if target.is_symlink() or not target.is_file():
        return None
    text = json.dumps(graph, indent=2, ensure_ascii=False) + "\n"
    with _component_graphs_lock:
        try:
            mode = target.stat().st_mode & 0o777
        except OSError:
            return None
        fd, tmp_name = tempfile.mkstemp(prefix=f".{file_name}.", suffix=".tmp", dir=str(root))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(text)
                fh.flush()
                os.fsync(fh.fileno())
            os.chmod(tmp_name, mode)
            os.replace(tmp_name, target)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
    return {"name": str(graph.get("name") or row.get("name") or name), "file": file_name}


def agents_run_kind(name):
    # fullmatch on the whitelists is the complete name guard; kinds only feed
    # the listing and the Content-Type choice.
    if _AGENTS_STAMP_RE.fullmatch(name):
        return "stamp"
    if _AGENTS_TRACE_RE.fullmatch(name):
        return "trace"
    if _AGENTS_ABORTED_RE.fullmatch(name):
        return "aborted"
    if name == "last.txt":
        return "last"
    return "other"


def agents_first_line(graph_dir):
    try:
        with open(graph_dir / "last.txt", "r", encoding="utf-8", errors="replace") as fh:
            line = fh.readline().strip()
    except OSError:
        return None
    return line or None


def agents_files_rows(graph_dir):
    named = []
    try:
        for entry in graph_dir.iterdir():
            # Symlinks stay out on purpose: the read-only panel never leaves
            # the evidence tree through a stray link.
            if entry.is_symlink() or not entry.is_file():
                continue
            try:
                named.append((entry.name, entry.stat()))
            except OSError:  # file vanished between the listing and the stat
                continue
    except OSError:
        return []
    named.sort(key=lambda item: (item[1].st_mtime_ns, item[0]), reverse=True)
    return [
        {
            "name": name,
            "kind": agents_run_kind(name),
            "size": st.st_size,
            "mtime": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(st.st_mtime)),
        }
        for name, st in named
    ]


class Handler(SimpleHTTPRequestHandler):
    server_version = "AgentGraphStudio/1.0"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    def end_headers(self):
        # Static assets (index.html, src/*.js) must never be served from the
        # browser cache: this is a local editor whose files change in place,
        # and a stale script renders against a fresh vocabulary (cards for
        # removed node types showed as "undefined"). API routes already set
        # no-store explicitly; add it here only when they have not.
        if not any(h.lower().startswith(b"cache-control") for h in self._headers_buffer):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self, max_bytes=MAX_BODY):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > max_bytes:
            self.send_json({"error": "request body missing or too large"}, 413)
            return None
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            self.send_json({"error": "request body is not JSON"}, 400)
            return None

    def start_ndjson(self):
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.close_connection = True
        self.end_headers()

    def ndjson_writer(self):
        closed = {"flag": False}

        def write_line(payload):
            if closed["flag"]:
                return
            try:
                text = json.dumps(payload, separators=(",", ":"), default=str) + "\n"
                self.wfile.write(text.encode("utf-8"))
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                closed["flag"] = True

        return write_line

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        if path == "/api/models":
            payload = discover_models()
            # Bridge-down is a server error, not an empty catalog: a 200 with
            # models: [] reads as "this machine has no chat models" and lets a
            # client wipe its catalog cache.
            self.send_json(payload, 502 if payload.get("error") else 200)
            return
        if path.startswith("/ollama/"):
            self.send_json({"error": "only /ollama/api/chat is exposed"}, 404)
            return
        if path == "/runs" or path == "/runs/":
            # Both spellings are intercepted before the static fall-through so a
            # bare GET /runs can never reach SimpleHTTPRequestHandler's
            # directory redirect or its HTML listing of runs/.
            runs_dir = ROOT / "runs"
            files = sorted(runs_dir.glob("*.jsonl"), reverse=True) if runs_dir.is_dir() else []
            rows = []
            for file in files:
                row = {
                    "run_id": file.name[: -len(".jsonl")],
                    "file": file.name,
                    "started": None,
                    "ended": None,
                    "records": None,
                }
                try:
                    lines = [ln for ln in file.read_bytes().split(b"\n") if ln.strip()]
                except OSError:  # file vanished between glob and read (retention prune)
                    lines = None
                if lines is not None:
                    row["records"] = len(lines)
                    if lines:
                        for key, line in (("started", lines[0]), ("ended", lines[-1])):
                            try:
                                rec = json.loads(line.decode("utf-8", "replace"))
                            except Exception:
                                rec = None
                            if isinstance(rec, dict):
                                row[key] = rec.get("ts")
                rows.append(row)
            self.send_json({"runs": rows})
            return
        if path.startswith("/runs/"):
            # Same interception: a run trace leaves the box only as its exact
            # stored bytes, never through the static handler.
            tail = path[len("/runs/") :]
            run_id = tail[: -len(".jsonl")] if tail.endswith(".jsonl") else None
            if (
                not (isinstance(run_id, str) and 1 <= len(run_id) <= 80)
                or set(run_id) - set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")
            ):
                self.send_json({"error": "not found"}, 404)
                return
            try:
                data = (ROOT / "runs" / f"{run_id}.jsonl").read_bytes()
            except OSError:
                self.send_json({"error": "not found"}, 404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return
        if path == "/agents/runs" or path.startswith("/agents/runs/"):
            # Same interception as /runs above: these read-only evidence routes
            # never reach the static handler's directory redirect or HTML
            # listing, even if a folder literally named agents/runs appears on
            # disk. Graph and file names are whitelisted (fullmatch) before any
            # filesystem access, so "/", "\\", ".." or whitespace in either
            # fails closed with a 404 below, never a static fall-through.
            segments = [seg for seg in path[len("/agents/runs") :].split("/") if seg]
            if len(segments) > 2:
                self.send_json({"error": "not found"}, 404)
                return
            if not segments:
                graphs = []
                try:
                    subs = sorted(
                        (e for e in agents_runs_root().iterdir() if not e.is_symlink() and e.is_dir()),
                        key=lambda e: e.name,
                    )
                except OSError:
                    subs = []
                for sub in subs:
                    if not _AGENTS_GRAPH_RE.fullmatch(sub.name):
                        continue  # a non-graph directory is simply not listed
                    # runs = distinct run timestamps with a stamp, trace or
                    # aborted record (a run aborted before its stamp still ran).
                    runs = set()
                    try:
                        for f in sub.iterdir():
                            if f.is_symlink() or not f.is_file():
                                continue
                            if agents_run_kind(f.name) in ("stamp", "trace", "aborted"):
                                runs.add(f.name.split(".", 1)[0])
                    except OSError:
                        pass  # a prune raced the listing; count what is left
                    graphs.append({"graph": sub.name, "runs": len(runs), "last": agents_first_line(sub)})
                self.send_json({"graphs": graphs})
                return
            graph = segments[0]
            if not _AGENTS_GRAPH_RE.fullmatch(graph):
                self.send_json({"error": "not found"}, 404)
                return
            if len(segments) == 1:
                graph_dir = agents_runs_root() / graph
                if not graph_dir.is_dir():
                    # A pattern-valid name that matches no graph directory is
                    # not an empty listing - it is a reference to nothing.
                    self.send_json({"error": "not found"}, 404)
                    return
                self.send_json({"graph": graph, "files": agents_files_rows(graph_dir)})
                return
            name = segments[1]
            ctype = {
                "stamp": "application/json",
                "trace": "application/x-ndjson",
                "aborted": "text/plain; charset=utf-8",
                "last": "text/plain; charset=utf-8",
            }.get(agents_run_kind(name))
            if ctype is None:
                self.send_json({"error": "not found"}, 404)
                return
            try:
                data = (agents_runs_root() / graph / name).read_bytes()
            except OSError:
                self.send_json({"error": "not found"}, 404)
                return
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return
        if path == "/output-templates" or path == "/output-templates/":
            # Same interception as /runs and /agents/runs above: this read-only
            # listing never reaches the static handler's directory redirect or
            # HTML listing, even if a file named output-templates appears here.
            self.send_json({"templates": agents_templates_rows()})
            return
        if path == "/components/agents" or path == "/components/agents/":
            # Same interception: a read-only listing that never reaches the
            # static fall-through, even if components/agents exists on disk.
            self.send_json({"agents": agents_components_rows()})
            return
        if path == "/components/agent-templates" or path == "/components/agent-templates/":
            # Same interception for parameterized agent templates.
            self.send_json({"templates": agent_templates_rows()})
            return
        if path == "/components/subgraphs" or path == "/components/subgraphs/":
            self.send_json({"subgraphs": agents_component_graph_rows()})
            return
        if path.startswith("/components/subgraphs/"):
            # Full design for the palette's Open action. The lookup is by the
            # listed graph name or file stem, never by joining the request
            # path to the graphs root.
            name = path[len("/components/subgraphs/") :]
            if not name or "/" in name:
                self.send_json({"error": "not found"}, 404)
                return
            graph = agents_component_graph(name)
            if graph is None:
                self.send_json({"error": "not found"}, 404)
                return
            self.send_json({"name": str(graph.get("name") or name), "graph": graph})
            return
        if any(part.startswith(".") for part in path.split("/") if part):
            self.send_error(404)
            return
        super().do_GET()

    def do_POST(self):
        path = unquote(urlparse(self.path).path)
        if path == "/run/execute":
            payload = self.read_json_body()
            if payload is None:
                return
            if not isinstance(payload, dict) or "graph" not in payload:
                self.send_json({"error": "body must be {graph, input}"}, 400)
                return
            input_value = payload.get("input", "")
            if input_value is None:
                input_value = ""
            if not isinstance(input_value, (str, dict)):
                self.send_json({"error": "input must be a string or object"}, 400)
                return
            try:
                executor, prepared = build_executor(payload["graph"], OLLAMA)
            except GraphValidationError as exc:
                self.send_json(
                    {"error": f"Graph validation failed: {exc}", "issues": exc.issues},
                    400,
                )
                return
            except ValueError as exc:
                self.send_json({"error": str(exc)}, 400)
                return
            self.start_ndjson()
            write_line = self.ndjson_writer()
            write_line({"type": "warnings", "warnings": prepared["warnings"]})
            run = GraphRun(
                executor,
                input_value,
                breakpoints=prepared["breakpoints"],
                on_event=lambda event: write_line({"type": "event", **event}),
            )
            try:
                run.run()
            except Exception as exc:  # noqa: BLE001 - reported over the open stream
                run.on_event = None
                write_line(
                    {
                        "type": "result",
                        "status": "error",
                        "error": str(exc),
                        "pending_human": None,
                        "pending_breakpoint": None,
                        "run_id": None,
                    }
                )
                return
            run.on_event = None
            paused = run.status in ("waiting_human", "waiting_breakpoint")
            run_id = _active_runs.put(run) if paused else None
            write_line(
                {
                    "type": "result",
                    "status": run.status,
                    "error": run.error,
                    "pending_human": run.pending_human,
                    "pending_breakpoint": run.pending_breakpoint,
                    "run_id": run_id,
                }
            )
            return
        if path == "/run/resume":
            payload = self.read_json_body()
            if payload is None:
                return
            if not isinstance(payload, dict):
                self.send_json({"error": "body must be a JSON object"}, 400)
                return
            run_id = payload.get("run_id")
            action = payload.get("action", "continue")
            notes = payload.get("notes", "")
            if not isinstance(run_id, str) or not run_id:
                self.send_json({"error": "run_id is required"}, 400)
                return
            if not isinstance(action, str) or not action:
                self.send_json({"error": "action must be a non-empty string"}, 400)
                return
            if notes is None:
                notes = ""
            if not isinstance(notes, str):
                self.send_json({"error": "notes must be a string"}, 400)
                return
            run = _active_runs.get(run_id)
            if run is None:
                self.send_json({"error": "run not found or expired"}, 404)
                return
            if run.status == "waiting_human" and run.pending_human is not None:
                node = run.executor.nodes[run.pending_human]
                allowed = node["config"].get("actions", ["approve", "edit", "reject"])
                if action not in allowed:
                    self.send_json({"error": f"unsupported human action {action!r}"}, 400)
                    return
            elif run.status == "waiting_breakpoint":
                if action not in ("continue", "approve"):
                    self.send_json({"error": f"unsupported breakpoint action {action!r}"}, 400)
                    return
            else:
                self.send_json({"error": f"run is not paused (status {run.status!r})"}, 409)
                return
            # Drop before resuming so a second concurrent resume cannot advance
            # the same run; re-store under the same id if it pauses again.
            _active_runs.drop(run_id)
            self.start_ndjson()
            write_line = self.ndjson_writer()
            run.on_event = lambda event: write_line({"type": "event", **event})
            try:
                run.resume(action, notes)
            except Exception as exc:  # noqa: BLE001 - reported over the open stream
                run.on_event = None
                write_line(
                    {
                        "type": "result",
                        "status": "error",
                        "error": str(exc),
                        "pending_human": None,
                        "pending_breakpoint": None,
                        "run_id": None,
                    }
                )
                return
            run.on_event = None
            paused = run.status in ("waiting_human", "waiting_breakpoint")
            stored_id = _active_runs.put(run, run_id) if paused else None
            write_line(
                {
                    "type": "result",
                    "status": run.status,
                    "error": run.error,
                    "pending_human": run.pending_human,
                    "pending_breakpoint": run.pending_breakpoint,
                    "run_id": stored_id,
                }
            )
            return
        if path.startswith("/components/subgraphs/"):
            # Save-back: overwrite one listed finance *.graph.json. The target
            # is resolved through the whitelisted listing rows, so a traversal
            # or unknown name 404s before touching the filesystem.
            name = path[len("/components/subgraphs/") :]
            if not name or "/" in name:
                self.send_json({"error": "not found"}, 404)
                return
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_BODY:
                self.send_json({"error": "request body missing or too large"}, 413)
                return
            raw = self.rfile.read(length)
            try:
                payload = json.loads(raw.decode("utf-8"))
            except Exception:
                self.send_json({"error": "request body is not JSON"}, 400)
                return
            graph = payload.get("graph") if isinstance(payload, dict) else None
            if (
                not isinstance(graph, dict)
                or not isinstance(graph.get("nodes"), list)
                or not isinstance(graph.get("edges"), list)
                or not isinstance(graph.get("name"), str)
                or not graph["name"].strip()
            ):
                self.send_json(
                    {"error": "body must be {graph: {name: str, nodes: [...], edges: [...]}}"},
                    400,
                )
                return
            try:
                saved = save_agents_component_graph(name, graph)
            except OSError as exc:
                self.send_json({"error": f"could not write graph: {exc}"}, 500)
                return
            if saved is None:
                self.send_json({"error": "not found"}, 404)
                return
            self.send_json({"ok": True, **saved})
            return
        if path == "/systemone":
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_BODY:
                self.send_json({"error": "request body missing or too large"}, 413)
                return
            raw = self.rfile.read(length)
            try:
                spec = json.loads(raw.decode("utf-8"))
            except Exception:
                self.send_json({"error": "request body is not JSON"}, 400)
                return
            # same exclusion as /ollama/api/chat: the studio runs local models
            # only, and the bridge refuses the request before it reaches the daemon
            if (
                isinstance(spec, dict)
                and isinstance(spec.get("model"), str)
                and is_cloud_name(spec["model"].strip())
            ):
                self.send_json({"error": "cloud models are not available in this local studio"}, 400)
                return
            try:
                req = urllib.request.Request(
                    OLLAMA + "/v1/systemone",
                    data=raw,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=120) as res:
                    body = res.read()
                self.send_json(json.loads(body.decode("utf-8")))
            except urllib.error.HTTPError as err:
                detail = err.read().decode("utf-8", "replace")
                try:
                    parsed = json.loads(detail)
                except Exception:
                    parsed = {"error": detail or str(err)}
                # The daemon's own rejection is forwarded with its status: a bad
                # request shape is a caller bug, not an outage, and the page
                # reads the reason.
                self.send_json(parsed, err.code)
            except Exception as err:  # noqa: BLE001 - reported to the page
                self.send_json({"error": f"Ollama System-One request failed: {err}"}, 502)
            return
        if path == "/runs/records":
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_TRACE_BODY:
                self.send_json({"error": "request body missing or too large"}, 413)
                return
            raw = self.rfile.read(length)
            try:
                rec = json.loads(raw.decode("utf-8"))
            except Exception:
                self.send_json({"error": "request body is not JSON"}, 400)
                return
            run_id = rec.get("run_id") if isinstance(rec, dict) else None
            if (
                not (isinstance(run_id, str) and 1 <= len(run_id) <= 80)
                or set(run_id) - set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")
                or not (isinstance(rec.get("seq"), int) and rec["seq"] >= 0)
            ):
                self.send_json({"error": "invalid run record: run_id must match ^[A-Za-z0-9_-]{1,80}$ and seq must be an int >= 0"}, 400)
                return
            with _runs_lock:
                runs_dir = ROOT / "runs"
                os.makedirs(runs_dir, exist_ok=True)
                with open(runs_dir / f"{run_id}.jsonl", "a", encoding="utf-8") as fh:
                    fh.write(json.dumps(rec, separators=(",", ":")) + "\n")
                    fh.flush()
                prune_runs(runs_dir)
            self.send_json({"ok": True, "file": f"{run_id}.jsonl"})
            return
        if path != "/ollama/api/chat":
            self.send_json({"error": "not found"}, 404)
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            self.send_json({"error": "request body missing or too large"}, 413)
            return
        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            self.send_json({"error": "request body is not JSON"}, 400)
            return
        if not isinstance(payload, dict) or not payload.get("model"):
            self.send_json({"error": "a model name is required"}, 400)
            return
        model = payload["model"]
        if not isinstance(model, str) or is_cloud_name(model.strip()):
            self.send_json({"error": "cloud models are not available in this local studio"}, 400)
            return
        payload["model"] = model.strip()
        payload["stream"] = False
        try:
            data = json.dumps(payload).encode("utf-8")
            req = urllib.request.Request(
                OLLAMA + "/api/chat",
                data=data,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=300) as res:
                body = res.read()
            self.send_json(json.loads(body.decode("utf-8")))
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", "replace")
            try:
                parsed = json.loads(detail)
            except Exception:
                parsed = {"error": detail or str(err)}
            self.send_json(parsed, err.code)
        except Exception as err:  # noqa: BLE001 - reported to the page
            self.send_json({"error": f"Ollama request failed: {err}"}, 502)


def main():
    parser = argparse.ArgumentParser(description="Serve the studio and local model bridge")
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    url = f"http://{args.host}:{args.port}/"
    print(f"Agent Graph Studio: {url}")
    print(f"Ollama bridge:      {OLLAMA} (models discovered on /api/models)")
    print("Ctrl-C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
