// Two-way sync with Google Drive.
// Drive -> HQ: a full folder scan (first run / rescan) and then Drive's change feed every minute.
// HQ -> Drive: see sops.js (saves upload HTML into the Google Doc, then re-sync that doc straight away).
import { gjson, gfetch, DRIVE, FILE_FIELDS, q, googleConnected } from './google.js';
import { cleanHtml, sectionize, textToHtml, csvToHtml } from './html.js';
import { getSetting, setSetting, sha256, now, HttpError, escapeHtml } from './util.js';
import { writeBody, readBody } from './db.js';

const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
export const GDOC = 'application/vnd.google-apps.document';

export async function libraryRoot(env) { return (await getSetting(env, 'library_root')) || env.LIBRARY_FOLDER_ID; }

async function upsertFolder(env, f, parent, scan) {
  const path = (parent ? parent.path : '/') + f.id + '/';
  const depth = parent ? parent.depth + 1 : 0;
  const old = await env.DB.prepare('SELECT path FROM folders WHERE id = ?').bind(f.id).first();
  await env.DB.prepare(`INSERT INTO folders (id, parent_id, name, path, depth, modified, scan) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET parent_id = excluded.parent_id, name = excluded.name, path = excluded.path, depth = excluded.depth,
    modified = excluded.modified, scan = COALESCE(excluded.scan, folders.scan)`)
    .bind(f.id, parent ? parent.id : null, f.name, path, depth, f.modifiedTime || null, scan ?? null).run();
  if (old && old.path !== path) { // moved: re-root everything below it
    // substr, not LIKE: D1 rejects LIKE patterns over 50 bytes.
    await env.DB.prepare(`UPDATE folders SET path = ? || substr(path, ?), depth = depth + ? WHERE substr(path, 1, ?) = ? AND id != ?`)
      .bind(path, old.path.length + 1, depth - (old.path.split('/').length - 3), old.path.length, old.path, f.id).run();
  }
  return { id: f.id, path, depth };
}

const junk = f => /^\./.test(f.name || '') || /^(Thumbs\.db|desktop\.ini)$/i.test(f.name || '');

async function upsertDoc(env, f, folderId, scan) {
  if (junk(f)) return; // .DS_Store and friends from Mac/Windows uploads
  const editable = f.mimeType === GDOC && f.capabilities?.canEdit !== false ? 1 : 0;
  await env.DB.prepare(`INSERT INTO docs (id, folder_id, title, mime, remote_version, drive_modified, web_url, size, scan, editable, needs_sync, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET folder_id = excluded.folder_id, title = excluded.title, mime = excluded.mime, remote_version = excluded.remote_version,
    drive_modified = excluded.drive_modified, web_url = excluded.web_url, size = excluded.size, editable = excluded.editable,
    scan = COALESCE(excluded.scan, docs.scan),
    needs_sync = CASE WHEN docs.drive_version IS excluded.remote_version AND docs.title IS excluded.title THEN docs.needs_sync ELSE 1 END`)
    .bind(f.id, folderId, f.name, f.mimeType, String(f.version || ''), f.modifiedTime || null, f.webViewLink || null, Number(f.size || 0) || null,
      scan ?? null, editable, now(), now()).run();
}

// Search chunks for a doc live at rowids [docRowid * 1000, docRowid * 1000 + 999].
// Deleting by rowid range is an index lookup. Deleting by doc_id (an UNINDEXED FTS column)
// scanned the whole search index every time and burned the D1 free tier's 5M daily row reads.
const CHUNK_SPAN = 1000;
const chunkDelete = (env, rid) => env.DB.prepare('DELETE FROM chunks WHERE rowid >= ? AND rowid < ?').bind(rid * CHUNK_SPAN, (rid + 1) * CHUNK_SPAN);
const chunkInserts = (env, rid, title, chunks) => chunks.slice(0, 400).map((c, i) =>
  env.DB.prepare('INSERT INTO chunks (rowid, doc_id, anchor, title, heading, body) VALUES (?, ?, ?, ?, ?, ?)').bind(rid * CHUNK_SPAN + i, c.doc_id, c.anchor, title, c.heading, c.body));

export async function removeDoc(env, id) {
  const d = await env.DB.prepare('SELECT rowid AS rid FROM docs WHERE id = ?').bind(id).first();
  await env.DB.batch([
    ...(d ? [chunkDelete(env, d.rid)] : []),
    env.DB.prepare('DELETE FROM docs WHERE id = ?').bind(id),
    env.DB.prepare('DELETE FROM doc_body WHERE doc_id = ?').bind(id),
    env.DB.prepare('DELETE FROM pins WHERE doc_id = ?').bind(id),
  ]);
}

