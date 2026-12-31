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
import hashlib
import json
import os
import re
import socket
import subprocess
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
from server.memory_vault import ItemNotFound, MemoryVault, VaultError
from server.studio_run import RunStore, build_executor

ROOT = Path(__file__).resolve().parent
OLLAMA = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/")
MAX_BODY = 4 * 1024 * 1024
MAX_TRACE_BODY = 256 * 1024  # run-trace records stay small; rejects runaway bodies
MODEL_TTL = 120.0
MEMORY_VAULT = MemoryVault()
_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
_API_GET_PREFIXES = ("/api/", "/runs", "/output-templates", "/components/", "/agents/")

_SERVED_STATIC_PREFIXES = ("src/", "styles/")


def _static_served(path: str) -> bool:
    """True for the only non-API paths the browser needs: the app itself.

    The studio is a local editor whose files change in place; serving the
    whole tree would also expose runtime data (``data/``, ``runs/``) and
    source that is not part of the page (``server/``, ``tests/``), so the
    static fall-through serves the allowlisted prefixes and nothing else.
    """
    if path in ("/", "/index.html"):
        return True
    return path.lstrip("/").startswith(_SERVED_STATIC_PREFIXES)

FRONTEND_PARTS = ("index.html", "src", "styles")
SERVER_PARTS = ("serve.py", "server")
RELOAD_POLL_SECONDS = 1.0

_models_cache = {"at": 0.0, "payload": None}
_models_lock = threading.Lock()
_runs_lock = threading.Lock()  # serializes appends and retention on runs/*.jsonl
_component_graphs_lock = threading.Lock()  # serializes save-back writes to finance graphs
_active_runs = RunStore(  # paused real executions awaiting /run/resume
    path=ROOT / "runs" / "active",
    rebuild=lambda graph: build_executor(graph, OLLAMA, memory=MEMORY_VAULT)[0],
)
_RUN_CLIENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_live_runs: dict[str, threading.Event] = {}
_live_runs_lock = threading.Lock()
_run_control_lock = threading.Lock()  # serializes resume/interrupt against the paused store


def _valid_client_id(value):
    return isinstance(value, str) and bool(_RUN_CLIENT_ID_RE.fullmatch(value))


def _loopback_host(value):
    if not isinstance(value, str) or not value.strip():
        return False
    try:
        host = urlparse("//" + value.strip()).hostname
    except ValueError:
        return False
    return (host or "").lower() in _LOOPBACK_HOSTS


def _loopback_origin(value):
    try:
        parsed = urlparse(value)
    except ValueError:
        return False
    return parsed.scheme in ("http", "https") and (parsed.hostname or "").lower() in _LOOPBACK_HOSTS


def _register_live_run(client_id):
    if not client_id:
        return None
    event = threading.Event()
    with _live_runs_lock:
        prior = _live_runs.get(client_id)
        if prior is not None:
            prior.set()
        _live_runs[client_id] = event
    return event


def _unregister_live_run(client_id, event):
    if not client_id or event is None:
        return
    with _live_runs_lock:
        if _live_runs.get(client_id) is event:
            _live_runs.pop(client_id, None)


def _interrupt_live_run(client_id):
    if not client_id:
        return False
    with _live_runs_lock:
        event = _live_runs.get(client_id)
        if event is None:
            return False
        event.set()
    return True


def _store_paused_run(run, cancel_event, run_id=None):
    paused = run.status in ("waiting_human", "waiting_ask", "waiting_breakpoint")
    if paused and cancel_event is not None and cancel_event.is_set():
        run.status = "interrupted"
        run.pending_human = None
        run.pending_ask = None
        run.pending_breakpoint = None
        run._after_human = None
        run._after_ask = None
        paused = False
    return _active_runs.put(run, run_id) if paused else None

# Set only across our own execv reload: the new process adopts this listening
# socket instead of binding a new one, so connections queued during the reload
# stay open and are served once the fresh process starts accepting.
LISTEN_FD_ENV = "AGS_LISTEN_FD"
AUTO_RELOAD = False


