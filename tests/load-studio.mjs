// Loads the browser's classic scripts into Node for dependency-free tests.
// The browser is the source of truth for load order (index.html); layer helpers
// let pure modules be tested without any UI scripts.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LAYER_ORDER = ['core', 'domain', 'engine', 'ui', 'features'];
const ENTRY = 'src/main.js';

function layerOf(rel) {
  return rel === ENTRY ? 'main' : rel.split('/')[1];
}

export function readIndexSources() {
  const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  return [...html.matchAll(/<script\s+src="(src\/[^"?]+)(?:\?[^"]*)?"/g)]
    .map((match) => match[1]);
}

export function sourceFilesForLayers(layers = LAYER_ORDER) {
  const wanted = new Set(layers);
  return readIndexSources().filter((rel) => wanted.has(layerOf(rel)));
}

// main.js is the browser composition root: it reads DOM handles and calls
// init(), so Node tests load the module layers only. The architecture guard
// checks main.js appears once at the end of index.html.
export function loadStudio(files = readIndexSources().filter((rel) => rel !== ENTRY)) {
  globalThis.AGS = {};
  for (const rel of files) {
    const file = path.join(ROOT, rel);
    vm.runInThisContext(readFileSync(file, 'utf8'), { filename: file });
  }
  return globalThis.AGS;
}