// One-off: rebuild the search index under the rowid scheme above, a few docs per cron tick, from stored bodies (no Drive calls, no new versions).
export async function reindexTick(env, { docs = 15 } = {}) {
  const st = await getSetting(env, 'chunks_v2', {});
  if (st.done) return false;
  if (!st.cleared) { await env.DB.prepare('DELETE FROM chunks').run(); st.cleared = true; st.cursor = 0; await setSetting(env, 'chunks_v2', st); }
  const { results } = await env.DB.prepare('SELECT rowid AS rid, id, title FROM docs WHERE rowid > ? AND content_hash IS NOT NULL ORDER BY rowid LIMIT ?').bind(st.cursor, docs).all();
  if (!results.length) { await setSetting(env, 'chunks_v2', { ...st, done: Date.now() }); return false; }
  for (const d of results) {
    const html = await readBody(env, 'doc_body', 'doc_id', d.id);
    const { chunks } = sectionize(html, d.title);
    const stmts = [chunkDelete(env, d.rid), ...chunkInserts(env, d.rid, d.title, chunks.map(c => ({ ...c, doc_id: d.id })))];
    for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
    st.cursor = d.rid;
  }
  await setSetting(env, 'chunks_v2', st);
  return true;
}
async function removeFolderTree(env, id) {
  const f = await env.DB.prepare('SELECT path FROM folders WHERE id = ?').bind(id).first();
  if (!f) return;
  const { results } = await env.DB.prepare('SELECT d.id FROM docs d JOIN folders x ON x.id = d.folder_id WHERE substr(x.path, 1, ?) = ?').bind(f.path.length, f.path).all();
  for (const d of results) await removeDoc(env, d.id);
  await env.DB.prepare('DELETE FROM folders WHERE substr(path, 1, ?) = ?').bind(f.path.length, f.path).run();
}

async function listChildren(env, folderId) {
  const files = []; let pageToken;
  do {
    const data = await gjson(env, DRIVE + '/files' + q({
      q: `'${folderId}' in parents and trashed = false`, fields: `nextPageToken,files(${FILE_FIELDS})`, pageSize: '1000',
      supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', ...(pageToken ? { pageToken } : {}),
    }));
    files.push(...(data.files || [])); pageToken = data.nextPageToken;
  } while (pageToken);
  return files;
}

// One unit of scan work: lists one folder. Returns true while more folders are queued.
async function scanStep(env) {
  let scan = await getSetting(env, 'scan', {});
  const root = await libraryRoot(env);
  if (!scan.queue) {
    const start = await gjson(env, DRIVE + '/changes/startPageToken' + q({ supportsAllDrives: 'true' }));
    await setSetting(env, 'changes_token', start.startPageToken);
    const meta = await gjson(env, DRIVE + '/files/' + root + q({ fields: FILE_FIELDS, supportsAllDrives: 'true' }));
    scan = { queue: [root], id: now(), started: now(), folders: 0 };
    await upsertFolder(env, meta, null, scan.id);
  }
  const folderId = scan.queue.shift();
  if (folderId) {
    try {
      const parent = await env.DB.prepare('SELECT id, path, depth FROM folders WHERE id = ?').bind(folderId).first();
      if (parent) for (const f of await listChildren(env, folderId)) {
        if (f.mimeType === FOLDER) { await upsertFolder(env, f, parent, scan.id); if (!scan.queue.includes(f.id)) scan.queue.push(f.id); }
        else if (f.mimeType !== SHORTCUT) await upsertDoc(env, f, folderId, scan.id);
      }
      scan.folders = (scan.folders || 0) + 1;
    } catch (e) {
      // One bad folder must never stall the whole import: retry it later, give up after 3 tries.
      scan.failed = scan.failed || {};
      scan.failed[folderId] = (scan.failed[folderId] || 0) + 1;
      if (scan.failed[folderId] < 3) scan.queue.push(folderId);
      console.error('scan folder failed', folderId, e.message);
    }
  }
  if (!scan.queue.length) {
    // Anything not seen in this scan is gone from the library (skipped if a folder could not be read).
    if (!scan.failed || !Object.keys(scan.failed).length) {
      const { results } = await env.DB.prepare('SELECT id FROM docs WHERE scan IS NOT ? ').bind(scan.id).all();
      for (const d of results) await removeDoc(env, d.id);
      await env.DB.prepare('DELETE FROM folders WHERE scan IS NOT ?').bind(scan.id).run();
    }
    await setSetting(env, 'scan', { done: now(), folders: scan.folders });
    await setSetting(env, 'last_sync', now());
    return false;
  }
  await setSetting(env, 'scan', scan);
  return true;
}

