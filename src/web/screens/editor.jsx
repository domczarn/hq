import { useEffect, useRef, useState } from 'preact/hooks';
import { api, useStore, Link, navigate, setGuard, toast, ErrorBox, Sheet, ago, useAsync, loadLibrary, fmtDate } from '../core.jsx';
import { Icon } from '../icons.jsx';
import { useDoc } from './doc.jsx';

const stripNote = html => String(html || '').replace(/^<p class="hq-note">[\s\S]*?<\/p>/, '');

export function Editor({ id }) {
  const user = useStore(s => s.user);
  const { data: d, error } = useDoc(id);
  const ed = useRef();
  const [dirty, setDirty] = useState(false), [busy, setBusy] = useState(false), [note, setNote] = useState(''), [conflict, setConflict] = useState(null), [err, setErr] = useState(null);
  const [state, setState] = useState({});
  const base = useRef(null);

  useEffect(() => { if (d && ed.current && base.current === null) { ed.current.innerHTML = stripNote(d.html) || '<p><br></p>'; base.current = d.driveVersion; } }, [d]);
  useEffect(() => {
    setGuard(() => !dirtyRef.current || confirm('Leave without saving? Your changes will be lost.'));
    const bu = e => { if (dirtyRef.current) { e.preventDefault(); e.returnValue = ''; } };
    addEventListener('beforeunload', bu);
    const sel = () => {
      if (!ed.current?.contains(document.getSelection()?.anchorNode)) return;
      const block = (document.queryCommandValue('formatBlock') || 'p').toLowerCase().replace(/[<>]/g, '');
      setState({ b: document.queryCommandState('bold'), i: document.queryCommandState('italic'), u: document.queryCommandState('underline'), s: document.queryCommandState('strikeThrough'),
        ul: document.queryCommandState('insertUnorderedList'), ol: document.queryCommandState('insertOrderedList'), block });
    };
    document.addEventListener('selectionchange', sel);
    return () => { setGuard(null); removeEventListener('beforeunload', bu); document.removeEventListener('selectionchange', sel); };
  }, []);
  const dirtyRef = useRef(false);
  const markDirty = () => { if (!dirtyRef.current) { dirtyRef.current = true; setDirty(true); } };

  const cmd = (c, v = null) => { ed.current.focus(); document.execCommand(c, false, v); markDirty(); };
  const link = () => {
    const url = prompt('Link address (https://…)');
    if (url && /^https?:\/\//i.test(url)) cmd('createLink', url);
  };
  const save = async (force = false) => {
    setBusy(true); setErr(null);
    try {
      await api(`/api/docs/${id}/content`, { method: 'PUT', body: { html: ed.current.innerHTML, baseVersion: force ? null : base.current, note } });
      dirtyRef.current = false; setDirty(false);
      toast('Saved to Google Docs'); loadLibrary(true);
      navigate('/sops/d/' + id, { replace: true });
    } catch (e) {
      if (e.status === 409 && e.data?.conflict) setConflict(e.data);
      else setErr(e);
    } finally { setBusy(false); }
  };
  useEffect(() => {
    const k = e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (dirtyRef.current) save(); } };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  });
  const onPaste = e => {
    // Keep structure from Google Docs / Word, drop their styling. The server cleans again on save.
    const html = e.clipboardData.getData('text/html');
    if (!html) return;
    e.preventDefault();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('style,script,meta,link').forEach(n => n.remove());
    doc.querySelectorAll('*').forEach(n => { for (const a of [...n.attributes]) if (!['href', 'src', 'alt', 'colspan', 'rowspan'].includes(a.name)) n.removeAttribute(a.name); });
    document.execCommand('insertHTML', false, doc.body.innerHTML);
    markDirty();
  };

  if (error) return <ErrorBox error={error} />;
  if (d && !d.editable) return <div class="page-enter"><ErrorBox error={{ message: user.role === 'viewer' ? 'Viewers cannot edit SOPs.' : 'Only Google Docs can be edited in HQ. Open this one in Drive.' }} /><Link class="btn" href={'/sops/d/' + id}>Back</Link></div>;
  const B = ({ c, v, icon, label, on }) => <button type="button" class={on ? 'on' : ''} title={label} aria-label={label} onMouseDown={e => e.preventDefault()} onClick={() => cmd(c, v)}><Icon name={icon} /></button>;
  return (
    <div class="page-enter editor-wrap" style="margin:0 auto">
      <div class="ph" style="margin-bottom:14px">
        <div><p class="eyebrow">{d?.code || 'Editing'}</p><h1 style="font-size:24px">{d?.title || '…'}</h1></div>
        <Link class="btn ghost" href={'/sops/d/' + id}>Cancel</Link>
      </div>
      {d?.hasImages ? <div class="banner warn"><Icon name="info" /><div class="t">This SOP has images. HQ keeps them, but layouts like columns or text boxes get simplified when you save. For heavy layout changes, <a href={d.webUrl} target="_blank" rel="noopener noreferrer">edit it in Google Docs</a>.</div></div> : null}
      <ErrorBox error={err} />
      <div class="toolbar" role="toolbar" aria-label="Formatting">
        <select aria-label="Text style" value={['h1', 'h2', 'h3'].includes(state.block) ? state.block : 'p'} onChange={e => cmd('formatBlock', e.target.value)}>
          <option value="p">Paragraph</option><option value="h1">Title</option><option value="h2">Heading</option><option value="h3">Subheading</option>
        </select>
        <span class="sep" />
        <B c="bold" icon="bold" label="Bold" on={state.b} /><B c="italic" icon="italic" label="Italic" on={state.i} /><B c="underline" icon="underline" label="Underline" on={state.u} /><B c="strikeThrough" icon="strike" label="Strikethrough" on={state.s} />
        <span class="sep" />
        <B c="insertUnorderedList" icon="ul" label="Bulleted list" on={state.ul} /><B c="insertOrderedList" icon="ol" label="Numbered list (steps)" on={state.ol} />
        <B c="formatBlock" v="blockquote" icon="quote" label="Callout" on={state.block === 'blockquote'} />
        <button type="button" title="Link" aria-label="Link" onMouseDown={e => e.preventDefault()} onClick={link}><Icon name="link" /></button>
        <B c="insertHorizontalRule" icon="hr" label="Divider" />
        <span class="sep hide-m" />
        <B c="removeFormat" icon="eraser" label="Clear formatting" />
        <B c="undo" icon="undo" label="Undo" /><B c="redo" icon="redo" label="Redo" />
      </div>
      {!d ? <div class="skeleton" style="height:60vh;border-radius:20px" /> :
        <div ref={ed} class="editable prose" contentEditable spellcheck onInput={markDirty} onPaste={onPaste} aria-label="SOP content" />}
      {dirty && <div class="savebar">
        <input class="input" placeholder="What changed? (optional, shows in history)" value={note} onInput={e => setNote(e.target.value)} />
        <button class="btn ghost" onClick={() => { if (confirm('Discard your changes?')) { ed.current.innerHTML = stripNote(d.html); dirtyRef.current = false; setDirty(false); } }}>Discard</button>
        <button class="btn violet" disabled={busy} onClick={() => save()}>{busy ? <span class="spinner" /> : <><Icon name="check" />Save to Google Docs</>}</button>
      </div>}
      <Sheet open={!!conflict} onClose={() => setConflict(null)} title="Changed in Google Docs" sub={`Someone edited this SOP in Google Docs ${conflict?.driveModified ? ago(conflict.driveModified) : 'just now'}, after you opened it here.`}
        footer={close => <>
          <button class="btn ghost" onClick={() => { navigator.clipboard.writeText(ed.current.innerText); toast('Your text is copied'); }}><Icon name="copy" />Copy my text</button>
          <button class="btn" onClick={() => { dirtyRef.current = false; close(); location.reload(); }}>Load their version</button>
          <button class="btn danger" onClick={() => { close(); save(true); }}>Overwrite with mine</button>
        </>}>
        <p class="muted" style="margin:0;font-size:14px">Overwriting replaces their changes. Both versions stay in History, so nothing is lost for good.</p>
      </Sheet>
    </div>
  );
}

