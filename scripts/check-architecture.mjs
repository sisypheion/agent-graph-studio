#!/usr/bin/env node
// Architecture guard for Agent Graph Studio.
// Verifies index.html load order, layer direction, DOM isolation, and module size.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_LAYERS = ['core', 'domain', 'engine', 'ui', 'features', 'main'];
const LAYER_ORDER = new Map(SRC_LAYERS.map((layer, i) => [layer, i]));
function layerOf(rel) {
  return rel === 'src/main.js' ? 'main' : rel.split('/')[1];
}
const SIZE_LIMIT = 400;

// Files allowed to exceed SIZE_LIMIT must carry a comment reason here.
// Example:
//   'src/domain/prompt.js': 'static prompt/tool schema data table',
const SIZE_ALLOWLIST = {
  'src/features/templates.js': 'declarative template data tables (nodes/edges/schema), one template per entry',
  'src/ui/inspector.js': 'cohesive inspector HTML and bindings for every node type',
  'src/features/resources.js': 'one palette machine: template, component, and design card kinds share the render/CRUD flow',
  'src/domain/graph.js': 'graph normalization and seeding: every agent and graph field resolves through one normalize pass',
  'src/engine/realrun.js': 'real-run NDJSON event loop: every runtime event status renders through one handler chain',
  'src/features/copilot/drawer.js': 'cohesive copilot drawer UI: dry-run proposal cards, apply/undo snapshots and model selector',
  'src/engine/run.js': 'run planning, pause/resume and the real/mock execution entry points in one state machine',
};

function walkJs(dir) {
  const out = [];
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJs(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function lineOf(source, index) {
  return source.slice(0, index).split('\n').length;
}

const errors = [];
const srcDir = path.join(ROOT, 'src');
const files = walkJs(srcDir)
  .map((full) => path.relative(ROOT, full).split(path.sep).join('/'))
  .sort();
const fileSet = new Set(files);

const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
if (/<script\b[^>]*\btype\s*=\s*["']module["']/i.test(html)) {
  errors.push('index.html: module scripts are forbidden; use classic ordered scripts');
}

const listed = [];
const counts = new Map();
for (const tag of html.matchAll(/<script\b([^>]*)>/gi)) {
  const attrs = tag[1];
  if (/\btype\s*=\s*["']module["']/i.test(attrs)) continue;
  const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
  if (!srcMatch) continue;
  const raw = srcMatch[1];
  const rel = raw.split('?')[0];
  if (!rel.startsWith('src/')) continue;
  listed.push(rel);
  counts.set(rel, (counts.get(rel) || 0) + 1);
  if (!fileSet.has(rel)) errors.push(`index.html: listed script does not exist: ${rel}`);
}

for (const rel of files) {
  const n = counts.get(rel) || 0;
  if (n === 0) errors.push(`index.html: source file is not listed: ${rel}`);
  else if (n > 1) errors.push(`index.html: source file is listed ${n} times: ${rel}`);
}

let lastLayerIndex = -1;
let lastLayer = null;
for (const rel of listed) {
  const layer = layerOf(rel);
  if (!SRC_LAYERS.includes(layer)) {
    errors.push(`index.html: ${rel} is outside a known layer (${SRC_LAYERS.join(', ')})`);
    continue;
  }
  const idx = LAYER_ORDER.get(layer);
  if (idx < lastLayerIndex) {
    errors.push(`index.html: layer order violation: ${rel} (${layer}) appears after ${lastLayer} (${lastLayerIndex > idx ? 'higher' : 'later'} layer)`);
  } else {
    lastLayerIndex = idx;
    lastLayer = layer;
  }
}

for (const rel of files) {
  const source = readFileSync(path.join(ROOT, rel), 'utf8');
  const layer = layerOf(rel);
  const fileLayerIndex = LAYER_ORDER.get(layer);

  const refs = source.matchAll(/\bAGS\.(core|domain|engine|ui|features|main)\b/g);
  for (const match of refs) {
    const refLayer = match[1];
    const line = lineOf(source, match.index);
    if (!SRC_LAYERS.includes(refLayer)) continue;
    if (fileLayerIndex === undefined) {
      errors.push(`${rel}:${line}: unknown source layer cannot reference AGS.${refLayer}`);
      continue;
    }
    if (layer === 'ui' && refLayer === 'features') {
      errors.push(`${rel}:${line}: ui must not reference AGS.features`);
      continue;
    }
    if (LAYER_ORDER.get(refLayer) > fileLayerIndex) {
      errors.push(`${rel}:${line}: upward layer reference AGS.${refLayer} from ${layer}`);
    }
  }

  const domExempt = layer === 'core' && path.posix.basename(rel) === 'dom.js';
  if (['core', 'domain', 'engine'].includes(layer) && !domExempt) {
    const forbidden = source.matchAll(/\b(document|window|requestAnimationFrame)\b/g);
    for (const match of forbidden) {
      errors.push(`${rel}:${lineOf(source, match.index)}: DOM identifier "${match[1]}" is forbidden in ${layer}`);
    }
  }

  const lines = source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
  if (lines > SIZE_LIMIT) {
    const reason = SIZE_ALLOWLIST[rel];
    if (!reason || !String(reason).trim()) {
      errors.push(`${rel}: ${lines} lines exceeds ${SIZE_LIMIT} with no allowlist reason`);
    } else {
      console.log(`size allowlisted: ${rel} (${lines} lines) - ${reason}`);
    }
  }
}

if (errors.length) {
  console.error(`architecture check failed (${errors.length}):`);
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}
console.log(`architecture check passed: ${files.length} source files in ${listed.length} ordered script tags`);
