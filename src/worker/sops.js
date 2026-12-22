// SOP library: tree, documents, editing (written back into Google Docs), versions, review dates, pins, checklist runs,
// new SOPs from templates, folders, home dashboard, activity, launcher tiles.
import { HttpError, json, readJson, now, uid, logActivity, escapeHtml, setSetting } from './util.js';
import { gjson, gfetch, DRIVE, UPLOAD, FILE_FIELDS, q } from './google.js';
import { syncDoc, GDOC, libraryRoot, driveStatus, syncTick, requireConnected } from './sync.js';
import { readBody } from './db.js';
import { cleanHtml } from './html.js';
import { scopeSql, folderMap, crumbs } from './search.js';

const canEdit = u => u.role === 'admin' || u.role === 'editor';
const DAY = 86400000;

async function docFor(env, user, id) {
  const d = await env.DB.prepare(`SELECT d.*, f.path FROM docs d JOIN folders f ON f.id = d.folder_id WHERE d.id = ?`).bind(id).first();
  if (!d) throw new HttpError(404, 'That SOP no longer exists. It may have been moved out of the library or deleted in Drive.');
  if (user.scope?.length && !user.scope.some(s => d.path.includes('/' + s + '/'))) throw new HttpError(403, 'You do not have access to this folder.');
  return d;
}
async function folderFor(env, user, id) {
  const f = await env.DB.prepare('SELECT * FROM folders WHERE id = ?').bind(id).first();
  if (!f) throw new HttpError(404, 'That folder no longer exists.');
  if (user.scope?.length && !user.scope.some(s => f.path.includes('/' + s + '/'))) throw new HttpError(403, 'You do not have access to this folder.');
  return f;
}
const reviewDue = d => d.reviewed_at && d.review_days ? d.reviewed_at + d.review_days * DAY : null;

function wrapHtml(html) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;font-size:11pt}</style></head><body>${html}</body></html>`;
}

async function multipartCreate(env, metadata, html) {
  const boundary = 'hq' + crypto.randomUUID().replace(/-/g, '');
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${wrapHtml(html)}\r\n--${boundary}--`;
  return gjson(env, UPLOAD + '/files' + q({ uploadType: 'multipart', supportsAllDrives: 'true', fields: FILE_FIELDS }), {
    method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body,
  });
}

export const TEMPLATES = {
  standard: { name: 'Standard SOP', blurb: 'Purpose, owner, tools, steps, checks, mistakes, links', html: title => `
    <h2>Purpose</h2><p><em>Why this SOP exists.</em></p>
    <h2>Outcome</h2><p><em>What is complete by the end.</em></p>
    <h2>Owner</h2><p><em>Who is responsible.</em></p>
    <h2>Tools Needed</h2><p><em>Google Drive, GHL, Meta Ads, Sheets, etc.</em></p>
    <h2>When To Use</h2><p><em>When this process should be followed.</em></p>
    <h2>Step-By-Step Process</h2><ol><li>First step</li><li>Second step</li><li>Third step</li><li>Fourth step</li><li>Fifth step</li></ol>
    <h2>Quality Checklist</h2><ul><li>What must be checked before marking complete</li></ul>
    <h2>Common Mistakes</h2><ul><li>What to avoid</li></ul>
    <h2>Templates / Links</h2><p><em>Relevant docs, sheets, forms, scripts.</em></p>
    <h2>Last Updated</h2><p>${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</p>` },
  checklist: { name: 'Quick checklist', blurb: 'A short list of steps to tick through', html: () => `
    <h2>When To Use</h2><p><em>When this checklist should be run.</em></p>
    <h2>Checklist</h2><ol><li>Step one</li><li>Step two</li><li>Step three</li></ol>
    <h2>Done When</h2><p><em>What "finished" looks like.</em></p>` },
  blank: { name: 'Blank', blurb: 'An empty doc', html: () => '<p></p>' },
};

