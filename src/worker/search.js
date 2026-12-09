// Full-text search over every synced SOP (SQLite FTS5 in D1) and the Ask HQ assistant (Claude) that answers with citations.
import { HttpError, json, readJson, rateLimit, logActivity } from './util.js';

const STOP = new Set('a an and are as at be but by can do does for from how i if in into is it its me my of on or our should so that the their them then there these this to us was we what when where which who why will with you your'.split(' '));

export function terms(text, max = 10) {
  const words = String(text || '').toLowerCase().normalize('NFKD').match(/[\p{L}\p{N}]+/gu) || [];
  return [...new Set(words.filter(w => (w.length > 1 || /\d/.test(w)) && !STOP.has(w)))].slice(0, max);
}
const fts = (list, op) => list.map(t => `"${t.replace(/"/g, '')}"*`).join(op);

export function scopeSql(user, alias = 'f') {
  if (!user.scope || !user.scope.length) return { sql: '1=1', params: [] };
  // instr, not LIKE: D1 rejects LIKE patterns over 50 bytes and folder paths get long.
  return { sql: '(' + user.scope.map(() => `instr(${alias}.path, ?) > 0`).join(' OR ') + ')', params: user.scope.map(id => `/${id}/`) };
}

let folderCache = { at: 0, map: null };
export async function folderMap(env) {
  if (folderCache.map && Date.now() - folderCache.at < 15000) return folderCache.map;
  const { results } = await env.DB.prepare('SELECT id, name, path, parent_id FROM folders').all();
  folderCache = { at: Date.now(), map: new Map(results.map(r => [r.id, r])) };
  return folderCache.map;
}
export function crumbs(map, path) {
  return String(path || '').split('/').filter(Boolean).slice(1).map(id => map.get(id)?.name).filter(Boolean);
}
const isCourse = names => names.some(n => /course library|course/i.test(n));

async function rawSearch(env, user, list, op, limit) {
  if (!list.length) return [];
  const scope = scopeSql(user);
  const { results } = await env.DB.prepare(
    `SELECT c.doc_id, c.anchor, c.heading, c.body, snippet(chunks, 4, char(1), char(2), '…', 16) AS snip, bm25(chunks, 0, 0, 8.0, 4.0, 1.0) AS score,
       d.title, d.code, d.mime, f.path
     FROM chunks c JOIN docs d ON d.id = c.doc_id JOIN folders f ON f.id = d.folder_id
     WHERE chunks MATCH ? AND ${scope.sql} ORDER BY score LIMIT ?`).bind(fts(list, op), ...scope.params, limit).all().catch(() => ({ results: [] }));
  return results;
}

export async function search(env, user, query, limit = 24) {
  const list = terms(query);
  const map = await folderMap(env);
  const scope = scopeSql(user);
  const out = new Map();
  // Exact SOP code or title hits first.
  const code = String(query).trim().toUpperCase();
  const titleRows = (await env.DB.prepare(
    `SELECT d.id, d.title, d.code, d.mime, d.summary, f.path FROM docs d JOIN folders f ON f.id = d.folder_id
     WHERE (d.code = ? OR ${list.length ? list.map(() => 'd.title LIKE ?').join(' AND ') : '0'}) AND ${scope.sql} LIMIT 8`)
    .bind(code, ...list.map(t => `%${t.slice(0, 40)}%`), ...scope.params).all()).results;
  for (const d of titleRows) out.set(d.id, { id: d.id, title: d.title, code: d.code, mime: d.mime, crumbs: crumbs(map, d.path), titleHit: true, matches: [{ anchor: null, heading: '', snippet: d.summary || '' }], score: -1000 });
  let rows = await rawSearch(env, user, list, ' ', 80);
  if (rows.length < 6) rows = rows.concat(await rawSearch(env, user, list, ' OR ', 80));
  for (const r of rows) {
    const names = crumbs(map, r.path);
    const score = r.score * (isCourse(names) ? 0.7 : 1);
    const hit = out.get(r.doc_id) || { id: r.doc_id, title: r.title, code: r.code, mime: r.mime, crumbs: names, matches: [], score };
    if (hit.matches.length < 3 && !hit.matches.some(m => m.anchor === r.anchor && m.snippet === r.snip)) hit.matches.push({ anchor: r.anchor, heading: r.heading, snippet: r.snip });
    hit.score = Math.min(hit.score, score);
    out.set(r.doc_id, hit);
  }
  return [...out.values()].sort((a, b) => a.score - b.score).slice(0, limit);
}

export async function handleSearch(request, env, path, user) {
  if (path === '/api/search' && request.method === 'GET') {
    const qy = new URL(request.url).searchParams.get('q') || '';
    if (qy.trim().length < 2) return json({ results: [] });
    return json({ results: await search(env, user, qy) });
  }
  if (path === '/api/ask' && request.method === 'POST') return ask(request, env, user);
  return null;
}

// ---------- Ask HQ ----------

