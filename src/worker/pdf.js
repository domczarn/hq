// Pulls the text out of PDFs (pdf.js via unpdf, built for Workers) so search and Ask HQ can read them.
import { extractText, getDocumentProxy } from 'unpdf';
import { escapeHtml } from './util.js';

const MAX_PAGES = 300;

export async function pdfToHtml(bytes) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const pages = Math.min(pdf.numPages, MAX_PAGES);
  const { text } = await extractText(pdf, { mergePages: false, pages: Array.from({ length: pages }, (_, i) => i + 1) }).catch(() => extractText(pdf, { mergePages: false }));
  let html = '', b = 0, words = 0;
  text.slice(0, pages).forEach((pageText, i) => {
    const paras = toParagraphs(pageText);
    if (!paras.length) return;
    html += `<h2 id="h${i + 1}">Page ${i + 1}</h2>`;
    for (const p of paras) { html += `<p id="b${++b}">${escapeHtml(p)}</p>`; words += p.split(/\s+/).length; }
  });
  if (pdf.numPages > MAX_PAGES) html += `<p class="hq-note">Only the first ${MAX_PAGES} pages are searchable in HQ.</p>`;
  return { html, words, pages: pdf.numPages };
}

// pdf.js gives line fragments; join lines that run on, break where a line ends a sentence or the next one looks like a new item.
function toParagraphs(raw) {
  const lines = String(raw || '').replace(/\r/g, '').split('\n').map(l => l.replace(/\s+/g, ' ').trim());
  const out = []; let cur = '', last = '';
  for (const line of lines) {
    if (!line) { if (cur) { out.push(cur); cur = ''; } last = ''; continue; }
    const newItem = /^([•●▪◦\-–*]|\d+[.)]\s)/.test(line);
    const endedSentence = /[.!?:]$/.test(last) && /^[A-Z0-9"“]/.test(line);
    // A short line with no closing punctuation followed by a capital is a title or a bullet, not a wrapped line.
    const shortTitle = last && last.length < 60 && !/[,;\-–]$/.test(last) && /^[A-Z0-9"“]/.test(line);
    if (cur && (newItem || endedSentence || shortTitle)) { out.push(cur); cur = line; }
    else cur = cur ? cur + ' ' + line : line;
    if (cur.length > 1200) { out.push(cur); cur = ''; }
    last = line;
  }
  if (cur) out.push(cur);
  return out.filter(p => p.replace(/[^\p{L}\p{N}]/gu, '').length > 1);
}