async function changesStep(env) {
  let pageToken = await getSetting(env, 'changes_token');
  if (!pageToken) { await setSetting(env, 'scan', {}); return; }
  const root = await libraryRoot(env);
  for (let page = 0; page < 5 && pageToken; page++) {
    const data = await gjson(env, DRIVE + '/changes' + q({
      pageToken, pageSize: '200', includeRemoved: 'true', spaces: 'drive', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
      fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
    }));
    for (const c of data.changes || []) await applyChange(env, c, root);
    if (data.newStartPageToken) { await setSetting(env, 'changes_token', data.newStartPageToken); pageToken = null; }
    else { pageToken = data.nextPageToken; await setSetting(env, 'changes_token', pageToken); }
  }
  await setSetting(env, 'last_sync', now());
}

async function applyChange(env, c, root) {
  const f = c.file;
  if (c.removed || !f || f.trashed) {
    if (c.fileId === root) return;
    await removeDoc(env, c.fileId); await removeFolderTree(env, c.fileId); return;
  }
  const parentId = (f.parents || [])[0];
  const parent = parentId ? await env.DB.prepare('SELECT id, path, depth FROM folders WHERE id = ?').bind(parentId).first() : null;
  if (f.mimeType === FOLDER) {
    if (f.id === root) { await env.DB.prepare('UPDATE folders SET name = ? WHERE id = ?').bind(f.name, f.id).run(); return; }
    if (parent) {
      const known = await env.DB.prepare('SELECT 1 FROM folders WHERE id = ?').bind(f.id).first();
      await upsertFolder(env, f, parent, null);
      if (!known) { // a folder moved in from elsewhere: pick up its contents with a mini scan
        const scan = await getSetting(env, 'scan', {});
        if (scan.queue) { scan.queue.push(f.id); await setSetting(env, 'scan', scan); }
        else await setSetting(env, 'subscan', [...(await getSetting(env, 'subscan', [])), f.id]);
      }
    } else await removeFolderTree(env, f.id);
    return;
  }
  if (f.mimeType === SHORTCUT) return;
  if (parent) await upsertDoc(env, f, parent.id, null);
  else await removeDoc(env, f.id);
}

async function subscanStep(env) {
  const list = await getSetting(env, 'subscan', []);
  if (!list.length) return false;
  const id = list.shift();
  await setSetting(env, 'subscan', list);
  const parent = await env.DB.prepare('SELECT id, path, depth FROM folders WHERE id = ?').bind(id).first();
  if (parent) for (const f of await listChildren(env, id)) {
    if (f.mimeType === FOLDER) { await upsertFolder(env, f, parent, null); list.push(f.id); }
    else if (f.mimeType !== SHORTCUT) await upsertDoc(env, f, id, null);
  }
  await setSetting(env, 'subscan', list);
  return list.length > 0;
}

// ---------- Content ----------

async function exportText(env, id, mime) {
  const res = await gfetch(env, DRIVE + '/files/' + id + '/export' + q({ mimeType: mime }));
  if (!res.ok) { const t = await res.text(); const e = new Error(t.includes('exportSizeLimitExceeded') ? 'too-large' : `export ${res.status}`); e.code = t.includes('exportSizeLimitExceeded') ? 'too-large' : res.status; throw e; }
  return res.text();
}

