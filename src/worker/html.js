// Turns Google Drive exports into clean, safe HTML for HQ, and splits it into searchable sections.
import { escapeHtml } from './util.js';

const KEEP = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'a', 'strong', 'b', 'em', 'i', 'u', 'br', 'hr', 'table', 'thead',
  'tbody', 'tr', 'td', 'th', 'img', 'blockquote', 'pre', 'code', 'sup', 'sub', 's', 'del', 'mark', 'figure', 'figcaption', 'colgroup', 'col', 'input', 'label']);
const DROP = new Set(['script', 'style', 'meta', 'title', 'link', 'iframe', 'object', 'embed', 'form', 'button', 'select', 'textarea', 'svg', 'math', 'noscript', 'template']);
const BLOCK_ID = new Set(['p', 'li', 'td', 'th', 'blockquote', 'pre']);

function unwrapGoogleUrl(href) {
  try {
    const u = new URL(href);
    if (u.hostname === 'www.google.com' && u.pathname === '/url' && u.searchParams.get('q')) return u.searchParams.get('q');
  } catch {}
  return href;
}
function safeHref(href) {
  href = unwrapGoogleUrl(String(href || '').trim());
  if (/^(https?:|mailto:|tel:)/i.test(href)) return href;
  if (href.startsWith('#') && !href.startsWith('#cmnt')) return href;
  return null;
}
function safeSrc(src) {
  src = String(src || '').trim();
  return /^https:\/\//i.test(src) ? src : null;
}

function parseCss(css) {
  const map = {};
  for (const m of css.matchAll(/\.([\w-]+)\s*\{([^}]*)\}/g)) {
    const body = m[2];
    map[m[1]] = {
      b: /font-weight:\s*(700|bold|800|900)/.test(body),
      i: /font-style:\s*italic/.test(body),
      u: /text-decoration:\s*underline/.test(body),
      s: /text-decoration:\s*line-through/.test(body),
    };
  }
  return map;
}

// Clean any HTML (Google export or HQ editor output). Returns { html, hasImages }.
export async function cleanHtml(input) {
  let css = '', classMap = null, hId = 0, bId = 0, hasImages = false;
  const styleOf = el => {
    if (!classMap) classMap = parseCss(css);
    const out = { b: false, i: false, u: false, s: false };
    for (const c of (el.getAttribute('class') || '').split(/\s+/)) { const s = classMap[c]; if (s) { out.b ||= s.b; out.i ||= s.i; out.u ||= s.u; out.s ||= s.s; } }
    const inline = el.getAttribute('style') || '';
    if (/font-weight:\s*(700|bold)/.test(inline)) out.b = true;
    if (/font-style:\s*italic/.test(inline)) out.i = true;
    return out;
  };
  const strip = (el, keep = []) => {
    const names = [...el.attributes].map(a => a[0]);
    for (const n of names) if (!keep.includes(n)) el.removeAttribute(n);
  };

  const rewriter = new HTMLRewriter()
    .on('style', { text(t) { css += t.text; }, element(el) { el.remove(); } })
    .on('*', {
      element(el) {
        const tag = el.tagName.toLowerCase();
        if (tag === 'style') return;
        if (DROP.has(tag)) { el.remove(); return; }
        if (tag === 'span' || tag === 'font') {
          const s = styleOf(el); strip(el);
          if (s.b && s.i) { el.tagName = 'strong'; el.prepend('<em>', { html: true }); el.append('</em>', { html: true }); }
          else if (s.b) el.tagName = 'strong';
          else if (s.i) el.tagName = 'em';
          else if (s.s) el.tagName = 's';
          else el.removeAndKeepContent();
          return;
        }
        if (!KEEP.has(tag)) { el.removeAndKeepContent(); return; }
        if (tag === 'a') {
          const href = el.getAttribute('href') || '';
          if (href.startsWith('#cmnt')) { el.remove(); return; }
          const safe = safeHref(href); strip(el);
          if (!safe) { el.removeAndKeepContent(); return; }
          el.setAttribute('href', safe);
          if (/^https?:/i.test(safe)) { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); }
          return;
        }
        if (tag === 'img') {
          const src = safeSrc(el.getAttribute('src')), alt = el.getAttribute('alt') || '';
          strip(el);
          if (!src) { el.remove(); return; }
          hasImages = true;
          el.setAttribute('src', src); el.setAttribute('alt', alt); el.setAttribute('loading', 'lazy'); el.setAttribute('referrerpolicy', 'no-referrer');
          return;
        }
        if (tag === 'input') {
          const checked = el.hasAttribute('checked'), type = el.getAttribute('type');
          strip(el);
          if (type !== 'checkbox') { el.remove(); return; }
          el.setAttribute('type', 'checkbox'); el.setAttribute('disabled', ''); if (checked) el.setAttribute('checked', '');
          return;
        }
        if (tag === 'ul' || tag === 'ol') {
          const level = (el.getAttribute('class') || '').match(/lst-kix_[\w]+-(\d)/)?.[1] || el.getAttribute('data-l');
          const start = el.getAttribute('start');
          strip(el);
          if (level && level !== '0') el.setAttribute('data-l', level);
          if (tag === 'ol' && start && /^\d+$/.test(start) && start !== '1') el.setAttribute('start', start);
          return;
        }
        if (tag === 'td' || tag === 'th') { strip(el, ['colspan', 'rowspan']); }
        else if (tag === 'li') { const c = el.getAttribute('data-checked'); strip(el); if (c) el.setAttribute('data-checked', c === 'true' ? 'true' : 'false'); }
        else strip(el);
        if (/^h[1-6]$/.test(tag)) el.setAttribute('id', 'h' + (++hId));
        else if (BLOCK_ID.has(tag)) el.setAttribute('id', 'b' + (++bId));
      },
    })
    .onDocument({ comments(c) { c.remove(); }, doctype() {} });

  const out = await rewriter.transform(new Response(input, { headers: { 'content-type': 'text/html' } })).text();
  const html = out.replace(/<\/?(html|head|body)[^>]*>/gi, '').replace(/<!DOCTYPE[^>]*>/i, '').trim();
  return { html, hasImages };
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
export const decodeEntities = s => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (ENT[e] != null) return ENT[e];
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
  return m;
});