async function writeToDrive(env, user, doc, html, baseVersion, note) {
  if (doc.mime !== GDOC) throw new HttpError(400, 'Only Google Docs can be edited in HQ. Open this one in Drive.');
  const meta = await gjson(env, DRIVE + '/files/' + doc.id + q({ fields: 'version,modifiedTime,capabilities(canEdit)', supportsAllDrives: 'true' }));
  if (meta.capabilities?.canEdit === false) throw new HttpError(403, 'The connected Google account cannot edit this doc.');
  if (baseVersion && String(meta.version) !== String(baseVersion)) {
    throw new HttpError(409, 'Someone changed this SOP in Google Docs while you were editing.', { conflict: true, driveModified: meta.modifiedTime });
  }
  const res = await gfetch(env, UPLOAD + '/files/' + doc.id + q({ uploadType: 'media', supportsAllDrives: 'true', fields: 'id,version,modifiedTime' }), {
    method: 'PATCH', headers: { 'content-type': 'text/html; charset=UTF-8' }, body: wrapHtml(html),
  });
  if (!res.ok) throw new HttpError(502, 'Google Drive refused the save: ' + (await res.text()).slice(0, 200));
  const out = await res.json();
  await env.DB.prepare('UPDATE docs SET remote_version = ?, drive_modified = ?, needs_sync = 1 WHERE id = ?').bind(String(out.version), out.modifiedTime, doc.id).run();
  await syncDoc(env, doc.id, { source: 'hq', userId: user.id, note });
  await logActivity(env, user.id, 'edit', doc.id, note || null);
}

async function tree(env, user) {
  const scope = scopeSql(user);
  const root = await libraryRoot(env);
  const { results: folders } = await env.DB.prepare('SELECT id, parent_id, name, path, depth FROM folders f ORDER BY name COLLATE NOCASE').all();
  const visible = user.scope?.length
    ? folders.filter(f => user.scope.some(s => f.path.includes('/' + s + '/')) || user.scope.some(s => (folders.find(x => x.id === s)?.path || '').startsWith(f.path)))
    : folders;
  const { results: docs } = await env.DB.prepare(
    `SELECT d.id, d.folder_id, d.title, d.code, d.mime, d.drive_modified, d.reviewed_at, d.review_days, d.words, d.sync_error, d.editable, d.synced_at
     FROM docs d JOIN folders f ON f.id = d.folder_id WHERE ${scope.sql} ORDER BY d.title COLLATE NOCASE`).bind(...scope.params).all();
  return { root, folders: visible, docs: docs.map(d => ({ ...d, due: reviewDue(d) })) };
}

