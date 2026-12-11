import { useEffect, useMemo, useState } from 'preact/hooks';
import { Fragment } from 'preact';
import { api, useStore, loadLibrary, Logo, Link, navigate, useRoute, ago, Sheet, ErrorBox, toast, dueLabel } from '../core.jsx';
import { Icon, mimeIcon, mimeClass } from '../icons.jsx';

const openSet = new Set(JSON.parse(localStorage.getItem('hq_tree') || '[]'));
const saveOpen = () => localStorage.setItem('hq_tree', JSON.stringify([...openSet]));

export function useLibrary() {
  const lib = useStore(s => s.library);
  const [error, setError] = useState(null);
  useEffect(() => { loadLibrary().catch(setError); }, []);
  return useMemo(() => {
    if (!lib) return { lib: null, error };
    const byParent = new Map(), byId = new Map(), docsIn = new Map();
    for (const f of lib.folders) { byId.set(f.id, f); if (!byParent.has(f.parent_id)) byParent.set(f.parent_id, []); byParent.get(f.parent_id).push(f); }
    for (const d of lib.docs) { if (!docsIn.has(d.folder_id)) docsIn.set(d.folder_id, []); docsIn.get(d.folder_id).push(d); }
    const count = new Map();
    const total = id => { if (count.has(id)) return count.get(id); let n = (docsIn.get(id) || []).filter(d => !/^(image|video)\//.test(d.mime || '')).length; for (const k of byParent.get(id) || []) n += total(k.id); count.set(id, n); return n; };
    const root = byId.get(lib.root) || lib.folders.find(f => f.depth === 0) || null;
    const chain = id => { const out = []; let f = byId.get(id); while (f && f.id !== root?.id) { out.unshift(f); f = byId.get(f.parent_id); } return out; };
    return { lib, root, byParent, byId, docsIn, total, chain, error };
  }, [lib, error]);
}

function TreeNode({ f, L, current }) {
  const kids = L.byParent.get(f.id) || [];
  const [open, setOpen] = useState(openSet.has(f.id) || L.chain(current).some(c => c.id === f.id));
  const toggle = e => { e.stopPropagation(); const v = !open; setOpen(v); v ? openSet.add(f.id) : openSet.delete(f.id); saveOpen(); };
  return (
    <div class={'tnode' + (open ? ' open' : '')}>
      <button class={current === f.id ? 'on' : ''} onClick={() => navigate('/sops/f/' + f.id)}>
        {kids.length ? <span class="tg" onClick={toggle} role="button" aria-label={open ? 'Collapse' : 'Expand'}><Icon name="chevR" class="tw" /></span> : <span class="tg" />}
        <Icon name="folder" class="fic" /><span class="nm">{f.name}</span><em>{L.total(f.id) || ''}</em>
      </button>
      {kids.length > 0 && <div class="tkids"><div>{open && kids.map(k => <TreeNode key={k.id} f={k} L={L} current={current} />)}</div></div>}
    </div>
  );
}

export function Tree({ L, current }) {
  if (!L.root) return null;
  return <nav class="tree" aria-label="Folders">{(L.byParent.get(L.root.id) || []).map(f => <TreeNode key={f.id} f={f} L={L} current={current} />)}</nav>;
}

export function Crumbs({ L, id, docTitle }) {
  const chain = L.chain(id);
  return (
    <div class="crumbs">
      <Link href="/sops">Library</Link>
      {chain.map(f => <Fragment key={f.id}><Icon name="chevR" /><Link href={'/sops/f/' + f.id}>{f.name}</Link></Fragment>)}
      {docTitle && <><Icon name="chevR" /><span>{docTitle}</span></>}
    </div>
  );
}

const SORTS = { name: (a, b) => a.title.localeCompare(b.title, 'en', { numeric: true }), updated: (a, b) => String(b.drive_modified || '').localeCompare(String(a.drive_modified || '')), code: (a, b) => String(a.code || 'z').localeCompare(String(b.code || 'z'), 'en', { numeric: true }) };

export function Library({ folderId }) {
  const L = useLibrary();
  const r = useRoute();
  const user = useStore(s => s.user);
  const [sort, setSort] = useState(localStorage.getItem('hq_sort') || 'name');
  const [filter, setFilter] = useState('');
  const [sheet, setSheet] = useState(r.query.get('new') ? 'doc' : null);
  useEffect(() => { if (r.query.get('new')) setSheet('doc'); }, [r.query.get('new')]);
  if (L.error) return <ErrorBox error={L.error} />;
  if (!L.lib) return <div class="page-enter"><div class="skeleton" style="height:40px;width:260px;margin-bottom:24px" />{[0, 1, 2, 3, 4, 5].map(i => <div key={i} class="skeleton" style="height:54px;margin-bottom:6px" />)}</div>;
  if (!L.root) return <EmptyLibrary user={user} />;
  const id = folderId || L.root.id;
  const folder = L.byId.get(id);
  if (!folder) return <ErrorBox error={{ message: 'That folder is not in the library any more.' }} />;
  const sub = (L.byParent.get(id) || []).slice().sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  const fl = filter.trim().toLowerCase();
  const all = (L.docsIn.get(id) || []).filter(d => !fl || d.title.toLowerCase().includes(fl) || (d.code || '').toLowerCase().includes(fl)).sort(SORTS[sort]);
  // Images and videos sit in their own collapsible group so the SOPs come first.
  const isMedia = d => /^(image|video)\//.test(d.mime || '');
  const docs = all.filter(d => !isMedia(d)), media = all.filter(isMedia);
  const editor = user.role !== 'viewer';
  const isRoot = id === L.root.id;
  let i = 0;
  return (
    <div class="lib page-enter">
      <Tree L={L} current={id} />
      <div>
        {!isRoot && <Crumbs L={L} id={folder.parent_id === L.root.id ? null : folder.parent_id} />}
        <div class="ph">
          <div><h1>{isRoot ? 'SOP Library' : folder.name}</h1><p>{L.total(id)} {L.total(id) === 1 ? 'document' : 'documents'}{isRoot ? ' across every part of the business' : ''}</p></div>
          <div class="actions">
            {editor && <button class="btn" onClick={() => setSheet('folder')}><Icon name="folder" />New folder</button>}
            {editor && <button class="btn primary" onClick={() => setSheet('doc')}><Icon name="plus" />New SOP</button>}
          </div>
        </div>
        <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap">
          <input class="input" style="height:40px;flex:1;min-width:180px" placeholder="Filter this folder" value={filter} onInput={e => setFilter(e.target.value)} />
          <div class="segmented" style="min-width:250px">{Object.keys(SORTS).map(s => <button key={s} class={sort === s ? 'on' : ''} onClick={() => { setSort(s); localStorage.setItem('hq_sort', s); }}>{s === 'updated' ? 'Recent' : s[0].toUpperCase() + s.slice(1)}</button>)}</div>
        </div>
        <div class="card"><div class="rows">
          {!fl && sub.map(f => (
            <Link key={f.id} href={'/sops/f/' + f.id} class="row rise" style={{ '--i': i++ }}>
              <span class="fi folder"><Icon name="folder" /></span>
              <span class="t"><b>{f.name}</b><small>{L.total(f.id)} documents{(L.byParent.get(f.id) || []).length ? ` · ${(L.byParent.get(f.id) || []).length} folders` : ''}</small></span>
              <Icon name="chevR" class="chev" />
            </Link>))}
          {docs.map(d => { const due = dueLabel(d.due); return (
            <Link key={d.id} href={'/sops/d/' + d.id} class="row rise" style={{ '--i': Math.min(i++, 20) }}>
              <span class={'fi ' + mimeClass(d.mime)}><Icon name={mimeIcon(d.mime)} /></span>
              <span class="t"><b>{d.title}</b><small>{d.drive_modified ? 'Updated ' + ago(d.drive_modified) : ''}{d.words ? ` · ${d.words.toLocaleString()} words` : ''}{!d.synced_at ? ' · importing…' : ''}</small></span>
              <span class="meta">{d.sync_error && <span class="chip bad">Sync issue</span>}{due && due.cls !== 'ok' && <span class={'chip ' + due.cls}>{due.text}</span>}{d.code && <span class="chip code">{d.code}</span>}</span>
            </Link>); })}
          {media.length > 0 && <details class="media-group" open={!docs.length && !sub.length}>
            <summary class="row"><span class="fi"><Icon name="eye" /></span><span class="t"><b>Images{media.some(d => d.mime.startsWith('video/')) ? ' & videos' : ''}</b><small>{media.length} files</small></span><Icon name="chevR" class="chev" /></summary>
            {media.map(d => <Link key={d.id} href={'/sops/d/' + d.id} class="row" style="padding-left:24px"><span class="fi"><Icon name="file" /></span><span class="t"><b>{d.title}</b><small>{d.drive_modified ? 'Updated ' + ago(d.drive_modified) : ''}</small></span></Link>)}
          </details>}
          {!sub.length && !all.length && <div class="empty">{fl ? 'Nothing here matches that filter.' : 'This folder is empty.'}</div>}
        </div></div>
      </div>
      <NewDocSheet open={sheet === 'doc'} onClose={() => { setSheet(null); if (r.query.get('new')) navigate(r.path, { replace: true, transition: false }); }} L={L} folderId={id} />
      <NewFolderSheet open={sheet === 'folder'} onClose={() => setSheet(null)} parentId={id} parentName={isRoot ? 'the library' : folder.name} />
    </div>
  );
}

function EmptyLibrary({ user }) {
  return (
    <div class="page-enter" style="max-width:620px;margin:8vh auto;text-align:center">
      <div style="display:grid;place-items:center;margin:0 auto 22px"><Logo size={84} /></div>
      <h1 style="font-size:30px;letter-spacing:-.04em;margin:0 0 10px">The library is empty</h1>
      <p class="muted" style="margin:0 0 24px">{user.role === 'admin' ? 'Connect Google Drive and HQ imports every SOP, keeps the folders, and syncs both ways from then on.' : 'Your admin has not connected Google Drive yet.'}</p>
      {user.role === 'admin' && <Link class="btn primary lg" href="/settings/drive"><Icon name="drive" />Connect Google Drive</Link>}
    </div>
  );
}

export function folderOptions(L, rootLabel = 'Library (top level)') {
  const out = [{ id: L.root.id, label: rootLabel }];
  const walk = (pid, depth) => (L.byParent.get(pid) || []).slice().sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
    .forEach(f => { out.push({ id: f.id, label: '  '.repeat(depth) + f.name }); walk(f.id, depth + 1); });
  walk(L.root.id, 0);
  return out;
}

function NewDocSheet({ open, onClose, L, folderId }) {
  const [title, setTitle] = useState(''), [folder, setFolder] = useState(folderId), [tpl, setTpl] = useState('standard');
  const [templates, setTemplates] = useState([]), [busy, setBusy] = useState(false), [error, setError] = useState(null);
  useEffect(() => { if (open) { setFolder(folderId); setError(null); api('/api/templates').then(d => setTemplates(d.templates)); } }, [open, folderId]);
  const create = async close => {
    setBusy(true); setError(null);
    try {
      const { id } = await api('/api/docs', { method: 'POST', body: { title, folderId: folder, template: tpl } });
      await loadLibrary(true); toast('SOP created in Google Drive'); close(); setTitle('');
      setTimeout(() => navigate(`/sops/d/${id}/edit`), 200);
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="New SOP" sub="Creates a Google Doc in the right folder and opens it in the editor."
      footer={close => <><button class="btn ghost" onClick={close}>Cancel</button><button class="btn primary" disabled={busy || !title.trim()} onClick={() => create(close)}>{busy ? <span class="spinner" /> : 'Create SOP'}</button></>}>
      <ErrorBox error={error} />
      <label class="field"><span>Name</span><input class="input" value={title} onInput={e => setTitle(e.target.value)} placeholder="e.g. Launching a new client's Meta campaign" autofocus /></label>
      <label class="field"><span>Folder</span><select class="input" value={folder} onChange={e => setFolder(e.target.value)}>{folderOptions(L).map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
      <div class="field"><span>Start from</span><div class="tpl">{templates.map(t => <button key={t.id} class={tpl === t.id ? 'on' : ''} onClick={() => setTpl(t.id)}><b>{t.name}</b><small>{t.blurb}</small></button>)}</div></div>
    </Sheet>
  );
}

function NewFolderSheet({ open, onClose, parentId, parentName }) {
  const [name, setName] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(null);
  const create = async close => {
    setBusy(true); setError(null);
    try { await api('/api/folders', { method: 'POST', body: { name, parentId } }); await loadLibrary(true); toast('Folder created in Drive'); setName(''); close(); }
    catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="New folder" sub={`Inside ${parentName}. Numbering it (e.g. "13 Client Hub") keeps the order tidy and sets its SOP codes.`}
      footer={close => <><button class="btn ghost" onClick={close}>Cancel</button><button class="btn primary" disabled={busy || !name.trim()} onClick={() => create(close)}>{busy ? <span class="spinner" /> : 'Create folder'}</button></>}>
      <ErrorBox error={error} />
      <label class="field"><span>Folder name</span><input class="input" value={name} onInput={e => setName(e.target.value)} autofocus /></label>
    </Sheet>
  );
}