class StudioHTTPServer(ThreadingHTTPServer):
    """HTTPServer that can adopt an inherited listen socket and count connections."""

    daemon_threads = True
    # Room for browser bursts that arrive while accepts are paused for a reload.
    request_queue_size = 128

    def __init__(self, server_address, RequestHandlerClass, listen_socket=None):
        self._connections_idle = threading.Condition()
        self._connections_active = 0
        if listen_socket is None:
            super().__init__(server_address, RequestHandlerClass)
            return
        super().__init__(server_address, RequestHandlerClass, bind_and_activate=False)
        spare = self.socket
        self.socket = listen_socket
        spare.close()
        self.server_address = listen_socket.getsockname()
        host, port = self.server_address[:2]
        self.server_name = socket.getfqdn(host)
        self.server_port = port

    def process_request(self, request, client_address):
        with self._connections_idle:
            self._connections_active += 1
        try:
            super().process_request(request, client_address)
        except Exception:
            with self._connections_idle:
                self._connections_active -= 1
                if self._connections_active == 0:
                    self._connections_idle.notify_all()
            raise

    def shutdown_request(self, request):
        try:
            super().shutdown_request(request)
        finally:
            with self._connections_idle:
                self._connections_active -= 1
                if self._connections_active == 0:
                    self._connections_idle.notify_all()

    def wait_for_connections_idle(self, stop_event=None):
        with self._connections_idle:
            while self._connections_active and not (stop_event and stop_event.is_set()):
                self._connections_idle.wait(timeout=0.5)
            return self._connections_active


def frontend_build(root=ROOT):
    """Fingerprint the served front-end files (index.html, src/, styles/).

    The served page stamps this into a meta tag and polls /api/build. When the
    fingerprint changes under an open tab, the page knows it is running old JS
    (a tab left open across an update kept sending Chat through the pre-real
    execution code) and asks for a reload instead of running stale handlers.
    """
    digest = hashlib.sha256()
    base = Path(root)
    for rel in FRONTEND_PARTS:
        target = base / rel
        if target.is_file():
            files = [target]
        elif target.is_dir():
            files = sorted(
                p for p in target.rglob("*")
                if p.is_file()
                and not any(part.startswith(".") or part == "__pycache__" for part in p.relative_to(base).parts)
            )
        else:
            files = []
        for file in files:
            digest.update(file.relative_to(base).as_posix().encode("utf-8"))
            digest.update(b"\0")
            digest.update(file.read_bytes())
            digest.update(b"\0")
    return digest.hexdigest()[:16]


def prune_runs(runs_dir, keep=200):
    """Delete the oldest *.jsonl run traces when the directory exceeds keep files."""
    files = sorted(Path(runs_dir).glob("*.jsonl"))
    while len(files) > keep:
        files.pop(0).unlink()


def server_source_build(root=ROOT):
    """Fingerprint backend Python sources watched by the auto-reload thread."""
    digest = hashlib.sha256()
    base = Path(root)
    for rel in SERVER_PARTS:
        target = base / rel
        if target.is_file():
            files = [target]
        elif target.is_dir():
            files = sorted(
                p for p in target.rglob("*.py")
                if p.is_file()
                and not any(part.startswith(".") or part == "__pycache__" for part in p.relative_to(base).parts)
            )
        else:
            files = []
        for file in files:
            digest.update(file.relative_to(base).as_posix().encode("utf-8"))
            digest.update(b"\0")
            digest.update(file.read_bytes())
            digest.update(b"\0")
    return digest.hexdigest()[:16]


SERVER_BUILD = server_source_build()
SERVER_STARTED = time.time()


