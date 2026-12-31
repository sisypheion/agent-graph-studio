# Agent Graph Studio

A local, dependency-free studio for composing LangGraph agents: build the DAG on
canvas, drive real System-One decisions through the local bridge, and export graph
JSON plus a Python skeleton to start the real implementation. Graph, state schema and
routing are real data structures. When served by `serve.py`, **Run** and **Test run**
execute the graph through `server/executor.py` against installed local Ollama models
(streamed back as NDJSON events); opened directly from `file://`, execution stays
simulated in the browser. The generated Python export remains a separate skeleton.

Open `index.html` directly (`file://`) for the rules-based copilot, or run
`python3 serve.py` and open <http://127.0.0.1:8770/> for real execution with installed
local Ollama models. There is no build step and nothing leaves the machine.

## Status

Launched as a show-your-work project: the canvas, schema, validation,
dry-run-first copilot and exports are real; in-app execution is still
browser-simulated, and the exports are what run under LangGraph.
Maintained in public without a service-level promise of community
maintenance — issues welcome. A hosted variant (run a graph as an API)
is the planned follow-up.

![Agent Graph Studio](screenshots/default.png)

## What you can do

- **Compose** — drag node types from the palette onto the canvas (LLM, Decider,
  Tool, Router, Human, Memory, File), drag between ports
  to connect flow, shift-drag to add a resource binding (tool to LLM, memory to
  writer), `Esc` to cancel a connect drag. Edges are interactive: click to select
  (hover highlights the curve), then Delete, the inspector's "Delete connection"
  or a double-click removes it. Nodes can be moved, duplicated (`Cmd/Ctrl+D`),
  deleted, and auto-arranged.
- **Declare state** — the State panel edits the shared schema: channel name, type and
  reducer (`add_messages`, `operator.add`, or last-write-wins). Nodes list the
  channels they write; Validate flags writes to undeclared channels.
- **Configure** — the inspector edits model, prompt (inline or from a file), input
  source (state, chat, or file), tool / MCP / skill attachments, temperature,
  max tokens, decider question and labels, router branches, human actions and
  memory backend. The model list is what is actually installed locally (see
  "Node models" below). Dragging an agent definition from the Agents palette
  onto the canvas seeds an LLM node from it (system prompt, model, tools, skills,
  iteration cap); dropping one onto an existing LLM node applies the definition
  to that node.
- **Test in isolation** — the play button on a node card runs only that node. In
  served mode LLM and Decider nodes make a real isolated model call (a temporary
  start -> node -> end graph); other node types and `file://` show mock output.
- **Run** — walks the graph with animated node states. In served mode each step is
  executed by `server/executor.py` on local Ollama; node events arrive live and the
  console/inspector show real outputs. Human nodes and explicit breakpoints pause the
  server-side run and resume through `POST /run/resume`. Resource-only attachments
  (Tool, Memory, File) are skipped with a warning, and declared tool lists on LLM
  nodes are not invoked by the single-call LLM path. From `file://` the same button
  runs the browser mock engine. Routers fed by a Decider node
  branch on the decided label (each branch's door is shown in the router's output:
  `decided_by` for the call that decided, or a `routing_note` when the branch was
  forced); routers not fed by one choose by keyword in the current message; explicit
  breakpoints pause with a thin Continue /
  Stop bar. A pause at a human node opens a **review panel** instead: the run input
  and every wired-in node's captured output (payload cards, with a chat digest of
  the payload), the node's prompt, the reviewer notes field, and the node's
  configured actions (approve / edit / reject as buttons). The decision is logged:
  mock mode records `decision` + `feedback`, real mode records `action` + `notes`;
  reject ends the run there, any other action continues it.
- **Chat** — sends a message through the same run path and shows the path, node
  traces, and the final assistant reply (real execution when served, mock from
  `file://`).
