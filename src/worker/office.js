// Reads Word (.docx) and PowerPoint (.pptx) files so search and Ask HQ can use them. They are zip files of XML.
import { unzipSync, strFromU8 } from 'fflate';
import { escapeHtml } from './util.js';
import { decodeEntities } from './html.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
export const OFFICE_TYPES = [DOCX, PPTX];

const textOf = xml => decodeEntities(
  xml.replace(/<w:tab\/>|<a:tab\/>/g, ' ').replace(/<w:br\/>|<a:br\/>/g, '\n')
    .replace(/<(?:w|a):t(?:\s[^>]*)?>([\s\S]*?)<\/(?:w|a):t>/g, '\u0000$1\u0000')
    .split('\u0000').filter((_, i) => i % 2 === 1).join('')
).replace(/[ \t]+/g, ' ').trim();

function docxToHtml(files) {
  const xml = files['word/document.xml'] ? strFromU8(files['word/document.xml']) : '';
  let html = '', n = 0, list = false;
  for (const m of xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const p = m[0], text = textOf(p);
    if (!text) continue;
    const style = p.match(/<w:pStyle w:val="([^"]+)"/)?.[1] || '';
    const level = style === 'Title' ? 1 : Number(style.match(/^Heading(\d)$/i)?.[1] || 0);
    const isItem = /<w:numPr>/.test(p) || /List/i.test(style);
    if (isItem && !list) { html += '<ul>'; list = true; }
    if (!isItem && list) { html += '</ul>'; list = false; }
    if (level) html += `<h${Math.min(level + 1, 4)} id="h${++n}">${escapeHtml(text)}</h${Math.min(level + 1, 4)}>`;
    else if (isItem) html += `<li id="b${++n}">${escapeHtml(text)}</li>`;
    else html += `<p id="b${++n}">${escapeHtml(text)}</p>`;
  }
  if (list) html += '</ul>';
  return html;
}

function pptxToHtml(files) {
  const slides = Object.keys(files).map(k => k.match(/^ppt\/slides\/slide(\d+)\.xml$/)).filter(Boolean)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  let html = '', n = 0;
  for (const [path, num] of slides) {
    const xml = strFromU8(files[path]);
    const paras = [...xml.matchAll(/<a:p>[\s\S]*?<\/a:p>|<a:p [\s\S]*?<\/a:p>/g)].map(m => textOf(m[0])).filter(Boolean);
    const notesXml = files[`ppt/notesSlides/notesSlide${num}.xml`];
    const notes = notesXml ? [...strFromU8(notesXml).matchAll(/<a:p>[\s\S]*?<\/a:p>|<a:p [\s\S]*?<\/a:p>/g)].map(m => textOf(m[0])).filter(t => t && !/^\d+$/.test(t)) : [];
    if (!paras.length && !notes.length) continue;
    html += `<h2 id="h${++n}">Slide ${num}${paras[0] ? ': ' + escapeHtml(paras[0].slice(0, 120)) : ''}</h2>`;
    for (const t of paras.slice(1)) html += `<p id="b${++n}">${escapeHtml(t)}</p>`;
    if (notes.length) html += `<blockquote id="b${++n}"><strong>Speaker notes:</strong> ${escapeHtml(notes.join(' '))}</blockquote>`;
  }
  return html;
}

export function officeToHtml(bytes, mime) {
  const files = unzipSync(new Uint8Array(bytes), { filter: f => /^(word\/document\.xml|ppt\/slides\/slide\d+\.xml|ppt\/notesSlides\/notesSlide\d+\.xml)$/.test(f.name) });
  return mime === DOCX ? docxToHtml(files) : pptxToHtml(files);
}