def validate_server_sources(root=ROOT):
    """Check that the edited backend imports before re-execing into it.

    A syntax or import error seen mid-save must leave the running server alive
    on the last good code; the file's next change tries again.
    """
    try:
        proc = subprocess.run(
            [sys.executable, "-c", "import serve, server.executor, server.studio_run"],
            cwd=str(root),
            capture_output=True,
            text=True,
            timeout=20,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        print(f"Auto-reload skipped: could not validate backend: {exc}", file=sys.stderr, flush=True)
        return False
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip().splitlines()
        reason = detail[-1] if detail else f"exit status {proc.returncode}"
        print(f"Auto-reload skipped: backend does not import: {reason}", file=sys.stderr, flush=True)
        return False
    return True


def watch_server_sources(server, stop_event, reload_event, decision_event, poll=RELOAD_POLL_SECONDS):
    """Watch backend Python files and reload by exec'ing a fresh server.

    The listening socket stays open across the reload while accepts pause:
    connections arriving during drain/validation queue in the kernel backlog
    and are served by the next process instead of being refused.
    """
    # Start from the build this process loaded, not a fresh disk scan: a change
    # saved during startup must still trigger a reload.
    last = SERVER_BUILD
    while not stop_event.wait(poll):
        try:
            stamp = server_source_build()
        except OSError:
            continue
        if stamp == last:
            continue
        last = stamp
        # Validate while the current server is still accepting, so a syntax
        # error costs nothing and clients never notice.
        try:
            valid = validate_server_sources()
        except Exception as exc:  # noqa: BLE001 - reported as a skipped reload
            print(f"Auto-reload skipped: validation failed: {exc}", file=sys.stderr, flush=True)
            valid = False
        if not valid:
            continue
        # Stop accepting new connections without closing the listening socket:
        # arrivals now queue in the backlog for the next process to pick up.
        server.shutdown()
        print(f"Backend source changed ({stamp[:8]}); draining active requests.", flush=True)
        server.wait_for_connections_idle(stop_event)
        if stop_event.is_set():
            decision_event.set()
            return
        # Re-validate after the drain in case a save landed while waiting. If
        # it broke the tree, resume the old server instead of exec'ing into it.
        try:
            valid = validate_server_sources()
        except Exception as exc:  # noqa: BLE001 - reported as a skipped reload
            print(f"Auto-reload skipped: validation failed: {exc}", file=sys.stderr, flush=True)
            valid = False
        if not valid:
            decision_event.set()
            continue
        print(f"Backend source changed ({stamp[:8]}); reloading server.", flush=True)
        reload_event.set()
        decision_event.set()
        return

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

# Production monitor under /agents/monitor and /agents/store/<collection>
# (plan docs/plans/2026-12-29-production-monitor.md). Same guard philosophy as
# the routes above: fullmatch whitelists before any filesystem access, roots
# resolved per request (never at import), Cache-Control: no-store, zero
# writes — the evidence store stays read-only for the studio.
AGENTS_STORE_DIR_ENV = "AGENTS_STORE_DIR"
_AGENTS_STORE_COLLECTION_RE = re.compile(r"(?:briefs|verdicts|parked)")
# The file behind each collection is taken from this mapping, never joined
# from the request string: even the whitelisted collections can only resolve
# into this fixed subtree.
AGENTS_STORE_FILES = {
    "briefs": "briefs.jsonl",
    "verdicts": "verdicts.jsonl",
    "parked": "research/parked.jsonl",
}
_AGENTS_STORE_TAIL_BYTES = 256 * 1024
_AGENTS_STORE_MAX_ITEMS = 300

# Escalation vocabulary mirror of the production harness's notify helper
# ("failed" / "waiting" / "stale"; NOPROPOSAL is never an escalation, and a
# never-run graph is a missing install, not a lapse). The studio is
# stdlib-only and must not import production-harness code, so these two
# constants are a courtesy duplicate — if notify.py's horizon changes, this
# mirror moves with a note in the plan doc. The weekly-slot staleness check
# notify.py performs is replaced by an age heuristic (§5.3): every completed
# tick — NOPROPOSAL included — rewrites last.txt, so an honest stop cannot
# false-positive stale and a moved cadence slot cannot silence the word.
AGENTS_MONITOR_WAITING_MAX_DAYS = 14
AGENTS_MONITOR_STALE_DAYS = 8
# A run is identified by run_id (the run's start ts), not by the stamp file's
# name (the run's end ts): 20261221T080115Z.json pairs with run_id
# 20261221T080055Z.
_AGENTS_RUN_TS_RE = re.compile(r"\d{8}T\d{6}Z")
# Only the newest N stamps are re-parsed for their run_id on a monitor
# request; older stamps beyond the cap contribute their file stem, so a long
# history cannot turn a read-only listing into a stamp re-read.
_AGENTS_MONITOR_STAMP_PARSE_CAP = 40
_AGENTS_ATTENTION_RANK = {"failed": 0, "waiting": 1, "stale": 2}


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


def _agents_file_stats(graph_dir):
    """(name, stat) for symlink-free regular files, newest first. A file that
    vanished between the listing and its stat is skipped; an unreadable
    directory is an empty listing, never an error."""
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
    return named


def agents_store_root():
    # Resolved at request time, never at import: pointing AGENTS_STORE_DIR at
    # a moved store tree takes effect without a server restart, exactly like
    # AGENTS_RUNS_DIR above (the store root holds the JSONL evidence files and
    # research/notified.json; runs/ sits inside it but has its own resolver,
    # because /agents/runs predates the store and keeps its own env var).
    return Path(os.environ.get(AGENTS_STORE_DIR_ENV) or "./agent-store").expanduser()


def agents_store_rows(collection):
    """One store collection's items, newest first, tail-capped.

    JSONL stores append, so the newest item is the last line; reading a
    bounded tail keeps a long store file from loading whole on every view.
    One unparseable line degrades to {"parsed": False, "raw": <line>} instead
    of failing the listing (same per-row contract as the templates route);
    a missing or unreadable file degrades to an empty listing, never an error.
    """
    file = agents_store_root() / AGENTS_STORE_FILES[collection]
    data = b""
    size = 0
    try:
        # Symlinks stay out on purpose: the read-only panel never leaves the
        # store tree through a stray link.
        if not file.is_symlink() and file.is_file():
            size = file.stat().st_size
            with open(file, "rb") as fh:
                if size > _AGENTS_STORE_TAIL_BYTES:
                    fh.seek(-_AGENTS_STORE_TAIL_BYTES, os.SEEK_END)
                data = fh.read(_AGENTS_STORE_TAIL_BYTES)
    except OSError:
        return str(file), [], False
    if size > _AGENTS_STORE_TAIL_BYTES and b"\n" in data:
        data = data[data.index(b"\n") + 1:]  # drop the cut first line
    rows = []
    for raw_line in data.split(b"\n"):
        text = raw_line.decode("utf-8", "replace").strip()
        if not text:
            continue
        try:
            row = json.loads(text)
            if not isinstance(row, dict):
                raise ValueError("store line is not a JSON object")
            row["parsed"] = True
            rows.append(row)
        except ValueError as exc:
            rows.append({"parsed": False, "raw": text, "error": f"{type(exc).__name__}"})
    truncated = size > _AGENTS_STORE_TAIL_BYTES or len(rows) > _AGENTS_STORE_MAX_ITEMS
    return str(file), list(reversed(rows))[:_AGENTS_STORE_MAX_ITEMS], truncated


def agents_newest_stamp(graph_dir):
    """Newest whitelisted stamp as (name, parsed json, mtime ISO); a missing
    or unreadable stamp degrades to (None, None, None). The stamp file name
    carries the run's end ts, so the newest NAME is the newest stamp — a
    deterministic read that no stat race can make lie."""
    newest = None
    for name, st in _agents_file_stats(graph_dir):
        if _AGENTS_STAMP_RE.fullmatch(name):
            if newest is None or name > newest[0]:
                newest = (name, st)
    if newest is None:
        return None, None, None
    name = newest[0]
    payload = None
    try:
        parsed = json.loads((graph_dir / name).read_text(encoding="utf-8"))
        if isinstance(parsed, dict):
            payload = parsed
    except (OSError, ValueError):
        payload = None
    return name, payload, time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(newest[1].st_mtime))


