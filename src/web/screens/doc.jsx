import { useEffect, useRef, useState } from 'preact/hooks';
import { api, useStore, useAsync, Link, navigate, useRoute, ago, fmtDate, dueLabel, Menu, Sheet, ErrorBox, toast, loadLibrary, Portal } from '../core.jsx';
import { Icon } from '../icons.jsx';
import { useLibrary, Crumbs, folderOptions } from './library.jsx';

export function useDoc(id) {
  const d = useAsync(() => api('/api/docs/' + id), [id]);
  // Keep polling while Drive is still importing this one.
  useEffect(() => {
    if (!d.data?.pending) return;
    const t = setTimeout(d.reload, 3500); return () => clearTimeout(t);
  }, [d.data]);
  return d;
}

export function flashTo(hash, root = document) {
  if (!hash) return;
  const el = root.querySelector('#' + CSS.escape(hash));
  if (!el) return;
  el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

function Toc({ container, html }) {
  const [heads, setHeads] = useState([]), [on, setOn] = useState(null);
  useEffect(() => {
    const el = container.current; if (!el) return;
    const hs = [...el.querySelectorAll('h1[id],h2[id],h3[id],h4[id]')].filter(h => h.textContent.trim());
    setHeads(hs.map(h => ({ id: h.id, text: h.textContent.trim().slice(0, 80), level: Number(h.tagName[1]) })));
    const io = new IntersectionObserver(entries => { const v = entries.filter(e => e.isIntersecting); if (v.length) setOn(v[0].target.id); }, { rootMargin: '-80px 0px -70% 0px' });
    hs.forEach(h => io.observe(h));
    return () => io.disconnect();
  }, [html]);
  if (heads.length < 2) return null;
  const min = Math.min(...heads.map(h => h.level));
  return <><b>CONTENTS</b>{heads.map(h => <a key={h.id} href={'#' + h.id} class={(on === h.id ? 'on ' : '') + 'l' + (h.level - min + 2)} onClick={e => { e.preventDefault(); history.replaceState(null, '', '#' + h.id); flashTo(h.id); }}>{h.text}</a>)}</>;
}

export function Doc({ id }) {
  const r = useRoute();
  const user = useStore(s => s.user);
  const { data: d, error, reload } = useDoc(id);
  const L = useLibrary();
  const body = useRef();
  const [run, setRun] = useState(false), [details, setDetails] = useState(false), [pinned, setPinned] = useState(false);
  // PDFs open on the original; arriving from search or Ask HQ (with a section in the link) opens the text so it can highlight.
  const [pdfView, setPdfView] = useState(() => r.hash ? 'text' : 'pdf');
  useEffect(() => { if (d) setPinned(d.pinned); }, [d]);
  useEffect(() => { if (d?.html && r.hash) setTimeout(() => flashTo(r.hash, body.current), 120); }, [d?.html, r.hash]);
  if (error) return <div class="page-enter"><ErrorBox error={error} /><Link class="btn" href="/sops"><Icon name="chevL" />Back to the library</Link></div>;
  if (!d) return <div class="page-enter"><div class="skeleton" style="height:16px;width:240px;margin-bottom:18px" /><div class="skeleton" style="height:40px;width:60%;margin-bottom:28px" />{[90, 100, 95, 70, 100, 85].map((w, i) => <div key={i} class="skeleton" style={`height:15px;width:${w}%;margin-bottom:12px`} />)}</div>;
  const editor = user.role !== 'viewer';
  const due = dueLabel(d.due);
  const markReviewed = async () => { await api('/api/docs/' + id, { method: 'PATCH', body: { reviewed: true } }); toast('Marked as reviewed'); reload(); };
  const pin = async () => { const x = await api(`/api/docs/${id}/pin`, { method: 'POST', body: {} }); setPinned(x.pinned); toast(x.pinned ? 'Pinned to Home' : 'Unpinned'); };
  const refresh = async () => { toast('Pulling the latest from Drive…'); await api(`/api/docs/${id}/refresh`, { method: 'POST', body: {} }); reload(); loadLibrary(true); };
  const copy = () => { navigator.clipboard.writeText(location.origin + '/sops/d/' + id); toast('Link copied'); };
  const isFile = !d.html || d.html.replace(/<p class="hq-note">.*?<\/p>/, '').trim() === '';
  return (
    <div class="page-enter">
      {L.lib && <Crumbs L={L} id={d.folderId} />}
      <div class="docwrap">
        <article>
          <header class="dochead">
            <div class="docmeta">
              {d.code && <span class="chip code">{d.code}</span>}
              {due && <span class={'chip ' + due.cls}>{due.text}</span>}
              {d.pending && <span class="chip"><span class="spinner" style="width:11px;height:11px;border-width:1.5px" />Syncing</span>}
              {d.syncError && <span class="chip bad" title={d.syncError}>Last sync failed</span>}
              <span class="dim" style="font-size:13px">Updated {ago(d.driveModified)}</span>
            </div>
            <h1>{d.title}</h1>
          </header>
          <div class="docbar">
            {d.editable ? <Link class="btn primary" href={`/sops/d/${id}/edit`}><Icon name="edit" />Edit</Link> : null}
            <button class="btn" onClick={() => setRun(true)}><Icon name="play" />Run checklist</button>
            <Link class="btn" href={`/sops/d/${id}/history`}><Icon name="history" /><span class="hide-m">History</span><span class="chip" style="height:20px">{d.versions}</span></Link>
            <button class={'btn icon' + (pinned ? ' violet' : '')} onClick={pin} aria-label={pinned ? 'Unpin' : 'Pin'} title={pinned ? 'Unpin' : 'Pin to Home'}><Icon name="star" /></button>
            {d.webUrl && <a class="btn icon" href={d.webUrl} target="_blank" rel="noopener noreferrer" aria-label="Open in Google Drive" title="Open in Google Drive"><Icon name="ext" /></a>}
            <Menu items={[
              editor && { icon: 'check', label: 'Mark as reviewed', onClick: markReviewed },
              editor && { icon: 'settings', label: 'Details, owner & review cycle', onClick: () => setDetails(true) },
              { icon: 'refresh', label: 'Pull latest from Drive', onClick: refresh },
              { icon: 'copy', label: 'Copy link', onClick: copy },
              '-', d.webUrl && { icon: 'drive', label: 'Open in Google Drive', href: d.webUrl },
            ]} />
          </div>
          {d.mime === 'application/pdf' && !isFile && <div class="segmented" style="max-width:260px;margin-bottom:16px">
            <button class={pdfView === 'pdf' ? 'on' : ''} onClick={() => setPdfView('pdf')}>PDF</button>
            <button class={pdfView === 'text' ? 'on' : ''} onClick={() => setPdfView('text')}>Searchable text</button>
          </div>}
          {(isFile || (d.mime === 'application/pdf' && pdfView === 'pdf')) && d.webUrl && !d.pending &&
            <div>{isFile && <div class="prose" dangerouslySetInnerHTML={{ __html: d.html }} />}<iframe src={d.webUrl.replace(/\/(edit|view)[^/]*$/, '/preview')} style="width:100%;height:78vh;border:1px solid var(--line);border-radius:16px;background:#fff" title={d.title} loading="lazy" /></div>}
          {!isFile && <div ref={body} class="prose" hidden={d.mime === 'application/pdf' && pdfView === 'pdf'} dangerouslySetInnerHTML={{ __html: d.html || '<p class="hq-note">Importing this SOP from Google Drive…</p>' }} />}
        </article>
        <aside class="toc">
          <Toc container={body} html={d.html} />
          <div class="side-card">
            <div><span>Owner</span><span>{d.owner?.name || 'Unassigned'}</span></div>
            <div><span>Last edit</span><span>{fmtDate(d.driveModified)}</span></div>
            <div><span>Reviewed</span><span>{d.reviewedAt ? fmtDate(d.reviewedAt) : 'Never'}</span></div>
            <div><span>Review cycle</span><span>{d.reviewDays} days</span></div>
            {d.words ? <div><span>Length</span><span>{Math.max(1, Math.round(d.words / 220))} min read</span></div> : null}
            {d.lastRun && <div><span>Last run</span><span>{d.lastRun.name || 'Someone'}, {ago(d.lastRun.finished_at || d.lastRun.started_at)}</span></div>}
          </div>
        </aside>
      </div>
      {run && <RunMode doc={d} container={body} onClose={() => setRun(false)} />}
      {details && L.lib && <DetailsSheet d={d} L={L} onClose={() => setDetails(false)} onSaved={() => { reload(); loadLibrary(true); }} />}
    </div>
  );
}

function DetailsSheet({ d, L, onClose, onSaved }) {
  const [f, setF] = useState({ title: d.title, ownerId: d.owner?.id || '', reviewDays: d.reviewDays, folderId: d.folderId });
  const [people, setPeople] = useState([]), [busy, setBusy] = useState(false), [error, setError] = useState(null);
  useEffect(() => { api('/api/people').then(x => setPeople(x.people)).catch(() => {}); }, []);
  const save = async close => {
    setBusy(true); setError(null);
    try { await api('/api/docs/' + d.id, { method: 'PATCH', body: f }); toast('Saved'); onSaved(); close(); } catch (e) { setError(e); setBusy(false); }
  };
  return (
    <Sheet open onClose={onClose} title="SOP details" sub="Name and folder changes are made in Google Drive too."
      footer={close => <><button class="btn ghost" onClick={close}>Cancel</button><button class="btn primary" disabled={busy} onClick={() => save(close)}>{busy ? <span class="spinner" /> : 'Save'}</button></>}>
      <ErrorBox error={error} />
      <label class="field"><span>Name</span><input class="input" value={f.title} onInput={e => setF({ ...f, title: e.target.value })} /></label>
      <label class="field"><span>Folder</span><select class="input" value={f.folderId} onChange={e => setF({ ...f, folderId: e.target.value })}>{folderOptions(L).map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
      <label class="field"><span>Owner</span><select class="input" value={f.ownerId} onChange={e => setF({ ...f, ownerId: e.target.value })}><option value="">Unassigned</option>{people.map(p => <option key={p.id} value={p.id}>{p.name || p.email}</option>)}</select><small>Who keeps this SOP accurate.</small></label>
      <label class="field"><span>Review every</span><select class="input" value={f.reviewDays} onChange={e => setF({ ...f, reviewDays: Number(e.target.value) })}>{[30, 60, 90, 180, 365].map(n => <option key={n} value={n}>{n} days</option>)}</select><small>It shows under "Due for review" on Home when the time is up.</small></label>
    </Sheet>
  );
}

// ---------- Checklist run mode ----------
export function extractSteps(html) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstChild;
  const text = el => el.textContent.replace(/\s+/g, ' ').trim();
  const heads = [...root.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(h => /step|process|checklist|procedure|how to|tasks|instructions/i.test(h.textContent));
  const out = [];
  for (const h of heads) {
    const level = Number(h.tagName[1]);
    for (let el = h.nextElementSibling; el; el = el.nextElementSibling) {
      if (/^H[1-6]$/.test(el.tagName) && Number(el.tagName[1]) <= level) break;
      if (el.tagName === 'OL' || el.tagName === 'UL') el.querySelectorAll(':scope > li').forEach(li => text(li) && out.push(text(li)));
      else if (el.tagName === 'LI' && text(el)) out.push(text(el));
    }
  }
  if (out.length) return out;
  const ol = [...root.querySelectorAll('ol > li')].map(text).filter(Boolean);
  if (ol.length) return ol;
  return [...root.querySelectorAll('li')].map(text).filter(Boolean);
}

function burst(x, y) {
  const colors = ['#a78bfa', '#6ee7b7', '#fbbf24', '#7dd3fc', '#f0abfc'];
  for (let i = 0; i < 28; i++) {
    const p = document.createElement('i'); p.className = 'burst';
    const a = Math.random() * Math.PI * 2, d = 80 + Math.random() * 160;
    p.style.cssText = `left:${x}px;top:${y}px;background:${colors[i % 5]};--x:${Math.cos(a) * d}px;--y:${Math.sin(a) * d - 60}px;--r:${Math.random() * 540}deg`;
    document.body.appendChild(p); setTimeout(() => p.remove(), 1100);
  }
}

function RunMode({ doc, onClose }) {
  const [steps] = useState(() => extractSteps(doc.html || ''));
  const [done, setDone] = useState([]), [runId, setRunId] = useState(null), [note, setNote] = useState(''), [closing, setClosing] = useState(false), [finished, setFinished] = useState(false);
  const save = useRef();
  useEffect(() => { document.body.style.overflow = 'hidden'; return () => { document.body.style.overflow = ''; }; }, []);
  useEffect(() => { if (steps.length) api('/api/runs', { method: 'POST', body: { docId: doc.id, steps } }).then(x => setRunId(x.id)).catch(e => toast(e.message, 'bad')); }, []);
  const close = () => { setClosing(true); setTimeout(onClose, 180); };
  const toggle = (i, e) => {
    const next = done.includes(i) ? done.filter(x => x !== i) : [...done, i];
    setDone(next);
    clearTimeout(save.current);
    save.current = setTimeout(() => runId && api('/api/runs/' + runId, { method: 'PATCH', body: { done: next } }).catch(() => {}), 400);
    if (next.length === steps.length && !done.includes(i)) { const r = e.currentTarget.getBoundingClientRect(); burst(r.left + 30, r.top + 20); }
  };
  const finish = async () => {
    if (runId) await api('/api/runs/' + runId, { method: 'PATCH', body: { done, note, finish: true } }).catch(() => {});
    setFinished(true); toast(`Run logged: ${done.length}/${steps.length} steps`); setTimeout(close, 500);
  };
  const pct = steps.length ? done.length / steps.length : 0, C = 2 * Math.PI * 27;
  return (
    <Portal><div class={'run' + (closing ? ' closing' : '')} role="dialog" aria-label="Run checklist">
      <div class="run-in">
        <div class="run-top">
          <div class="ring"><svg viewBox="0 0 64 64"><defs><linearGradient id="rg"><stop offset="0" stop-color="#8b5cf6" /><stop offset="1" stop-color="#6ee7b7" /></linearGradient></defs>
            <circle class="bg" cx="32" cy="32" r="27" /><circle class="fg" cx="32" cy="32" r="27" stroke-dasharray={C} stroke-dashoffset={C * (1 - pct)} /></svg><b>{Math.round(pct * 100)}%</b></div>
          <div style="flex:1;min-width:0"><p class="eyebrow" style="margin:0 0 4px">{doc.code || 'Checklist'}</p><h1>{doc.title}</h1><p>{done.length} of {steps.length} done</p></div>
          <button class="btn icon" onClick={close} aria-label="Close"><Icon name="x" /></button>
        </div>
        {!steps.length ? <div class="card pad"><p class="muted" style="margin:0">This SOP has no numbered or bulleted steps to tick off. Add a "Step-By-Step Process" list to it and run it again.</p></div> :
          <div class="steps">{steps.map((s, i) => (
            <button key={i} class={'step' + (done.includes(i) ? ' done' : '')} style={{ '--i': Math.min(i, 20) }} onClick={e => toggle(i, e)} aria-pressed={done.includes(i)}>
              <span class="bx"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></span>
              <span class="n">{String(i + 1).padStart(2, '0')}</span><span class="tx">{s}</span>
            </button>))}</div>}
        {steps.length > 0 && <div style="margin-top:20px;display:grid;gap:10px">
          <textarea class="input" placeholder="Notes for this run (optional): client name, anything odd…" value={note} onInput={e => setNote(e.target.value)} />
          <button class={'btn lg block ' + (done.length === steps.length ? 'violet' : 'primary')} onClick={finish} disabled={finished}>{done.length === steps.length ? 'Finish and log run' : `Log run (${done.length}/${steps.length})`}</button>
        </div>}
      </div>
    </div></Portal>
  );
}