async function fetchContent(env, doc) {
  const m = doc.mime;
  if (m === GDOC) {
    // Huge docs are mostly embedded images: go straight to the text export, which is fast and small.
    if ((doc.size || 0) > 4_000_000) return { html: textToHtml(await exportText(env, doc.id, 'text/plain')), hasImages: true, kind: 'doc-text', note: 'Large doc with lots of images: shown as text in HQ. Open in Google Docs for the images and formatting.' };
    try {
      const raw = await exportText(env, doc.id, 'text/html');
      if (raw.length <= 3_000_000) return { ...(await cleanHtml(raw)), kind: 'doc' };
    } catch (e) { if (e.code !== 'too-large') throw e; }
    return { html: textToHtml(await exportText(env, doc.id, 'text/plain')), hasImages: false, kind: 'doc-text', note: 'Large doc: shown as text in HQ. Open in Google Docs for images and formatting.' };
  }
  if (m === 'application/vnd.google-apps.spreadsheet') return { html: csvToHtml(await exportText(env, doc.id, 'text/csv')), kind: 'sheet', note: 'First tab of the sheet. Open in Google Sheets for every tab and formulas.' };
  if (m === 'application/vnd.google-apps.presentation') return { html: textToHtml(await exportText(env, doc.id, 'text/plain')), kind: 'slides', note: 'Slide text only. Open in Google Slides for the full deck.' };
  if (m.startsWith('text/') || m === 'application/json') {
    if ((doc.size || 0) > 1_500_000) return { html: '', kind: 'file', note: 'Too large to show here.' };
    const res = await gfetch(env, DRIVE + '/files/' + doc.id + q({ alt: 'media' }));
    if (!res.ok) throw new Error('download ' + res.status);
    const text = await res.text();
    return { html: m === 'text/html' ? (await cleanHtml(text)).html : textToHtml(text), kind: 'text' };
  }
  if (m === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || m === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') {
    if ((doc.size || 0) > 40_000_000) return { html: '', kind: 'file', note: 'This file is too large to read in HQ. Open it in Drive.' };
    const res = await gfetch(env, DRIVE + '/files/' + doc.id + q({ alt: 'media', supportsAllDrives: 'true' }));
    if (!res.ok) throw new Error('download ' + res.status);
    const { officeToHtml } = await import('./office.js');
    const html = officeToHtml(await res.arrayBuffer(), m);
    const word = m.includes('word');
    return html ? { html, kind: 'office', note: `Text from the ${word ? 'Word document' : 'PowerPoint slides'}. Open it in Drive for the original layout.` }
      : { html: '', kind: 'file', note: 'No readable text in this file. Open it in Drive.' };
  }
  if (m === 'application/pdf') {
    if ((doc.size || 0) > 40_000_000) return { html: '', kind: 'file', note: 'This PDF is too large to read in HQ. Open it in Drive.' };
    const res = await gfetch(env, DRIVE + '/files/' + doc.id + q({ alt: 'media', supportsAllDrives: 'true' }));
    if (!res.ok) throw new Error('download ' + res.status);
    const { pdfToHtml } = await import('./pdf.js'); // pdf.js only loads when a PDF needs reading
    const { html } = await pdfToHtml(await res.arrayBuffer());
    if (!html) return { html: '', kind: 'file', note: 'This PDF has no readable text (probably scanned images). Open it in Drive.' };
    return { html, kind: 'pdf' };
  }
  return { html: '', kind: 'file', note: 'This file type opens in Google Drive.' };
}

async function sectionNumber(env, folderId) {
  const f = await env.DB.prepare('SELECT path FROM folders WHERE id = ?').bind(folderId).first();
  const top = f?.path.split('/').filter(Boolean)[1];
  if (!top) return '00';
  const t = await env.DB.prepare('SELECT name FROM folders WHERE id = ?').bind(top).first();
  const n = t?.name.match(/^\s*(\d{1,2})/)?.[1];
  return n ? n.padStart(2, '0') : '00';
}
async function assignCode(env, doc) {
  const prefix = `BNP-${await sectionNumber(env, doc.folder_id)}-`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await env.DB.prepare(`SELECT MAX(CAST(substr(code, ?) AS INTEGER)) AS n FROM docs WHERE code LIKE ?`).bind(prefix.length + 1, prefix + '%').first();
    const code = prefix + String((row?.n || 0) + 1 + attempt).padStart(3, '0');
    const r = await env.DB.prepare('UPDATE docs SET code = ? WHERE id = ? AND code IS NULL').bind(code, doc.id).run().catch(() => null);
    if (r) return code;
  }
  return null;
}