def agents_stamp_run_id(name, stamp):
    """A stamp's run identity: the JSON's run_id (the run's start ts), else the
    stamp file's stem (the run's end ts) when the JSON is unreadable/absent —
    the deep-link resolver accepts either spelling."""
    if isinstance(stamp, dict) and isinstance(stamp.get("run_id"), str) \
            and _AGENTS_RUN_TS_RE.fullmatch(stamp["run_id"]):
        return stamp["run_id"]
    if isinstance(name, str) and name.endswith(".json"):
        return name[: -len(".json")]
    return None


def agents_status_word(stamp, last_line):
    """Production truth first: the stamp's own stamp_line word. A
    NOPROPOSAL honest stop stamps finished:false (S135), so the line word —
    not finished/awaiting_review — is the truth the monitor shows; and an
    honest_stop:true stamp reads neutral NOPROPOSAL even when the line word
    got a 'FAILED' prefix. Falls back to awaiting_review / finished, then to
    the last.txt line's own first token; anything unparseable is unknown."""
    if isinstance(stamp, dict):
        if stamp.get("honest_stop") is True:
            return "NOPROPOSAL"
        line = stamp.get("stamp_line")
        if isinstance(line, str) and line.strip():
            return line.strip().split(" ")[0]
        if stamp.get("awaiting_review") is True:
            return "WAITING"
        if stamp.get("finished") is True:
            return "OK"
        if stamp.get("finished") is False:
            return "FAILED"
    text = str(last_line or "").strip()
    return text.split(" ")[0] if text else "unknown"