async function claude(env, body, signal) {
  return fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', signal,
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function expandQuery(env, question) {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 4500);
  try {
    const res = await claude(env, {
      model: env.AI_FAST_MODEL || 'claude-haiku-5-5', max_tokens: 160,
      system: 'You write search keywords for an internal SOP library of Booked & Paid, a marketing agency that books appointments for US deck builders (GoHighLevel, Meta ads, A2P SMS, sales calls, onboarding, fulfilment). Reply with only a JSON array of 6 to 12 short keywords or phrases, including synonyms and the jargon an SOP would use.',
      messages: [{ role: 'user', content: question }],
    }, ctl.signal);
    if (!res.ok) return [];
    const data = await res.json();
    const text = data.content?.map(c => c.text || '').join('') || '';
    const arr = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
    return Array.isArray(arr) ? arr.map(String).slice(0, 12) : [];
  } catch { return []; } finally { clearTimeout(timer); }
}

async function retrieve(env, user, question, extra) {
  const map = await folderMap(env);
  const list = [...new Set([...terms(question, 12), ...extra.flatMap(k => terms(k, 4))])].slice(0, 24);
  const rows = await rawSearch(env, user, list, ' OR ', 60);
  const ranked = rows.map(r => { const names = crumbs(map, r.path); return { ...r, names, rank: r.score * (isCourse(names) ? 0.6 : 1) }; })
    .sort((a, b) => a.rank - b.rank);
  const perDoc = new Map(), picked = [];
  for (const r of ranked) {
    const n = perDoc.get(r.doc_id) || 0;
    if (n >= 3) continue;
    perDoc.set(r.doc_id, n + 1); picked.push(r);
    if (picked.length >= 12) break;
  }
  return picked.map((r, i) => ({
    n: i + 1, docId: r.doc_id, code: r.code, title: r.title, heading: r.heading, anchor: r.anchor, crumbs: r.names,
    course: isCourse(r.names), text: r.body.slice(0, 1600),
  }));
}

const SYSTEM = `You are HQ, the operations assistant inside Booked & Paid HQ. Booked & Paid Ltd is a UK agency that books qualified homeowner appointments for US deck and outdoor living builders on a Pay Per Shown Appointment model, run on GoHighLevel.

Answer the question using ONLY the numbered sources provided. Rules:
- Cite every claim with its source marker like [S2]; put markers right after the sentence they support. Use several markers when several sources agree.
- Lead with the direct answer. Then give the steps or detail, as short numbered steps when it is a process.
- Prefer Booked & Paid's own SOPs. Sources marked (course reference) come from training courses: use them to fill gaps and say they are course guidance, not B&P's own SOP.
- If the sources conflict, say so and say which one looks newer or more specific.
- If the sources do not cover the question, say plainly that no SOP covers it yet, give the closest SOP if any, and suggest what a new SOP should cover. Never invent steps, prices, numbers or settings.
- Write in plain UK English. No em dashes. Keep it tight: no filler, no motivational lines.`;

async function ask(request, env, user) {
  if (!env.ANTHROPIC_API_KEY) throw new HttpError(503, 'Ask HQ needs an ANTHROPIC_API_KEY secret in Cloudflare (Workers → hq → Settings → Variables and Secrets).');
  await rateLimit(env, 'ask:' + user.id, 40, 600000, 'That is a lot of questions in a short time. Give it a few minutes.');
  const body = await readJson(request, 200_000);
  const question = String(body.q || '').trim().slice(0, 2000);
  if (question.length < 2) throw new HttpError(400, 'Ask a question.');
  const history = (Array.isArray(body.history) ? body.history : []).slice(-6)
    .map(h => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: String(h.content || '').slice(0, 4000) })).filter(h => h.content);
  const lastUser = [...history].reverse().find(h => h.role === 'user')?.content || '';

  const extra = await expandQuery(env, lastUser ? `${lastUser}\nFollow-up: ${question}` : question);
  const sources = await retrieve(env, user, question + ' ' + lastUser.slice(0, 200), extra);
  await logActivity(env, user.id, 'ask', null, { q: question.slice(0, 160), sources: sources.length });

  const context = sources.length
    ? sources.map(s => `[S${s.n}] ${s.code || ''} "${s.title}"${s.heading ? ' > ' + s.heading : ''}${s.course ? ' (course reference)' : ''}\nFolder: ${s.crumbs.join(' / ')}\n${s.text}`).join('\n\n---\n\n')
    : 'No sources matched this question.';
  const messages = [...history, { role: 'user', content: `Sources:\n\n${context}\n\n---\n\nQuestion: ${question}` }];

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const te = new TextEncoder();
  const send = (event, data) => writer.write(te.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));

  (async () => {
    try {
      await send('sources', sources.map(({ text, ...s }) => ({ ...s, preview: text.slice(0, 220) })));
      const res = await claude(env, { model: env.AI_MODEL || 'claude-sonnet-5-5', max_tokens: 1500, stream: true, system: SYSTEM, messages });
      if (!res.ok || !res.body) { const t = await res.text(); await send('error', { message: 'The AI did not answer (' + res.status + '). ' + t.slice(0, 200) }); return; }
      const reader = res.body.getReader(); const td = new TextDecoder(); let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += td.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = block.split('\n').find(l => l.startsWith('data: '));
          if (!line) continue;
          try {
            const ev = JSON.parse(line.slice(6));
            if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') await send('delta', { t: ev.delta.text });
            else if (ev.type === 'error') await send('error', { message: ev.error?.message || 'AI error' });
          } catch {}
        }
      }
      await send('done', {});
    } catch (e) { await send('error', { message: String(e.message || e) }).catch(() => {}); }
    finally { await writer.close().catch(() => {}); }
  })();

  return new Response(readable, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
}