// Pull, clean, version and index one document. `source`/`userId` mark saves made from HQ.
export async function syncDoc(env, id, { source = 'drive', userId = null, note = null } = {}) {
  const doc = await env.DB.prepare('SELECT rowid AS _rid, * FROM docs WHERE id = ?').bind(id).first();
  if (!doc) return null;
  const remote = doc.remote_version;
  try {
    const content = await fetchContent(env, doc);
    const html = content.html || '';
    const hash = await sha256(doc.title + '\n' + html);
    const plainNote = content.note ? `<p class="hq-note">${escapeHtml(content.note)}</p>` : '';
    const { chunks, words } = sectionize(html, doc.title);
    if (hash !== doc.content_hash) {
      await writeBody(env, 'doc_body', 'doc_id', id, plainNote + html);
      const last = await env.DB.prepare('SELECT MAX(n) AS n FROM versions WHERE doc_id = ?').bind(id).first();
      const v = await env.DB.prepare('INSERT INTO versions (doc_id, n, source, user_id, at, hash, words, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
        .bind(id, (last?.n || 0) + 1, last?.n ? source : 'import', userId, now(), hash, words, note).first();
      if (html) await writeBody(env, 'version_body', 'version_id', v.id, html);
      const stmts = [chunkDelete(env, doc._rid), ...chunkInserts(env, doc._rid, doc.title, chunks.map(c => ({ ...c, doc_id: id })))];
      for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
    }
    const summary = chunks.map(c => c.body).join(' ').replace(/\s+/g, ' ').slice(0, 240);
    await env.DB.prepare(`UPDATE docs SET drive_version = ?, content_hash = ?, has_images = ?, words = ?, summary = ?, synced_at = ?, sync_error = NULL,
      needs_sync = CASE WHEN remote_version IS ? THEN 0 ELSE 1 END, updated_at = ? WHERE id = ?`)
      .bind(remote, hash, content.hasImages ? 1 : 0, words, summary, now(), remote, now(), id).run();
    if (!doc.code) await assignCode(env, doc);
    if (!doc.reviewed_at) await env.DB.prepare('UPDATE docs SET reviewed_at = ? WHERE id = ? AND reviewed_at IS NULL').bind(now(), id).run();
    return { changed: hash !== doc.content_hash };
  } catch (e) {
    await env.DB.prepare('UPDATE docs SET sync_error = ?, needs_sync = 0, synced_at = ? WHERE id = ?').bind(String(e.message || e).slice(0, 300), now(), id).run();
    return { error: e.message };
  }
}

// Runs a slice of sync work: scan or change feed, then a few documents. Safe to call from cron or from the import screen.
export async function syncTick(env, { docs = 3, budgetMs = 20000 } = {}) {
  if (!(await googleConnected(env))) return { connected: false };
  const t0 = Date.now();
  const scan = await getSetting(env, 'scan', {});
  if (!scan.done || scan.queue) {
    let more = true;
    while (more && Date.now() - t0 < budgetMs / 2) more = await scanStep(env);
  } else {
    await changesStep(env);
    while (Date.now() - t0 < budgetMs / 3 && await subscanStep(env)) {}
  }
  let synced = 0;
  while (synced < docs && Date.now() - t0 < budgetMs) {
    // Smallest first, so the bulk of the library appears quickly and giant course docs come last.
    const next = await env.DB.prepare('SELECT id FROM docs WHERE needs_sync = 1 ORDER BY (code IS NULL) ASC, COALESCE(size, 0) ASC LIMIT 1').first();
    if (!next) break;
    await syncDoc(env, next.id);
    synced++;
  }
  return { connected: true, synced };
}

export async function driveStatus(env) {
  const g = await getSetting(env, 'google');
  const scan = await getSetting(env, 'scan', {});
  const counts = await env.DB.prepare(`SELECT COUNT(*) AS total, SUM(needs_sync) AS pending, SUM(CASE WHEN sync_error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
    SUM(CASE WHEN synced_at IS NOT NULL THEN 1 ELSE 0 END) AS synced FROM docs`).first();
  const folders = (await env.DB.prepare('SELECT COUNT(*) AS n FROM folders').first()).n;
  return {
    connected: !!g, email: g?.email || null, broken: g?.broken || null, root: await libraryRoot(env),
    scanning: !!scan.queue || !scan.done, scanQueue: scan.queue?.length || 0, foldersScanned: scan.folders || 0,
    total: counts.total || 0, pending: counts.pending || 0, errors: counts.errors || 0, synced: counts.synced || 0, folders,
    lastSync: await getSetting(env, 'last_sync'),
    clientIdSet: !!env.GOOGLE_CLIENT_ID, aiSet: !!env.ANTHROPIC_API_KEY,
  };
}

export async function requireConnected(env) {
  if (!(await googleConnected(env))) throw new HttpError(409, 'Connect Google Drive first: Settings → Google Drive.');
}