// Split clean HTML into sections for search and AI. Each chunk keeps the id of the block it starts at.
export function sectionize(html, title) {
  const chunks = [];
  let heading = '', anchor = null, buf = '', curBlock = null, inHeading = false, headText = '', headId = null, words = 0;
  const flush = () => {
    const text = buf.replace(/\s+/g, ' ').trim();
    if (text) chunks.push({ anchor: anchor || null, heading, body: text });
    buf = ''; anchor = null;
  };
  const re = /<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi;
  let m;
  while ((m = re.exec(html))) {
    if (m[4] != null) {
      const t = decodeEntities(m[4]);
      if (inHeading) headText += t;
      else { if (!anchor && curBlock && t.trim()) anchor = curBlock; buf += t; }
      continue;
    }
    const close = m[1] === '/', tag = m[2].toLowerCase(), id = m[3].match(/\sid="([^"]+)"/)?.[1];
    if (/^h[1-6]$/.test(tag)) {
      if (!close) { flush(); inHeading = true; headText = ''; headId = id || null; }
      else { inHeading = false; heading = headText.replace(/\s+/g, ' ').trim(); anchor = headId; }
      continue;
    }
    if (!close && id) curBlock = id;
    if (['p', 'li', 'tr', 'br', 'div', 'blockquote', 'pre', 'td', 'th'].includes(tag)) buf += tag === 'td' || tag === 'th' ? ' | ' : '\n';
    // Long sections are split; the next piece anchors to the block where it starts.
    if (buf.length > 1400 && close && ['p', 'li', 'tr', 'blockquote', 'pre', 'ul', 'ol', 'table'].includes(tag)) flush();
  }
  flush();
  for (const c of chunks) words += c.body.split(/\s+/).filter(Boolean).length;
  if (!chunks.length) chunks.push({ anchor: null, heading: '', body: title });
  return { chunks, words };
}

export function textToHtml(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let html = '', list = null, n = 0;
  const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { closeList(); continue; }
    let m;
    if ((m = line.match(/^(#{1,4})\s+(.*)$/))) { closeList(); html += `<h${m[1].length + 1} id="h${++n}">${inline(m[2])}</h${m[1].length + 1}>`; continue; }
    if ((m = line.match(/^\s*[-*•●◦▪]\s+(.*)$/))) { if (list !== 'ul') { closeList(); html += '<ul>'; list = 'ul'; } html += `<li id="b${++n}">${inline(m[1])}</li>`; continue; }
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { if (list !== 'ol') { closeList(); html += '<ol>'; list = 'ol'; } html += `<li id="b${++n}">${inline(m[1])}</li>`; continue; }
    closeList();
    html += `<p id="b${++n}">${inline(line)}</p>`;
  }
  closeList();
  return html;
  function inline(s) {
    return escapeHtml(s)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|\s)\*([^*]+)\*(?=\s|$)/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/(^|\s)(https?:\/\/[^\s<]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  }
}

export function parseCsv(text, maxRows = 300, maxCols = 30) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length && rows.length < maxRows; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row.slice(0, maxCols)); row = []; cell = ''; }
    else cell += c;
  }
  if ((cell || row.length) && rows.length < maxRows) { row.push(cell); rows.push(row.slice(0, maxCols)); }
  return rows.filter(r => r.some(c => c.trim()));
}
export function csvToHtml(text) {
  const rows = parseCsv(text);
  if (!rows.length) return '<p>This sheet is empty.</p>';
  const width = Math.max(...rows.map(r => r.length));
  const pad = r => [...r, ...Array(width - r.length).fill('')];
  let n = 0;
  return '<div class="hq-sheet"><table><thead><tr>' + pad(rows[0]).map(c => `<th>${escapeHtml(c)}</th>`).join('') + '</tr></thead><tbody>' +
    rows.slice(1).map(r => `<tr id="b${++n}">` + pad(r).map(c => `<td>${escapeHtml(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table></div>';
}