def agents_runs_set(graph_dir):
    """The set of distinct run ids, sorted: trace and aborted rows contribute
    their stems; stamp rows contribute their JSON's run_id (their stem when
    beyond the parse cap or unreadable). One run that wrote a stamp AND a
    trace is one run — the set is what openRef resolves deep links against."""
    run_ids = set()
    parsed = 0
    for name, _st in _agents_file_stats(graph_dir):
        kind = agents_run_kind(name)
        if kind == "trace":
            run_ids.add(name[: -len(".trace.jsonl")])
        elif kind == "aborted":
            run_ids.add(name[: -len(".aborted.txt")])
        elif kind == "stamp":
            run_id = None
            if parsed < _AGENTS_MONITOR_STAMP_PARSE_CAP:
                try:
                    stamp = json.loads((graph_dir / name).read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    stamp = None
                parsed += 1
                if isinstance(stamp, dict) and isinstance(stamp.get("run_id"), str) \
                        and _AGENTS_RUN_TS_RE.fullmatch(stamp["run_id"]):
                    run_id = stamp["run_id"]
            run_ids.add(run_id or name[: -len(".json")])
    return sorted(run_ids)


def agents_escalation_rows(graphs, ledger):
    """Escalation rows for the monitor: the same findings notify.escalations()
    pages for, enriched with the ids a deep link needs (stamp name, run_id,
    trace) and the suppression time every dialog recorded
    (research/notified.json, keyed graph:kind). Read-only mirror of the
    notification's own vocabulary (see the constants above)."""
    rows = []
    for row in graphs:
        graph = row["graph"]
        line = str(row.get("last_line") or "")
        word = line.split(" ")[0] if line.strip() else ""
        age = row["age_days"]
        kind = None
        days = None
        if word == "FAILED":
            # A failed run is loud regardless of age (notify's first branch has
            # no age test; standing faults rate-limit through the ledger).
            kind = "failed"
        elif word == "WAITING" and age is not None and age > AGENTS_MONITOR_WAITING_MAX_DAYS:
            # A dangling review gate: nobody inside the studio can resolve it.
            kind = "waiting"
            days = age
        elif age is not None and age > AGENTS_MONITOR_STALE_DAYS:
            # No completed tick rewrote the graph in > 1 slot width: the
            # cadence stopped running (any stamp word — the rewrites are what
            # prove a cadence alive).
            kind = "stale"
            days = age
        if kind is None:
            continue
        stamp = row["stamp"] if isinstance(row.get("stamp"), dict) else None
        trace = stamp.get("trace") if stamp else None
        rows.append({
            "graph": graph,
            "kind": kind,
            "detail": line if line else None,
            "days": days,
            "stamp": row.get("last_stamp"),
            "run_id": agents_stamp_run_id(row.get("last_stamp"), stamp),
            "artifact_rel": f"{graph}/last.txt",
            "stamp_path": f"{graph}/{row['last_stamp']}" if row.get("last_stamp") else None,
            "trace_path": trace if isinstance(trace, str) and trace else None,
            "announced": ledger.get(f"{graph}:{kind}") if isinstance(ledger, dict) else None,
        })
    rank = {"failed": 0, "waiting": 1, "stale": 2}
    rows.sort(key=lambda r: (rank[r["kind"]], r["graph"]))
    return rows


def agents_monitor_payload():
    """One-request discovery summary for the Production tab: per graph the run
    count, the current status word, the newest stamp (parsed) and the verbatim
    last line — plus the escalation rows (attention-first) and the
    announcement ledger, so the UI banner can show what was already
    announced. No polling: one fetch per view entry and per Refresh click."""
    root = agents_runs_root()
    ledger = {}
    ledger_file = agents_store_root() / "research" / "notified.json"
    try:
        if not ledger_file.is_symlink() and ledger_file.is_file():
            raw = json.loads(ledger_file.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                ledger = raw
    except (OSError, ValueError):
        ledger = {}
    now = time.time()
    graphs = []
    try:
        subs = sorted((e for e in root.iterdir() if not e.is_symlink() and e.is_dir()),
                      key=lambda e: e.name)
    except OSError:
        subs = []
    for sub in subs:
        if not _AGENTS_GRAPH_RE.fullmatch(sub.name):
            continue  # a non-graph directory under root is simply not listed
        line = agents_first_line(sub)
        stamp_name, stamp, stamp_mtime = agents_newest_stamp(sub)
        age_days = None
        try:
            age_days = round((now - (sub / "last.txt").stat().st_mtime) / 86400.0, 2)
        except OSError:
            age_days = None  # a never-run graph: an install question, not a lapse
        run_ids = agents_runs_set(sub)
        graphs.append({
            "graph": sub.name,
            "runs": len(run_ids),
            "run_ids": run_ids,
            "status": agents_status_word(stamp, line),
            "last_stamp": stamp_name,
            "last_stamp_mtime": stamp_mtime,
            "stamp": stamp,
            "last_line": line,
            "age_days": age_days,
        })
    escalations = agents_escalation_rows(graphs, ledger)
    kind_of = {row["graph"]: row["kind"] for row in escalations}
    graphs.sort(key=lambda row: (_AGENTS_ATTENTION_RANK.get(kind_of.get(row["graph"]), 3),
                                 row["graph"]))
    return {"root": str(root), "graphs": graphs, "escalations": escalations,
            "alerts_ledger": ledger}


def agents_files_rows(graph_dir):
    named = _agents_file_stats(graph_dir)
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

    def loopback_gate(self):
        """Host/Origin gate for every API route, static fall-through excepted.

        A request whose Host is not loopback reads as a DNS-rebinding
        attempt (an attacker's domain resolves to 127.0.0.1, so the
        connection is local but the page is foreign). A same-origin
        browser POST always carries a loopback Origin; curl and other
        local clients may omit the Origin header entirely.
        """
        if not _loopback_host(self.headers.get("Host")):
            self.send_json({"error": "loopback-only API"}, 403)
            return False
        origin = self.headers.get("Origin")
        if origin and not _loopback_origin(origin):
            self.send_json({"error": "loopback-only API"}, 403)
            return False
        return True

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

    def serve_index(self):
        try:
            html = (ROOT / "index.html").read_text(encoding="utf-8")
        except OSError:
            self.send_error(404)
            return
        tag = f'<meta name="ags-build" content="{frontend_build()}">'
        if "</head>" in html:
            html = html.replace("</head>", f"  {tag}\n</head>", 1)
        else:
            html = html.replace("<body", f"{tag}\n<body", 1)
        body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        if path in ("/", "/index.html"):
            self.serve_index()
            return
        if path.startswith(_API_GET_PREFIXES) and not self.loopback_gate():
            return
        if path == "/api/build":
            self.send_json(
                {
                    "build": frontend_build(),
                    "server_build": SERVER_BUILD,
                    "started": SERVER_STARTED,
                    "auto_reload": AUTO_RELOAD,
                }
            )
            return
        if path == "/api/models":
            payload = discover_models()
            # Bridge-down is a server error, not an empty catalog: a 200 with
            # models: [] reads as "this machine has no chat models" and lets a
            # client wipe its catalog cache.
            self.send_json(payload, 502 if payload.get("error") else 200)
            return
        if path == "/api/memory":
            try:
                listing = MEMORY_VAULT.list_items()
            except VaultError as exc:
                self.send_json({"error": str(exc)}, 500)
                return
            self.send_json({"path": str(MEMORY_VAULT.path), **listing})
            return
        if path == "/api/memory/export":
            try:
                body = json.dumps(MEMORY_VAULT.export(), indent=2).encode("utf-8")
            except VaultError as exc:
                self.send_json({"error": str(exc)}, 400)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Disposition", 'attachment; filename="memory.vault.json"')
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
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
        if path == "/agents/monitor":
            # Read-only discovery summary for the Production tab. One request
            # per view entry, never a polling loop.
            self.send_json(agents_monitor_payload())
            return
        if path.startswith("/agents/store/"):
            # Read-only JSONL store views (briefs / verdicts / parked). The
            # collection only reaches the file via the AGENTS_STORE_FILES
            # mapping, never by joining the request string.
            collection = path[len("/agents/store/"):]
            if not _AGENTS_STORE_COLLECTION_RE.fullmatch(collection):
                self.send_json({"error": "not found"}, 404)
                return
            file, rows, truncated = agents_store_rows(collection)
            self.send_json({
                "collection": collection,
                "file": file,
                "items": rows,
                "truncated": truncated,
            })
            return
        if not _static_served(path):
            self.send_error(404)
            return
        if any(part.startswith(".") for part in path.split("/") if part):
            self.send_error(404)
            return
        super().do_GET()

    def do_HEAD(self):
        path = unquote(urlparse(self.path).path)
        # HEAD mirrors the GET allowlist: existence probes against runtime
        # data or server source must 404, not return header-only 200s.
        if not _static_served(path) and path not in ("/", "/index.html"):
            self.send_error(404)
            return
        super().do_HEAD()

    def do_POST(self):
        path = unquote(urlparse(self.path).path)
        if not self.loopback_gate():
            return
        if path == "/api/memory/items":
            payload = self.read_json_body()
            if payload is None:
                return
            if not isinstance(payload, dict):
                self.send_json({"error": "body must be a JSON object"}, 400)
                return
            try:
                result = MEMORY_VAULT.add(payload)
            except VaultError as exc:
                self.send_json({"error": str(exc)}, 400)
                return
            self.send_json({"ok": True, **result})
            return
        if path == "/api/memory/import":
            payload = self.read_json_body()
            if payload is None:
                return
            if not isinstance(payload, dict):
                self.send_json({"error": "body must be a JSON object"}, 400)
                return
            vault_payload = payload.get("vault") if "vault" in payload else payload
            mode = payload.get("mode", "merge")
            confirm = bool(payload.get("confirm", False))
            try:
                summary = MEMORY_VAULT.import_vault(vault_payload, mode=mode, confirm=confirm)
            except VaultError as exc:
                self.send_json({"error": str(exc)}, 400)
                return
            self.send_json({"ok": True, **summary})
            return
        if path == "/api/memory/reveal":
            target = Path(MEMORY_VAULT.path)
            revealed = "file"
            if not target.exists():
                revealed = "folder"
                target = target.parent
                try:
                    target.mkdir(parents=True, exist_ok=True)
                except OSError as exc:
                    self.send_json({"error": f"could not open memory folder: {exc}"}, 500)
                    return
            if sys.platform != "darwin":
                self.send_json({"error": "Reveal in Finder is only available on macOS"}, 500)
                return
            try:
                subprocess.Popen(
                    ["open", "-R", str(target)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    start_new_session=True,
                )
            except OSError as exc:
                self.send_json({"error": f"could not reveal memory file: {exc}"}, 500)
                return
            self.send_json({"ok": True, "revealed": revealed})
            return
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
            client_id = payload.get("client_id")
            if client_id is not None and not _valid_client_id(client_id):
                self.send_json({"error": "client_id must be 1-128 letters, digits, '_' or '-'"}, 400)
                return
            cancel_event = _register_live_run(client_id) if client_id else None
            try:
                try:
                    executor, prepared = build_executor(
                        payload["graph"], OLLAMA, memory=MEMORY_VAULT
                    )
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
                    cancel_event=cancel_event,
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
                            "pending_ask": None,
                            "pending_breakpoint": None,
                            "memory_used": [],
                            "run_id": None,
                        }
                    )
                    return
                run.on_event = None
                run_id = _store_paused_run(run, cancel_event)
                write_line(
                    {
                        "type": "result",
                        "status": run.status,
                        "error": run.error,
                        "pending_human": run.pending_human,
                        "pending_ask": run.pending_ask,
                        "pending_breakpoint": run.pending_breakpoint,
                        "memory_used": run.state.get("memory_used", []),
                        "run_id": run_id,
                    }
                )
                return
            finally:
                _unregister_live_run(client_id, cancel_event)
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
            answers = payload.get("answers")
            client_id = payload.get("client_id")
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
            if client_id is not None and not _valid_client_id(client_id):
                self.send_json({"error": "client_id must be 1-128 letters, digits, '_' or '-'"}, 400)
                return
            with _run_control_lock:
                run = _active_runs.get(run_id)
                if run is None:
                    self.send_json({"error": "run not found or expired"}, 404)
                    return
                if run.status == "waiting_ask" and run.pending_ask is not None:
                    if action not in ("answer", "submit", "continue"):
                        self.send_json({"error": f"unsupported ask action {action!r}"}, 400)
                        return
                    if not isinstance(answers, dict):
                        self.send_json({"error": "answers must be an object"}, 400)
                        return
                elif run.status == "waiting_human" and run.pending_human is not None:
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
                cancel_event = _register_live_run(client_id) if client_id else None
                if cancel_event is not None:
                    run.set_cancel_event(cancel_event)
                _active_runs.drop(run_id)
            try:
                self.start_ndjson()
                write_line = self.ndjson_writer()
                run.on_event = lambda event: write_line({"type": "event", **event})
                try:
                    if run.status == "waiting_ask" or action in ("answer", "submit"):
                        run.resume(action, notes, answers=answers)
                    else:
                        run.resume(action, notes)
                except Exception as exc:  # noqa: BLE001 - reported over the open stream
                    run.on_event = None
                    write_line(
                        {
                            "type": "result",
                            "status": "error",
                            "error": str(exc),
                            "pending_human": None,
                            "pending_ask": None,
                            "pending_breakpoint": None,
                            "memory_used": [],
                            "run_id": None,
                        }
                    )
                    return
                run.on_event = None
                stored_id = _store_paused_run(run, cancel_event, run_id)
                write_line(
                    {
                        "type": "result",
                        "status": run.status,
                        "error": run.error,
                        "pending_human": run.pending_human,
                        "pending_ask": run.pending_ask,
                        "pending_breakpoint": run.pending_breakpoint,
                        "memory_used": run.state.get("memory_used", []),
                        "run_id": stored_id,
                    }
                )
                return
            finally:
                _unregister_live_run(client_id, cancel_event)
        if path == "/run/interrupt":
            payload = self.read_json_body()
            if payload is None:
                return
            if not isinstance(payload, dict):
                self.send_json({"error": "body must be a JSON object"}, 400)
                return
            client_id = payload.get("client_id")
            run_id = payload.get("run_id")
            if client_id is None and run_id is None:
                self.send_json({"error": "client_id or run_id is required"}, 400)
                return
            if client_id is not None and not _valid_client_id(client_id):
                self.send_json({"error": "client_id must be 1-128 letters, digits, '_' or '-'"}, 400)
                return
            if run_id is not None and (not isinstance(run_id, str) or not run_id):
                self.send_json({"error": "run_id must be a non-empty string"}, 400)
                return
            interrupted = None
            with _run_control_lock:
                if client_id and _interrupt_live_run(client_id):
                    interrupted = "active"
                elif run_id:
                    paused = _active_runs.get(run_id)
                    if paused is not None and paused.status in (
                        "waiting_human",
                        "waiting_ask",
                        "waiting_breakpoint",
                    ):
                        _active_runs.drop(run_id)
                        interrupted = "paused"
            self.send_json({"ok": True, "interrupted": interrupted})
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
            rec = MEMORY_VAULT.redact(rec)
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

    def do_PUT(self):
        path = unquote(urlparse(self.path).path)
        if not self.loopback_gate():
            return
        if path.startswith("/api/memory/items/"):
            item_id = path[len("/api/memory/items/") :]
            payload = self.read_json_body()
            if payload is None:
                return
            if not isinstance(payload, dict):
                self.send_json({"error": "body must be a JSON object"}, 400)
                return
            try:
                item = MEMORY_VAULT.update(item_id, payload)
            except ItemNotFound as exc:
                self.send_json({"error": str(exc)}, 404)
                return
            except VaultError as exc:
                self.send_json({"error": str(exc)}, 400)
                return
            self.send_json({"ok": True, "item": item})
            return
        self.send_json({"error": "not found"}, 404)

    def do_DELETE(self):
        path = unquote(urlparse(self.path).path)
        if not self.loopback_gate():
            return
        if path.startswith("/api/memory/items/"):
            item_id = path[len("/api/memory/items/") :]
            try:
                MEMORY_VAULT.delete(item_id)
            except ItemNotFound as exc:
                self.send_json({"error": str(exc)}, 404)
                return
            except VaultError as exc:
                self.send_json({"error": str(exc)}, 400)
                return
            self.send_json({"ok": True})
            return
        self.send_json({"error": "not found"}, 404)


def main():
    global AUTO_RELOAD
    parser = argparse.ArgumentParser(description="Serve the studio and local model bridge")
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--no-reload", action="store_true", help="disable automatic reload on backend source changes")
    args = parser.parse_args()
    adopted = None
    raw_fd = os.environ.pop(LISTEN_FD_ENV, None)
    if raw_fd is not None:
        try:
            adopted = socket.socket(fileno=int(raw_fd))
            adopted.set_inheritable(False)
        except (OSError, ValueError) as exc:
            print(f"Could not adopt inherited listen socket: {exc}", file=sys.stderr, flush=True)
            adopted = None
    server = StudioHTTPServer((args.host, args.port), Handler, listen_socket=adopted)
    stop_event = threading.Event()
    reload_event = threading.Event()
    decision_event = threading.Event()
    AUTO_RELOAD = not args.no_reload
    url = f"http://{args.host}:{args.port}/"
    print(f"Agent Graph Studio: {url}")
    print(f"Ollama bridge:      {OLLAMA} (models discovered on /api/models)")
    if AUTO_RELOAD:
        threading.Thread(
            target=watch_server_sources,
            args=(server, stop_event, reload_event, decision_event),
            name="auto-reload",
            daemon=True,
        ).start()
        print(f"Auto-reload:        watching {', '.join(SERVER_PARTS)}")
    print("Ctrl-C to stop.")
    exit_reload = False
    try:
        while True:
            try:
                server.serve_forever()
                if not AUTO_RELOAD:
                    break
                # The watcher stops serve_forever when a reload is pending and
                # then sets decision_event: reload_event means exec into the
                # new code, otherwise validation failed and we resume serving.
                decision_event.wait()
                decision_event.clear()
                if reload_event.is_set():
                    exit_reload = True
                    break
            except KeyboardInterrupt:
                print("\nStopped.")
                break
    finally:
        stop_event.set()
        if not exit_reload:
            server.server_close()
    if exit_reload:
        # Keep the listening socket open across execv: the new process adopts
        # the same bound socket and drains connections queued while we reloaded.
        fd = server.socket.fileno()
        os.set_inheritable(fd, True)
        os.environ[LISTEN_FD_ENV] = str(fd)
        sys.stdout.flush()
        sys.stderr.flush()
        os.execv(sys.executable, [sys.executable, str(ROOT / "serve.py"), *sys.argv[1:]])


if __name__ == "__main__":
    main()