// ---------- History & diff ----------
function blocks(html) {
  const doc = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html');
  return [...doc.body.firstChild.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,tr,blockquote,pre')]
    .filter(el => !el.querySelector('p,li,tr'))
    .map(el => ({ tag: el.tagName.toLowerCase(), text: el.textContent.replace(/\s+/g, ' ').trim() })).filter(b => b.text);
}
function diff(a, b) {
  const n = a.length, m = b.length;
  if (n * m > 1_500_000) return [...a.map(x => ({ ...x, op: 'del' })), ...b.map(x => ({ ...x, op: 'add' }))];
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i].text === b[j].text ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i].text === b[j].text) { out.push({ ...b[j], op: 'same' }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ ...a[i++], op: 'del' });
    else out.push({ ...b[j++], op: 'add' });
  }
  while (i < n) out.push({ ...a[i++], op: 'del' });
  while (j < m) out.push({ ...b[j++], op: 'add' });
  return out;
}

const SRC = { drive: 'Edited in Google Docs', hq: 'Edited in HQ', import: 'First imported', app: 'Edited in HQ' };

export function History({ id }) {
  const user = useStore(s => s.user);
  const { data: d } = useDoc(id);
  const list = useAsync(() => api(`/api/docs/${id}/versions`), [id]);
  const [sel, setSel] = useState(null), [mode, setMode] = useState('changes'), [cur, setCur] = useState(null), [prev, setPrev] = useState(null), [restoring, setRestoring] = useState(false), [confirmOpen, setConfirm] = useState(false);
  const versions = list.data?.versions || [];
  useEffect(() => { if (versions.length && !sel) setSel(versions[0].id); }, [versions.length]);
  useEffect(() => {
    if (!sel) return;
    const idx = versions.findIndex(v => v.id === sel);
    setCur(null); setPrev(null);
    api('/api/versions/' + sel).then(setCur);
    if (versions[idx + 1]) api('/api/versions/' + versions[idx + 1].id).then(setPrev); else setPrev({ html: '' });
  }, [sel]);
  const restore = async () => {
    setRestoring(true);
    try { await api(`/api/docs/${id}/restore`, { method: 'POST', body: { versionId: sel } }); toast('Version restored to Google Docs'); navigate('/sops/d/' + id); }
    catch (e) { toast(e.message, 'bad', 5000); setRestoring(false); }
  };
  const isLatest = versions[0]?.id === sel;
  const rows = cur && prev ? diff(blocks(prev.html), blocks(cur.html)) : null;
  const changed = rows ? rows.filter(r => r.op !== 'same').length : 0;
  return (
    <div class="page-enter">
      <div class="crumbs"><Link href={'/sops/d/' + id}><Icon name="chevL" /> {d?.title || 'Back'}</Link></div>
      <div class="ph"><div><h1>Version history</h1><p>Every save from HQ and every change made in Google Docs, kept forever.</p></div></div>
      <div class="versions">
        <div class="card vlist">
          {list.loading && <div class="empty">Loading…</div>}
          {versions.map((v, i) => (
            <button key={v.id} class={sel === v.id ? 'on' : ''} onClick={() => setSel(v.id)}>
              <b>Version {v.n}{i === 0 ? ' · current' : ''}</b>
              <small>{SRC[v.source] || v.source}{v.user ? ` by ${v.user}` : ''}</small>
              <small>{fmtDate(v.at)}, {new Date(v.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}{v.note ? ` · ${v.note}` : ''}</small>
            </button>))}
        </div>
        <div>
          <div style="display:flex;gap:8px;align-items:center;margin-bottom:14px;flex-wrap:wrap">
            <div class="segmented"><button class={mode === 'changes' ? 'on' : ''} onClick={() => setMode('changes')}>Changes</button><button class={mode === 'full' ? 'on' : ''} onClick={() => setMode('full')}>Full version</button></div>
            {rows && mode === 'changes' && <span class="muted" style="font-size:13px">{changed ? `${changed} blocks changed` : 'No text changes (formatting or title only)'}</span>}
            <span style="flex:1" />
            {user.role !== 'viewer' && !isLatest && sel && <button class="btn violet" onClick={() => setConfirm(true)}><Icon name="history" />Restore this version</button>}
          </div>
          <div class="card pad">
            {!cur ? <div class="skeleton" style="height:300px" /> : mode === 'full'
              ? <div class="prose" dangerouslySetInnerHTML={{ __html: cur.html || '<p class="muted">No content saved for this version.</p>' }} />
              : <div class="prose">{rows ? rows.map((r, i) => r.op === 'same' ? <p key={i} class="dim" style="font-size:14px">{r.text.slice(0, 220)}{r.text.length > 220 ? '…' : ''}</p> : <p key={i} class={r.op === 'add' ? 'diff-add' : 'diff-del'}>{r.text}</p>) : <div class="skeleton" style="height:300px" />}</div>}
          </div>
        </div>
      </div>
      <Sheet open={confirmOpen} onClose={() => setConfirm(false)} title="Restore this version?" sub="It becomes the current version in Google Docs. The version it replaces stays in history."
        footer={close => <><button class="btn ghost" onClick={close}>Cancel</button><button class="btn violet" disabled={restoring} onClick={restore}>{restoring ? <span class="spinner" /> : 'Restore'}</button></>} />
    </div>
  );
}