export async function handleSops(request, env, path, user, ctx) {
  const method = request.method;
  let m;

  if (path === '/api/library' && method === 'GET') return json(await tree(env, user));
  if (path === '/api/people' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, name, email, role FROM users WHERE disabled = 0 ORDER BY name').all();
    return json({ people: results });
  }
  if (path === '/api/templates' && method === 'GET') return json({ templates: Object.entries(TEMPLATES).map(([id, t]) => ({ id, name: t.name, blurb: t.blurb })) });

  if ((m = path.match(/^\/api\/docs\/([\w-]+)$/)) && method === 'GET') {
    const d = await docFor(env, user, m[1]);
    const map = await folderMap(env);
    const [html, owner, versions, pin, lastRun, lastView] = await Promise.all([
      readBody(env, 'doc_body', 'doc_id', d.id),
      d.owner_id ? env.DB.prepare('SELECT id, name, email FROM users WHERE id = ?').bind(d.owner_id).first() : null,
      env.DB.prepare('SELECT COUNT(*) AS n FROM versions WHERE doc_id = ?').bind(d.id).first(),
      env.DB.prepare('SELECT 1 FROM pins WHERE user_id = ? AND doc_id = ?').bind(user.id, d.id).first(),
      env.DB.prepare('SELECT r.finished_at, r.started_at, u.name FROM runs r LEFT JOIN users u ON u.id = r.user_id WHERE r.doc_id = ? ORDER BY r.started_at DESC LIMIT 1').bind(d.id).first(),
      env.DB.prepare("SELECT at FROM activity WHERE user_id = ? AND doc_id = ? AND kind = 'view' ORDER BY at DESC LIMIT 1").bind(user.id, d.id).first(),
    ]);
    if (!lastView || now() - lastView.at > 10 * 60000) ctx.waitUntil(logActivity(env, user.id, 'view', d.id));
    const folderIds = d.path.split('/').filter(Boolean);
    return json({
      id: d.id, title: d.title, code: d.code, mime: d.mime, folderId: d.folder_id, crumbs: crumbs(map, d.path),
      crumbIds: folderIds.slice(1), html, webUrl: d.web_url, driveVersion: d.drive_version, driveModified: d.drive_modified,
      editable: d.editable && canEdit(user) ? 1 : 0, hasImages: d.has_images, words: d.words, syncError: d.sync_error, syncedAt: d.synced_at,
      owner, reviewDays: d.review_days, reviewedAt: d.reviewed_at, due: reviewDue(d), versions: versions.n, pinned: !!pin, lastRun,
      pending: !!d.needs_sync,
    });
  }

  if ((m = path.match(/^\/api\/docs\/([\w-]+)$/)) && method === 'PATCH') {
    if (!canEdit(user)) throw new HttpError(403, 'Viewers cannot change SOP details.');
    const d = await docFor(env, user, m[1]);
    const body = await readJson(request);
    if (body.reviewed) { await env.DB.prepare('UPDATE docs SET reviewed_at = ? WHERE id = ?').bind(now(), d.id).run(); await logActivity(env, user.id, 'reviewed', d.id); }
    if (body.reviewDays != null) await env.DB.prepare('UPDATE docs SET review_days = ? WHERE id = ?').bind(Math.max(7, Math.min(730, Number(body.reviewDays) || 90)), d.id).run();
    if ('ownerId' in body) await env.DB.prepare('UPDATE docs SET owner_id = ? WHERE id = ?').bind(body.ownerId || null, d.id).run();
    if (body.title && body.title !== d.title) {
      const title = String(body.title).trim().slice(0, 200);
      await gjson(env, DRIVE + '/files/' + d.id + q({ supportsAllDrives: 'true', fields: FILE_FIELDS }), { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: title }) });
      await env.DB.prepare('UPDATE docs SET title = ? WHERE id = ?').bind(title, d.id).run();
      { const r = await env.DB.prepare('SELECT rowid AS rid FROM docs WHERE id = ?').bind(d.id).first(); if (r) await env.DB.prepare('UPDATE chunks SET title = ? WHERE rowid >= ? AND rowid < ?').bind(title, r.rid * 1000, (r.rid + 1) * 1000).run(); }
      await logActivity(env, user.id, 'renamed', d.id, title);
    }
    if (body.folderId && body.folderId !== d.folder_id) {
      const target = await folderFor(env, user, body.folderId);
      await gjson(env, DRIVE + '/files/' + d.id + q({ addParents: target.id, removeParents: d.folder_id, supportsAllDrives: 'true', fields: 'id' }), { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' });
      await env.DB.prepare('UPDATE docs SET folder_id = ? WHERE id = ?').bind(target.id, d.id).run();
      await logActivity(env, user.id, 'moved', d.id, target.name);
    }
    return json({ ok: true });
  }

  if ((m = path.match(/^\/api\/docs\/([\w-]+)\/content$/)) && method === 'PUT') {
    if (!canEdit(user)) throw new HttpError(403, 'Viewers cannot edit SOPs.');
    await requireConnected(env);
    const d = await docFor(env, user, m[1]);
    const body = await readJson(request, 6_000_000);
    const { html } = await cleanHtml(String(body.html || ''));
    if (!html.replace(/<[^>]+>/g, '').trim() && !body.allowEmpty) throw new HttpError(400, 'The SOP is empty. Add some text before saving.');
    await writeToDrive(env, user, d, html, body.baseVersion, String(body.note || '').slice(0, 200) || null);
    return json({ ok: true });
  }

  if ((m = path.match(/^\/api\/docs\/([\w-]+)\/refresh$/)) && method === 'POST') {
    const d = await docFor(env, user, m[1]);
    await requireConnected(env);
    const meta = await gjson(env, DRIVE + '/files/' + d.id + q({ fields: FILE_FIELDS, supportsAllDrives: 'true' }));
    await env.DB.prepare('UPDATE docs SET remote_version = ?, title = ?, needs_sync = 1 WHERE id = ?').bind(String(meta.version), meta.name, d.id).run();
    await syncDoc(env, d.id);
    return json({ ok: true });
  }

  if ((m = path.match(/^\/api\/docs\/([\w-]+)\/pin$/)) && method === 'POST') {
    await docFor(env, user, m[1]);
    const had = await env.DB.prepare('DELETE FROM pins WHERE user_id = ? AND doc_id = ? RETURNING doc_id').bind(user.id, m[1]).first();
    if (!had) await env.DB.prepare('INSERT INTO pins (user_id, doc_id, at) VALUES (?, ?, ?)').bind(user.id, m[1], now()).run();
    return json({ pinned: !had });
  }

  // ---- Versions ----
  if ((m = path.match(/^\/api\/docs\/([\w-]+)\/versions$/)) && method === 'GET') {
    const d = await docFor(env, user, m[1]);
    const { results } = await env.DB.prepare(
      'SELECT v.id, v.n, v.source, v.at, v.words, v.note, u.name AS user FROM versions v LEFT JOIN users u ON u.id = v.user_id WHERE v.doc_id = ? ORDER BY v.n DESC LIMIT 200').bind(d.id).all();
    return json({ versions: results });
  }
  if ((m = path.match(/^\/api\/versions\/(\d+)$/)) && method === 'GET') {
    const v = await env.DB.prepare('SELECT * FROM versions WHERE id = ?').bind(Number(m[1])).first();
    if (!v) throw new HttpError(404, 'No such version.');
    await docFor(env, user, v.doc_id);
    return json({ ...v, html: await readBody(env, 'version_body', 'version_id', v.id) });
  }
  if ((m = path.match(/^\/api\/docs\/([\w-]+)\/restore$/)) && method === 'POST') {
    if (!canEdit(user)) throw new HttpError(403, 'Viewers cannot restore versions.');
    await requireConnected(env);
    const d = await docFor(env, user, m[1]);
    const { versionId } = await readJson(request);
    const v = await env.DB.prepare('SELECT * FROM versions WHERE id = ? AND doc_id = ?').bind(Number(versionId), d.id).first();
    if (!v) throw new HttpError(404, 'No such version.');
    const html = await readBody(env, 'version_body', 'version_id', v.id);
    if (!html) throw new HttpError(400, 'That version has no saved content to restore.');
    await writeToDrive(env, user, d, html, null, `Restored version ${v.n}`);
    return json({ ok: true });
  }

  // ---- New SOPs and folders ----
  if (path === '/api/docs' && method === 'POST') {
    if (!canEdit(user)) throw new HttpError(403, 'Viewers cannot create SOPs.');
    await requireConnected(env);
    const body = await readJson(request);
    const folder = await folderFor(env, user, String(body.folderId || ''));
    const title = String(body.title || '').trim().slice(0, 200);
    if (!title) throw new HttpError(400, 'Give the SOP a name.');
    const tpl = TEMPLATES[body.template] || TEMPLATES.standard;
    const f = await multipartCreate(env, { name: title, mimeType: GDOC, parents: [folder.id] }, tpl.html(escapeHtml(title)));
    await env.DB.prepare(`INSERT INTO docs (id, folder_id, title, mime, remote_version, drive_modified, web_url, editable, needs_sync, created_at, updated_at, owner_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
      .bind(f.id, folder.id, f.name, GDOC, String(f.version), f.modifiedTime, f.webViewLink, now(), now(), user.id).run();
    await syncDoc(env, f.id, { source: 'hq', userId: user.id, note: 'Created in HQ' });
    await logActivity(env, user.id, 'created', f.id, title);
    return json({ id: f.id });
  }
  if (path === '/api/folders' && method === 'POST') {
    if (!canEdit(user)) throw new HttpError(403, 'Viewers cannot create folders.');
    await requireConnected(env);
    const body = await readJson(request);
    const parent = await folderFor(env, user, String(body.parentId || await libraryRoot(env)));
    const name = String(body.name || '').trim().slice(0, 120);
    if (!name) throw new HttpError(400, 'Name the folder.');
    const f = await gjson(env, DRIVE + '/files' + q({ supportsAllDrives: 'true', fields: FILE_FIELDS }), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent.id] }),
    });
    await env.DB.prepare('INSERT OR REPLACE INTO folders (id, parent_id, name, path, depth, modified) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(f.id, parent.id, f.name, parent.path + f.id + '/', parent.depth + 1, f.modifiedTime).run();
    await logActivity(env, user.id, 'folder-created', null, name);
    return json({ id: f.id });
  }
  if ((m = path.match(/^\/api\/folders\/([\w-]+)$/)) && method === 'PATCH') {
    if (!canEdit(user)) throw new HttpError(403, 'Viewers cannot rename folders.');
    const f = await folderFor(env, user, m[1]);
    const name = String((await readJson(request)).name || '').trim().slice(0, 120);
    if (!name) throw new HttpError(400, 'Name the folder.');
    await gjson(env, DRIVE + '/files/' + f.id + q({ supportsAllDrives: 'true', fields: 'id' }), { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
    await env.DB.prepare('UPDATE folders SET name = ? WHERE id = ?').bind(name, f.id).run();
    return json({ ok: true });
  }

  // ---- Checklist runs ----
  if (path === '/api/runs' && method === 'POST') {
    const body = await readJson(request);
    const d = await docFor(env, user, String(body.docId || ''));
    const steps = (Array.isArray(body.steps) ? body.steps : []).map(s => String(s).slice(0, 600)).slice(0, 200);
    if (!steps.length) throw new HttpError(400, 'This SOP has no steps to run.');
    const id = uid();
    await env.DB.prepare('INSERT INTO runs (id, doc_id, user_id, steps, done, started_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, d.id, user.id, JSON.stringify(steps), '[]', now()).run();
    await logActivity(env, user.id, 'run-started', d.id);
    return json({ id });
  }
  if ((m = path.match(/^\/api\/runs\/([\w-]+)$/)) && method === 'PATCH') {
    const run = await env.DB.prepare('SELECT * FROM runs WHERE id = ?').bind(m[1]).first();
    if (!run || (run.user_id !== user.id && user.role !== 'admin')) throw new HttpError(404, 'No such run.');
    const body = await readJson(request);
    const done = Array.isArray(body.done) ? body.done.filter(n => Number.isInteger(n)).slice(0, 200) : JSON.parse(run.done);
    const finish = body.finish && !run.finished_at;
    await env.DB.prepare('UPDATE runs SET done = ?, note = COALESCE(?, note), finished_at = CASE WHEN ? THEN ? ELSE finished_at END WHERE id = ?')
      .bind(JSON.stringify(done), body.note != null ? String(body.note).slice(0, 1000) : null, finish ? 1 : 0, now(), run.id).run();
    if (finish) await logActivity(env, user.id, 'run-finished', run.doc_id, { steps: JSON.parse(run.steps).length, done: done.length });
    return json({ ok: true });
  }
  if ((m = path.match(/^\/api\/docs\/([\w-]+)\/runs$/)) && method === 'GET') {
    const d = await docFor(env, user, m[1]);
    const { results } = await env.DB.prepare(
      'SELECT r.id, r.started_at, r.finished_at, r.done, r.steps, r.note, u.name FROM runs r LEFT JOIN users u ON u.id = r.user_id WHERE r.doc_id = ? ORDER BY r.started_at DESC LIMIT 30').bind(d.id).all();
    return json({ runs: results.map(r => ({ id: r.id, startedAt: r.started_at, finishedAt: r.finished_at, name: r.name, note: r.note, total: JSON.parse(r.steps).length, done: JSON.parse(r.done).length })) });
  }

  // ---- Home, activity ----
  if (path === '/api/home' && method === 'GET') {
    const scope = scopeSql(user);
    const map = await folderMap(env);
    const pick = 'd.id, d.title, d.code, d.mime, f.path';
    const [recent, pinned, due, counts, feed] = await Promise.all([
      env.DB.prepare(`SELECT ${pick}, MAX(a.at) AS at FROM activity a JOIN docs d ON d.id = a.doc_id JOIN folders f ON f.id = d.folder_id
        WHERE a.user_id = ? AND a.kind = 'view' AND ${scope.sql} GROUP BY d.id ORDER BY at DESC LIMIT 6`).bind(user.id, ...scope.params).all(),
      env.DB.prepare(`SELECT ${pick} FROM pins p JOIN docs d ON d.id = p.doc_id JOIN folders f ON f.id = d.folder_id WHERE p.user_id = ? AND ${scope.sql} ORDER BY p.at DESC LIMIT 8`).bind(user.id, ...scope.params).all(),
      env.DB.prepare(`SELECT ${pick}, d.reviewed_at + d.review_days * ${DAY} AS due FROM docs d JOIN folders f ON f.id = d.folder_id
        WHERE d.reviewed_at IS NOT NULL AND d.reviewed_at + d.review_days * ${DAY} < ? AND ${scope.sql} ORDER BY due LIMIT 60`)
        .bind(now() + 7 * DAY, ...scope.params).all(),
      env.DB.prepare(`SELECT COUNT(*) AS docs, (SELECT COUNT(*) FROM folders) AS folders FROM docs d JOIN folders f ON f.id = d.folder_id WHERE ${scope.sql}`).bind(...scope.params).first(),
      activityFeed(env, user, null, 8),
    ]);
    const shape = r => ({ id: r.id, title: r.title, code: r.code, mime: r.mime, crumbs: crumbs(map, r.path), at: r.at, due: r.due });
    const dueOwn = due.results.map(shape).filter(d => !d.crumbs.some(c => /course/i.test(c))).slice(0, 6);
    return json({ recent: recent.results.map(shape), pinned: pinned.results.map(shape), due: dueOwn, counts, feed });
  }
  if (path === '/api/activity' && method === 'GET') {
    const before = Number(new URL(request.url).searchParams.get('before')) || null;
    return json({ items: await activityFeed(env, user, before, 60) });
  }

  // ---- Launcher tiles ----
  if (path === '/api/tiles' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM tiles ORDER BY sort').all();
    const root = await libraryRoot(env);
    const tiles = results.filter(t => user.role === 'admin' || !t.roles || JSON.parse(t.roles).includes(user.role))
      .map(t => ({ ...t, roles: t.roles ? JSON.parse(t.roles) : null, url: t.url === 'drive:' ? `https://drive.google.com/drive/folders/${root}` : t.url }));
    return json({ tiles });
  }
  if (path === '/api/tiles' && method === 'PUT') {
    if (user.role !== 'admin') throw new HttpError(403, 'Only admins can edit the launcher.');
    const { tiles } = await readJson(request);
    if (!Array.isArray(tiles) || tiles.length > 40) throw new HttpError(400, 'Bad tiles.');
    const stmts = [env.DB.prepare('DELETE FROM tiles')];
    tiles.forEach((t, i) => {
      const url = String(t.url || '');
      if (url && !/^(https:\/\/|\/|drive:$)/.test(url)) throw new HttpError(400, `"${t.title}" needs a link starting with https://`);
      const app = String(t.app || '').trim().slice(0, 300);
      if (app && (!/^[a-z][a-z0-9+.-]*:\/\//i.test(app) || /^(javascript|data|vbscript|file):/i.test(app))) throw new HttpError(400, `"${t.title}" phone app link should look like appname://`);
      stmts.push(env.DB.prepare('INSERT INTO tiles (id, title, subtitle, url, icon, color, sort, roles, internal, status, app) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .bind(String(t.id || uid()).slice(0, 40), String(t.title || 'Untitled').slice(0, 60), String(t.subtitle || '').slice(0, 120), url,
          String(t.icon || 'link').slice(0, 20), String(t.color || 'violet').slice(0, 20), i,
          Array.isArray(t.roles) && t.roles.length ? JSON.stringify(t.roles) : null, url.startsWith('/') || !url ? 1 : 0, t.status === 'soon' ? 'soon' : null, app || null));
    });
    await env.DB.batch(stmts);
    return json({ ok: true });
  }

  // ---- Drive sync controls ----
  if (path === '/api/drive/status' && method === 'GET') return json(await driveStatus(env));
  if (path === '/api/drive/sync' && method === 'POST') {
    if (!canEdit(user)) throw new HttpError(403, 'Viewers cannot run a sync.');
    const out = await syncTick(env, { docs: 4, budgetMs: 22000 });
    return json({ ...out, status: await driveStatus(env) });
  }
  if (path === '/api/drive/rescan' && method === 'POST') {
    if (user.role !== 'admin') throw new HttpError(403, 'Admins only.');
    await setSetting(env, 'scan', {});
    return json({ ok: true });
  }
  if (path === '/api/drive/retry' && method === 'POST') {
    if (!canEdit(user)) throw new HttpError(403, 'Viewers cannot run a sync.');
    await env.DB.prepare('UPDATE docs SET needs_sync = 1 WHERE sync_error IS NOT NULL').run();
    return json({ ok: true });
  }
  if (path === '/api/drive/errors' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, title, sync_error, web_url FROM docs WHERE sync_error IS NOT NULL LIMIT 100').all();
    return json({ errors: results });
  }
  return null;
}

async function activityFeed(env, user, before, limit) {
  const all = user.role !== 'viewer';
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.at, a.kind, a.doc_id, a.detail, u.name AS user, d.title, d.code FROM activity a
     LEFT JOIN users u ON u.id = a.user_id LEFT JOIN docs d ON d.id = a.doc_id
     WHERE (? OR a.user_id = ?) AND a.at < ? AND a.kind NOT IN ('login') ORDER BY a.at DESC LIMIT ?`)
    .bind(all ? 1 : 0, user.id, before || now() + 1, limit).all();
  return results.map(r => ({ ...r, detail: (() => { try { return JSON.parse(r.detail); } catch { return r.detail; } })() }));
}
