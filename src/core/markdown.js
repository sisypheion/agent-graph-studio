/* Safe, dependency-free Markdown rendering for chat output. */
(function (AGS) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function safeHref(raw) {
    const href = String(raw || '').trim();
    if (!href || /[\u0000-\u001f]/.test(href)) return null;
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href);
    if (scheme && !/^(https?|mailto)$/i.test(scheme[1])) return null;
    return href;
  }

  function inline(raw) {
    const slots = [];
    const stash = (html) => {
      const token = `\u0000${slots.length}\u0000`;
      slots.push(html);
      return token;
    };
    let s = String(raw ?? '').replace(/\u0000/g, '');
    s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${esc(code)}</code>`));
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, href) => {
      const safe = safeHref(href);
      if (!safe) return stash(esc(m));
      return stash(`<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${inline(label)}</a>`);
    });
    s = esc(s);
    s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^\w])_([^_\n]+?)_(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
    s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[Number(i)] || '');
    return s;
  }

  function splitRow(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    return s.split('|').map((c) => c.trim());
  }

  function isTableSep(line) {
    if (!line.includes('|') || !line.includes('-')) return false;
    const cells = splitRow(line);
    return cells.length > 0 && cells.every((c) => /^:?-{1,}:?$/.test(c));
  }

  function render(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let para = [];
    let list = null;
    let quote = [];
    let fence = null;

    const flushPara = () => {
      if (!para.length) return;
      out.push(`<p>${para.map(inline).join('<br>')}</p>`);
      para = [];
    };
    const flushList = () => {
      if (!list) return;
      out.push(`</${list}>`);
      list = null;
    };
    const flushQuote = () => {
      if (!quote.length) return;
      out.push(`<blockquote>${quote.map(inline).join('<br>')}</blockquote>`);
      quote = [];
    };
    const flushBlocks = () => { flushPara(); flushList(); flushQuote(); };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (fence !== null) {
        if (/^\s*```/.test(line)) {
          out.push(`<pre class="md-code"><code>${esc(fence.join('\n'))}</code></pre>`);
          fence = null;
        } else {
          fence.push(line);
        }
        continue;
      }
      if (/^\s*```[A-Za-z0-9_-]*\s*$/.test(line)) {
        flushBlocks();
        fence = [];
        continue;
      }
      if (!line.trim()) { flushBlocks(); continue; }
      const heading = /^\s{0,3}(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
      if (heading) {
        flushBlocks();
        out.push(`<div class="md-h md-h${heading[1].length}">${inline(heading[2])}</div>`);
        continue;
      }
      if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
        flushBlocks();
        out.push('<hr>');
        continue;
      }
      const quoted = /^\s{0,3}>\s?(.*)$/.exec(line);
      if (quoted) {
        flushPara();
        flushList();
        quote.push(quoted[1]);
        continue;
      }
      const bullet = /^\s{0,3}[-*+]\s+(.+)$/.exec(line);
      if (bullet) {
        flushPara();
        flushQuote();
        if (list !== 'ul') { flushList(); out.push('<ul>'); list = 'ul'; }
        out.push(`<li>${inline(bullet[1])}</li>`);
        continue;
      }
      const numbered = /^\s{0,3}\d+[.)]\s+(.+)$/.exec(line);
      if (numbered) {
        flushPara();
        flushQuote();
        if (list !== 'ol') { flushList(); out.push('<ol>'); list = 'ol'; }
        out.push(`<li>${inline(numbered[1])}</li>`);
        continue;
      }
      if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        flushBlocks();
        const header = splitRow(line);
        const rows = [];
        i += 1;
        while (i + 1 < lines.length && lines[i + 1].trim() && lines[i + 1].includes('|')) {
          i += 1;
          rows.push(splitRow(lines[i]));
        }
        const head = header.map((c) => `<th>${inline(c)}</th>`).join('');
        const body = rows.map((row) => `<tr>${header.map((_, idx) => `<td>${inline(row[idx] || '')}</td>`).join('')}</tr>`).join('');
        out.push(`<div class="md-table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`);
        continue;
      }
      flushList();
      flushQuote();
      para.push(line.trim());
    }
    if (fence !== null) out.push(`<pre class="md-code"><code>${esc(fence.join('\n'))}</code></pre>`);
    flushBlocks();
    return out.join('');
  }

  AGS.core = AGS.core || {};
  AGS.core.markdown = { render, inline };
})(globalThis.AGS = globalThis.AGS || {});