- **Decider** — a System-One decision-model node: it answers one typed question with
  a label, per-label probabilities and a confidence score, optionally steered by a
  one-line description per label (`Label descriptions` in the node inspector, sent
  as the daemon's choice-criteria descriptions). With `serve.py` up the
  decision is a real call to the pinned tag through `POST /systemone`; without it
  the keyword table answers and the run output says so (`mocked: ...`). Routers fed
  by a Decider branch on the decided label (with an optional min-confidence gate)
  instead of on an LLM's prose, and a response the model produced but the parse
  refused never falls back to keywords — it writes an error and the router takes
  the else branch. The gate is a redirect, not a decoration: a confidence below
  `minConfidence` may not drive a branch, so the run log marks the router's branch
  `min-confidence gate - else branch` and the router's output carries the numbers in
  `routing_note` (`Validate` warns when a decider-fed router has no else route to
  redirect into - the export's fallback, the last route, would absorb it). A
  breakpoint pause at a Decider opens a **decision review panel**: the recorded
  decision as payload (label, confidence, probabilities, latency, `below_gate`) and
  a label select with **Override & continue**, which re-records the decision
  (`overridden: true`), re-walks the remaining steps on the new branch and resumes
  the run. A reviewer's override supersedes both the model's label and its gate
  (the decider's output says `decision overridden by reviewer`).
- **Templates** — four pre-wired graphs: support triage, research brief (its Depth
  router is fed by a Decider), approval pipeline, and health triage (its Urgency
  router is fed by a nimble Decider; LLM nodes point at `medgemma2:26b`).
- **Download** — graph JSON (schema and breakpoints included), a LangGraph Python
  skeleton, and run instructions (a README file). The Upload button accepts the JSON form.
- **Saved agents** — the archive-box button opens a picker over named graph
  snapshots stored in this browser (one `localStorage` key for the library): "Save
  current agent" snapshots the graph under its name (saving again after edits
  asks to replace), each row opens onto the canvas (click Open or double-click
  the row) for editing, and per-row Download / Delete give the durable file copy
  or cleanup. Snapshots carry the graph, schema and breakpoints — not run
  outputs, which stay in the autosave's step history only.
- **Designs** — saved snapshots and the served finance graphs (`GET
  /components/subgraphs`; one design loads from `GET /components/subgraphs/<name>`)
  appear together in the palette's Designs group. Press a card's Open button to
  load that design onto the canvas for editing (designs are opened, never
  dropped as nodes). When a served finance design
  is open, the top bar shows **Save back**, which confirms and overwrites that
  design's `*.graph.json` file atomically through
  `POST /components/subgraphs/<name>` (listed designs only; unknown or traversal
  names 404). Served designs can also still be saved to the browser library or
  downloaded.
- **Production monitor** — the trails button in the top bar opens a read-only
  Production panel over the finance agents' run evidence (served mode only).
  The graphs level lists every graph with its stamp status, run count, last
  line and a one-fetch escalation model; an escalation (a FAILED stamp or a
  run idle at a review gate) draws a small red badge and a left-border banner
  at the top — never a red page. Output chips open the store views (briefs,
  verdicts, parked) rendered read-only from the jsonl files. Clicking a graph
  lands on its run list; clicking a run unfolds its per-call trace cards and
  receipts. Deep links (`/?tab=production&graph=<graph>&run=<stamp>`, or the
  legacy `tab=trails` name, still accepted) jump straight
  to a graph or a run view, and monitor badges and view state live behind one
  fetch per view entry plus the boot-time probe — no polling. Under the panel:
  `GET /agents/monitor` returns the graphs-and-escalations payload (no-store),
  `GET /agents/runs/<graph>` lists a graph's stamp/trace/aborted/last.txt rows
  newest-first, and `GET /agents/runs/<graph>/<file>` streams exactly those
  whitelisted names — any other name, or any name carrying `/`, `\`, `..` or
  whitespace, 404s before the filesystem is touched. The runs root defaults to
  ./agent-runs and is read per request from the
  `AGENTS_RUNS_DIR` environment variable. No built-in default: point it
  at a directory holding the stamp / trace / last.txt evidence layout. Missing or
  unknown fields read "unknown", never an invented value; nothing in the panel
  writes to disk.
- **Departments** — the departments button in the top bar opens a view of the
  agent library grouped by the `department` each definition declares. Each
  section shows its agent count and, per agent, name, id, role, model, tools and
  max iterations, with an "Add to canvas" action on parseable rows. The palette's
  Agents group uses the same grouping so both views agree. Add a department by
  adding `"department": "<name>"` to an agent JSON under `components/agents/`
  (names are normalized to lowercase dash-separated slugs, and a definition with
  no department or an unreadable file lands under "Unassigned" rather than being
  dropped). Served mode reads `/components/agents`; `file://` shows the same
  explanatory hint as the palette.
- **Persistence** — the canvas autosaves to `localStorage` on every edit and
  reloads on boot; Reset restores the demo graph and clears the autosave (the
  saved-agents library is not touched). Browser-scoped: graphs opened from
  `file://` and from the served origin keep separate autosaves and libraries.

Keyboard: `Cmd/Ctrl+E` opens the download picker, `Cmd/Ctrl+S` downloads graph.json
directly, `Cmd/Ctrl+D` duplicate,
`Delete` remove selection, `Cmd/Ctrl+K` open the copilot, `Esc` close the copilot,
clear selection or close a modal.

## Copilot (local models, with a rules fallback)

The sparkle button in the top bar opens a drawer where you describe a graph change
in plain words. The planner turns the sentence into **app-specific tool calls** and
shows them as a proposal: nothing is written to the graph until you press Apply.

Every node type carries a one-line purpose in its definition, shown under the
inspector header whenever a node is selected - why the component exists and when to
prefer a sibling instead (a plain LLM call vs one with tools attached, flow node vs resource-bound tool).

Every proposal is **dry-run first**: the plan is executed against the live graph
(the same two calls Apply would run), the graph is restored, and the card shows what
would change - per-call effect lines, a graph delta (`12 nodes, 13 edges -> ...`)
and up to ten listed changes. A call that fails the dry-run (a missing node, a
missing port) turns red, later calls are marked "would be skipped" and **Apply is
disabled** with the reason - a plan that would stop mid-way never reaches the graph.
Raw arguments stay available in each row's `args` expander. The drawer needs no
model for this: it is the same executor, so the preview cannot drift from Apply.

Model mode does not assume the model's first answer is a valid plan. The plan is
resolved in order: native tool calls, then a `calls` array the model may send as
JSON in its reply text, then one **repair pass** that re-asks with the specific
rejection (a required argument missing, a call the graph does not allow) or with
"There were no tool calls and no text". A repair that succeeds is labelled on the
card (`repaired on a second pass`); prose replies - clarifying questions that want
an answer rather than a change - still come back to you as chat, rendered with the
small markdown subset the models emit (bold, inline code, lists; HTML-escaped
first). First-pass plans cost no extra request. Every planning turn also
records a one-line diagnostic - model, history size, rounds, reply size,
elapsed seconds, and any error - in the drawer and in localStorage, so a
misbehaving turn is readable after the fact.

There are two planners, chosen in the drawer's **Planner** selector:

- **Local model** (served mode, default): sends the request, the tool schemas and a
  read-back of the graph to an installed Ollama model through `serve.py`, plus the
  earlier turns of this browser session - kept in localStorage, so a reload keeps
  the thread and a follow-up ("Did you do it?") is answered with context instead
  of a clarification request.
- **Rules (offline)**: the original deterministic vocabulary parser, still the only
  mode on `file://` and still selectable when served.

### Running model mode

```bash
git clone https://github.com/sisypheion/agent-graph-studio && cd agent-graph-studio
python3 serve.py                 # http://127.0.0.1:8770/
python3 serve.py --port 9000     # optional
```

`serve.py` is stdlib-only. It serves this folder and exposes exactly three Ollama
routes on loopback:

- `GET /api/models` — installed non-cloud tags that advertise `completion` or
  `decision`, each
  entry carrying its `capabilities` list; tags ending in `:cloud` / `-cloud` are
  excluded. The copilot list narrows this to tool-capable tags; the node selectors
  use the full list. Cached for 120 s.
- `POST /ollama/api/chat` — a non-streaming chat pass-through, 4 MiB body cap,
  300 s upstream timeout; it also rejects a `:cloud` / `-cloud` model name, so the
  exclusion is enforced by the bridge and not only by the selector.
- `POST /systemone` — a System-One decision pass-through: the body is forwarded
  verbatim to the daemon's `/v1/systemone` (4 MiB body cap, 120 s upstream
  timeout), and the daemon's own 4xx is forwarded with its status so a bad request
  shape reads as a caller bug, not an outage. A `:cloud` / `-cloud` model name in
  the body is rejected at the bridge with the same 400 as `/ollama/api/chat`, so
  the local-only rule holds for decisions and chats alike.

The selector defaults to `qwen3.5:9b-mlx` when installed, otherwise the first
eligible tag. A saved choice (including `rules`) persists in `localStorage`. The
badge beside the drawer title shows the active planner, and the status line reports
how many local tool models were found.

The model receives the 10 tool schemas plus a compact graph read-back: graph name,
node titles/types, router branch labels, agent tools, memory backend, edges with
branch labels, state channels, breakpoints, and a truncation flag. The system prompt
requires exact existing titles, explicit placement (`add_node` then `connect`), an
ambiguity refusal instead of a guess, short non-duplicate titles, and no template
load unless explicitly requested.

## Node models

The model field on LLM and Decider nodes lists what this machine can actually
serve: `serve.py` asks the local Ollama daemon for every non-cloud tag that advertises
`completion` or `decision` and returns each tag's capability list. LLM nodes may pick any
chat-capable tag; Decider nodes are narrowed to tags advertising the `decision` capability (System One,
e.g. `nimble`). An LLM node with tools, MCP services or skills attached needs a
model that also advertises `tools` (Validate flags the gap).
New nodes default to `qwen3.5:9b-mlx` when installed, else the first eligible tag.

Imported graphs from before the LLM-only redesign are migrated on load: legacy
`agent` nodes become `llm` nodes (model, tools and iteration cap kept), and
legacy `subgraph` nodes are dropped along with their edges.

A saved autosave or an uploaded JSON carrying a model this machine does not have
is remapped once, to the default for that node type, and the console names each
swap (`Model remap: "gpt-5.2" -> "qwen3.5:9b-mlx" (3 nodes)`).

**One centralized reference.** `GET /api/models` is the only model catalog in the
app: everything that names a local model (node selects, defaults, remapping,
validation, the copilot list) reads the same resolved list. The list is mirrored
into localStorage whenever a served page fetches it (only populated lists are
cached — an empty answer never clobbers a known-good one), so a `file://` tab and
a bridge outage still resolve against the last known catalog (labelled "cached");
without any cache, the field keeps its value and a note points at serve.py. A
bridge-down response is a 502, never a 200 with an empty catalog.
**Validate** flags a node whose model is not installed locally, and one that a
node of its type cannot serve (e.g. an LLM node with tools attached on a model
without tools, a Decider node on a model without the `decision` capability), and a Decider with
no labels to rank. A cycle closed by a conditional router branch (LangGraph's
loop-back pattern, e.g. send a draft back after review) is a warning; a cycle
over unconditional flow edges is an error.
`index.html` keeps asset versions in its tags (`src/...?v=2`,
`styles/...css?v=11`) so a stale HTTP-cached script cannot resurrect an old
hard-coded list; bump the version on future edits.

The proposal boundary is unchanged. In addition, the client adapts model output
before showing it:

- unknown tools are rejected; stringified arguments are parsed;
- a connection to the node just added by title is rewritten to `@new`;
- a title that duplicates an existing node is replaced with a type-based unique name;
- `add_node(after=...)` without its follow-up edge gets the missing `connect` added
  to the proposal;
- a reference that does not resolve, or resolves ambiguously, fails before the
  proposal is shown, with the resolver's message.

Every tool validates again at Apply. Model failures (bridge down, timeout, malformed
arguments, unknown template) appear as a message in the drawer; there is no silent
fallback to rules. `file://` shows the rules planner and a status telling you to open
the served URL for models.

Example inputs:

- `Add a human review after Draft reply` -> `add_node` then `connect` using `@new`
- `Add a router after Classifier` -> same pair, router created at a free spot
- `Connect Technical agent to End` -> `connect` with fuzzy node-name resolution
- `Add state channel summary as list with add` -> `add_channel`
- `Set breakpoint before Review` / `Remove breakpoint Review`
- `Rename Draft reply to Compose` / `Rename the graph to Billing flow`
- `Delete Technical agent`
- `Build the approval pipeline` -> `load_template`
- `Tidy the layout`, `Validate the graph`

These inputs work in both planners; model mode also accepts freer phrasing, and an
ambiguous reference such as `Connect agent to End` (two agents exist) should come
back as a question rather than a guess.

| Tool | Arguments | Effect |
|---|---|---|
| `add_node` | `type`, `title?`, `after?`, `prompt?` | Adds a node, optionally beside an anchor; human nodes take a short `prompt` summary of what to review; returns the new id as `@new` |
| `connect` | `from`, `to`, `port?`, `kind?` | Wires two nodes; router branch defaults to the first, or name one |
| `rename_node` | `node`, `name` | Renames one node |
| `rename_graph` | `name` | Renames the project |
| `delete_node` | `node` | Removes the node and its edges |
| `add_channel` | `key`, `type?`, `reducer?` | Adds a state channel |
| `set_breakpoint` | `node`, `on` | Adds or removes a breakpoint |
| `load_template` | `id` | Replaces the graph with a template |
| `tidy` | none | Auto-arranges nodes and fits the view |
| `validate` | none | Runs the graph validator and reports findings |

**Safety model.** A proposal is a list of calls with Apply / Discard. Apply snapshots
the graph first (up to 20 snapshots, restored with `Undo N`), then runs the calls in
order and stops after the first failure; later calls are marked skipped. Every tool
validates its own references and throws a readable error instead of guessing, so a
bad name leaves the graph untouched. Apply is refused while a run is active, because
the run holds node status for the graph it started with. Discard only marks the
proposal discarded.

A real version would keep exactly this boundary: a model receives the tool schema
(and a read-back of the graph) and emits calls into the same handlers, while the UI
still owns preview, apply and undo. That wiring is now in place behind the local
bridge: the handlers are exposed as
`window.GraphCopilot = { tools, plan, run, modelPlan, model }`, where `plan` is the
rules planner, `modelPlan(text, model)` calls the bridge directly, and `model()`
returns the active planner. The schemas map one-to-one onto an MCP server or an
OpenAI-style function-calling schema. `@new` exists so a model can chain "add then
connect" without inventing ids; name resolution is deliberately fuzzy and reports
ambiguity rather than picking one.

## Node vocabulary and LangGraph mapping

| Studio node | Generated as |
|---|---|
| Start / End | `START` edge, terminal function returning `{}` |
| LLM | a node function with model, prompt source, input source and tool / MCP / skill attachments in comments |
| Tool | a resource bound to an LLM; not a separate graph node |
| Router | `add_conditional_edges` with a `route_*` function and a branch map |
| Human | a node plus `interrupt_before=[...]` on `compile` |
| Memory | `MemorySaver` checkpointer on `compile` (backend and thread id in comments) |

Node bodies raise `NotImplementedError` on purpose and carry a comment naming the
state keys they are expected to update. The generated class is a `TypedDict` built
from the State panel.

## What is mocked

- **`file://` mode** (and the Node test suite): execution is entirely simulated in
  the browser — outputs are placeholders, deciders use the keyword table, and token
  counts are invented. Planning in served mode still calls the System-One bridge for
  Decider nodes and the router branches on that decision.
- **Served mode** runs `server/executor.py` over the graph snapshot: Start, LLM,
  Decider, Router, Human, Agent and End are executed; LLM and Agent call local Ollama
  `/api/chat`, Decider calls `/v1/systemone`. Cloud model names are refused before
  streaming. Tool/Memory/File nodes are resource attachments and are skipped with a
  warning; a flow edge through one is refused. LLM nodes are single model calls, so
  declared tools are not invoked (a warning names them).
- Paused runs (human review or an explicit breakpoint) are kept in an in-memory
  `RunStore` (30-minute TTL, 50-run cap) keyed by `run_id`; a server restart loses
  them. This is not a LangGraph checkpointer, and token counts are not reported by
  the executor.
- Nothing is deployed or shared. Model mode talks only to the loopback Ollama bridge.

## Research takeaways (2026-12-02)

Studied against the published docs of comparable tools before adding features:

- **Langflow** — components are typed and inspectable at runtime; a Playground chat
  drives the same flow; sharing produces an API; freeze pins a component's output.
  Adopted: per-node test + inspect, typed state schema, chat surface, export.
  Skipped: freeze, API keys, component marketplace.
- **LangGraph Studio** — separates graph structure from chat/threads, derives the
  input form from the state schema, and exposes breakpoints, threads and time travel.
  Adopted: breakpoints, schema panel, chat tab that shows the path. Skipped: threads
  list and fork/time-travel UI (needs a real checkpointer).
- **Flowise Agentflow V2** — a single shared Flow State flows node to node; explicit
  condition, human-in-the-loop and loop nodes. Adopted: shared schema and writes,
  human node, conditional router. Skipped: loop node (the router plus edges can
  express it), credentials.
- **LangConfig** — templates, generated code, caching. Adopted: templates and code
  export. Skipped: caching.

Deliberately omitted: minimap, flow lock, smart guides, multi-user presence. They add
surface without changing the core interaction being evaluated.

## Files

- `index.html` — layout, canvas, inspector, console, modals; loads classic scripts in layer order without a build step.
- `styles/` — theme and node/edge/console styling, split by section and linked in cascade order (`tokens`, `base`, `topbar`, `palette`, `canvas`, `console`, `inspector`, `modals`, `copilot`, `library`).
- `src/` — browser source loaded into one `globalThis.AGS` namespace:
  - `core/` — `util`, `http`, lazy `dom` handles, `store` state and localStorage persistence.
  - `domain/` — graph model, schema, vocabulary, models, validation, layout, mutations, exporter.
  - `engine/` — mock execution, decider requests, run walk/plan/chat, and
    `realrun.js` (served-mode NDJSON execution against `/run/execute` and
    `/run/resume`).
  - `ui/` — canvas, view, drag, inspector, palette, console, chat, review, modal, export modal, chrome, overlay.
  - `features/` — resources, templates, saved-agents library, run trails, and `copilot/` tools/planners/drawer.
  - `main.js` — composition root; wires layer effects, binds UI/features, exposes `window.GraphCopilot` and boots.
- `serve.py` — static server, loopback Ollama discovery/chat bridge, and the
  `/run/execute` + `/run/resume` NDJSON streaming routes.
- `server/` — graph validator, real `GraphExecutor` (in-process runnable node
  vertical slice), and the browser-snapshot adapter (`studio_run.py`).
- `screenshots/` — reference captures of the studio.

Entry modes: open `index.html` directly via `file://` for the rules-based copilot with no server, or run `python3 serve.py` and open <http://127.0.0.1:8770/> for the served local-model mode.

## Next steps for the real project

1. The JSON format remains the source of truth. Implement node bodies for one vertical slice
   (start, classifier, one agent, human review) against a real model and a real tool.
2. Compile with a real checkpointer and replace the breakpoint mock with LangGraph
   interrupts.
3. Only then decide whether the UI should move to a framework (React Flow / Svelte
   Flow) or stay a generated-artifact viewer.
