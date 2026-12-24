/* Safe Markdown rendering for chat output. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio(sourceFilesForLayers(['core']));
const md = AGS.core.markdown;

test('markdown renders paragraphs, emphasis, code, lists and tables', () => {
  const html = md.render('## Verdict\n\n**Keep** six months of `cash`.\n\n- one\n- two\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x = 1 < 2;\n```');
  assert.match(html, /<div class="md-h md-h2">Verdict<\/div>/);
  assert.match(html, /<p><strong>Keep<\/strong> six months of <code>cash<\/code>\.<\/p>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<th>A<\/th><th>B<\/th>/);
  assert.match(html, /<td>1<\/td><td>2<\/td>/);
  assert.match(html, /<pre class="md-code"><code>const x = 1 &lt; 2;<\/code><\/pre>/);
});

test('markdown escapes raw HTML and rejects unsafe links', () => {
  const html = md.render('<img src=x onerror=alert(1)> [bad](javascript:alert(1)) [ok](https://example.com/?a=1&b=2)');
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.match(html, /<a href="https:\/\/example\.com\/\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">ok<\/a>/);
});
