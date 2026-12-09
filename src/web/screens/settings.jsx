import { useEffect, useRef, useState } from 'preact/hooks';
import { api, store, useStore, useAsync, Link, navigate, useRoute, ago, fmtDate, Sheet, ErrorBox, toast, loadDrive, loadLibrary, initials, deviceAuthLabel, platformAuthAvailable, openApp } from '../core.jsx';
import { Icon, ICON_NAMES } from '../icons.jsx';
import { addPasskey } from './auth.jsx';
import { FeedItem } from './home.jsx';
import { useLibrary } from './library.jsx';

export function Settings({ tab }) {
  const user = useStore(s => s.user);
  const tabs = [['profile', 'Profile & security'], ...(user.role === 'admin' ? [['team', 'Team'], ['drive', 'Google Drive'], ['launcher', 'Launcher']] : [['drive', 'Google Drive']])];
  const t = tabs.some(x => x[0] === tab) ? tab : 'profile';
  return (
    <div class="page-enter">
      <div class="ph"><div><h1>Settings</h1></div></div>
      <nav class="tabs">{tabs.map(([k, l]) => <Link key={k} href={'/settings/' + k} class={t === k ? 'on' : ''}>{t === k && <span class="pill" />}{l}</Link>)}</nav>
      {t === 'profile' && <Profile />}
      {t === 'team' && <Team />}
      {t === 'drive' && <Drive />}
      {t === 'launcher' && <Launcher />}
    </div>
  );
}

function Profile() {
  const user = useStore(s => s.user);
  const pk = useAsync(() => api('/api/passkeys'), []);
  const [name, setName] = useState(user.name || ''), [cur, setCur] = useState(''), [next, setNext] = useState(''), [err, setErr] = useState(null), [platform, setPlatform] = useState(false), [adding, setAdding] = useState(false);
  const dev = deviceAuthLabel();
  useEffect(() => { platformAuthAvailable().then(setPlatform); }, []);
  const saveName = async () => { await api('/api/me', { method: 'PATCH', body: { name } }); store.set({ user: { ...user, name } }); toast('Name saved'); };
  const savePw = async e => { e.preventDefault(); setErr(null); try { await api('/api/me', { method: 'PATCH', body: { currentPassword: cur, newPassword: next } }); setCur(''); setNext(''); toast('Password changed'); } catch (x) { setErr(x); } };
  const add = async () => { setAdding(true); try { await addPasskey(); toast(`${dev.name} is on for this device`); pk.reload(); } catch (e) { if (e.name !== 'NotAllowedError') toast(e.message, 'bad', 5000); } setAdding(false); };
  const remove = async id => { if (!confirm('Remove this sign-in method?')) return; await api('/api/passkeys/' + encodeURIComponent(id), { method: 'DELETE' }); pk.reload(); };
  const signOut = async all => { await api(all ? '/api/me/sessions' : '/api/auth/logout', { method: all ? 'DELETE' : 'POST', body: {} }); store.set({ user: null, library: null }); navigate('/login', { replace: true }); };
  return (
    <div class="setgrid">
      <section class="setcard rise">
        <div style="display:flex;gap:14px;align-items:center;margin-bottom:18px"><span class="avatar" style="width:48px;height:48px;font-size:17px;border-radius:15px">{initials(user.name || user.email)}</span><div><h2>{user.name || user.email}</h2><p class="muted" style="margin:0;font-size:14px">{user.email} · <span style="text-transform:capitalize">{user.role}</span></p></div></div>
        <div style="display:flex;gap:8px"><input class="input" value={name} onInput={e => setName(e.target.value)} aria-label="Your name" /><button class="btn" onClick={saveName} disabled={name === user.name}>Save</button></div>
      </section>
      <section class="setcard rise" style="--i:1">
        <h2>Face ID, Touch ID &amp; passkeys</h2><p>Sign in by looking at your phone. Turn it on separately on each device you use.</p>
        <div class="list">
          {pk.data?.passkeys.map(p => <div key={p.id} class="li"><Icon name="key" /><div class="t"><b>{p.name}</b><small>Added {fmtDate(p.created_at)}{p.last_used ? ` · last used ${ago(p.last_used)}` : ''}</small></div><button class="btn ghost sm" onClick={() => remove(p.id)}>Remove</button></div>)}
          {pk.data && !pk.data.passkeys.length && <div class="empty">None yet.</div>}
        </div>
        <button class="btn violet" style="margin-top:14px" onClick={add} disabled={adding}>{adding ? <span class="spinner" /> : <><Icon name={dev.icon} />{platform ? `Turn on ${dev.name} for this device` : 'Add a passkey'}</>}</button>
      </section>
      <form class="setcard rise" style="--i:2" onSubmit={savePw}>
        <h2>Password</h2><p>Used on the web and as a backup on your phone.</p>
        <ErrorBox error={err} />
        <label class="field"><span>Current password</span><input class="input" type="password" autocomplete="current-password" value={cur} onInput={e => setCur(e.target.value)} required /></label>
        <label class="field"><span>New password</span><input class="input" type="password" autocomplete="new-password" minLength={10} value={next} onInput={e => setNext(e.target.value)} required /><small>At least 10 characters.</small></label>
        <button class="btn">Change password</button>
      </form>
      <section class="setcard rise" style="--i:3">
        <h2>Sessions</h2><p>Signed-in devices stay signed in for 45 days.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" onClick={() => signOut(false)}><Icon name="logout" />Sign out</button><button class="btn danger" onClick={() => signOut(true)}>Sign out everywhere</button></div>
      </section>
    </div>
  );
}

function Team() {
  const me = useStore(s => s.user);
  const L = useLibrary();
  const t = useAsync(() => api('/api/users'), []);
  const [invite, setInvite] = useState(false), [link, setLink] = useState(null), [edit, setEdit] = useState(null);
  const tops = L.lib && L.root ? (L.byParent.get(L.root.id) || []).slice().sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })) : [];
  const folderName = id => L.byId?.get(id)?.name || 'Folder';
  const update = async (u, body) => { try { await api('/api/users/' + u.id, { method: 'PATCH', body }); toast('Updated'); t.reload(); } catch (e) { toast(e.message, 'bad'); } };
  const reset = async u => { const x = await api(`/api/users/${u.id}/reset`, { method: 'POST', body: {} }); setLink({ ...x, title: `Password reset link for ${u.name || u.email}` }); };
  return (
    <div class="setgrid">
      <section class="setcard rise">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px"><div><h2>Team</h2><p>Admins manage everything. Editors write SOPs. Viewers read, ask HQ and run checklists.</p></div><button class="btn primary" onClick={() => setInvite(true)}><Icon name="plus" />Invite</button></div>
        <div class="list">
          {t.data?.users.map(u => (
            <div key={u.id} class="li" style={u.disabled ? 'opacity:.5' : ''}>
              <span class="avatar">{initials(u.name || u.email)}</span>
              <div class="t"><b>{u.name || u.email}{u.id === me.id ? ' (you)' : ''}</b><small>{u.email} · {u.scope ? u.scope.map(folderName).join(', ') : 'All folders'}{u.passkeys ? ' · Face ID on' : ''}{u.last_seen ? ` · seen ${ago(u.last_seen)}` : ''}</small></div>
              <select class="input" style="width:auto;height:36px;font-size:13px" value={u.role} disabled={u.id === me.id} onChange={e => update(u, { role: e.target.value })}><option value="admin">Admin</option><option value="editor">Editor</option><option value="viewer">Viewer</option></select>
              {u.id !== me.id && <button class="btn icon sm" title="Folder access" onClick={() => setEdit(u)}><Icon name="folder" /></button>}
              {u.id !== me.id && <button class="btn icon sm" title="Reset password" onClick={() => reset(u)}><Icon name="key" /></button>}
              {u.id !== me.id && <button class="btn icon sm" title={u.disabled ? 'Re-enable' : 'Disable'} onClick={() => update(u, { disabled: !u.disabled })}><Icon name={u.disabled ? 'refresh' : 'lock'} /></button>}
            </div>))}
          {t.data?.pending.map(p => <div key={p.email} class="li"><span class="avatar">…</span><div class="t"><b>{p.email}</b><small>Invited as {p.role} · link expires {ago(p.expires_at)}</small></div></div>)}
        </div>
      </section>
      <InviteSheet open={invite} onClose={() => setInvite(false)} tops={tops} onDone={x => { setLink({ ...x, title: 'Invite link ready' }); t.reload(); }} />
      <Sheet open={!!link} onClose={() => setLink(null)} title={link?.title} sub={`Send this link to them (WhatsApp, Slack or email). It works once and expires in ${link?.expiresInDays} days.`}
        footer={close => <button class="btn primary" onClick={() => { navigator.clipboard.writeText(link.link); toast('Link copied'); close(); }}><Icon name="copy" />Copy link</button>}>
        <input class="input mono" readOnly value={link?.link || ''} onFocus={e => e.target.select()} style="font-size:13px" />
      </Sheet>
      {edit && <ScopeSheet u={edit} tops={tops} onClose={() => setEdit(null)} onSave={scope => update(edit, { scope })} />}
    </div>
  );
}

function ScopeChooser({ tops, value, onChange }) {
  const all = !value || !value.length;
  return (
    <div class="list">
      <label class="check"><input type="checkbox" checked={all} onChange={() => onChange(all ? [tops[0]?.id].filter(Boolean) : null)} />All folders</label>
      {!all && tops.map(f => <label key={f.id} class="check" style="padding-left:26px"><input type="checkbox" checked={value.includes(f.id)} onChange={e => onChange(e.target.checked ? [...value, f.id] : value.filter(x => x !== f.id))} />{f.name}</label>)}
    </div>
  );
}

function InviteSheet({ open, onClose, tops, onDone }) {
  const [email, setEmail] = useState(''), [role, setRole] = useState('viewer'), [scope, setScope] = useState(null), [busy, setBusy] = useState(false), [err, setErr] = useState(null);
  const go = async close => {
    setBusy(true); setErr(null);
    try { const x = await api('/api/users/invite', { method: 'POST', body: { email, role, scope } }); close(); setEmail(''); onDone(x); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Invite someone" sub="They get a one-time link to set their password. Face ID can be turned on after."
      footer={close => <><button class="btn ghost" onClick={close}>Cancel</button><button class="btn primary" disabled={busy || !email} onClick={() => go(close)}>{busy ? <span class="spinner" /> : 'Create invite link'}</button></>}>
      <ErrorBox error={err} />
      <label class="field"><span>Email</span><input class="input" type="email" value={email} onInput={e => setEmail(e.target.value)} placeholder="va@bookednpaid.com" /></label>
      <div class="field"><span>Role</span><div class="segmented">{['viewer', 'editor', 'admin'].map(r => <button key={r} class={role === r ? 'on' : ''} onClick={() => setRole(r)} style="text-transform:capitalize">{r}</button>)}</div></div>
      <div class="field"><span>Folder access</span><ScopeChooser tops={tops} value={scope} onChange={setScope} /></div>
    </Sheet>
  );
}
function ScopeSheet({ u, tops, onClose, onSave }) {
  const [scope, setScope] = useState(u.scope);
  return (
    <Sheet open onClose={onClose} title={`Folder access for ${u.name || u.email}`} sub="They only see SOPs, search results and AI answers from these folders."
      footer={close => <><button class="btn ghost" onClick={close}>Cancel</button><button class="btn primary" onClick={() => { onSave(scope); close(); }}>Save</button></>}>
      <ScopeChooser tops={tops} value={scope} onChange={setScope} />
    </Sheet>
  );
}

// ---------- Google Drive ----------
function Drive() {
  const user = useStore(s => s.user);
  const d = useStore(s => s.drive);
  const r = useRoute();
  const [running, setRunning] = useState(false);
  const errs = useAsync(() => d?.errors ? api('/api/drive/errors') : Promise.resolve({ errors: [] }), [d?.errors]);
  const stop = useRef(false);
  useEffect(() => { loadDrive(); if (r.query.get('connected')) toast('Google Drive connected'); if (r.query.get('error')) toast(r.query.get('error'), 'bad', 7000); }, []);
  useEffect(() => () => { stop.current = true; }, []);
  const runSync = async () => {
    setRunning(true); stop.current = false;
    try {
      for (let i = 0; i < 400 && !stop.current; i++) {
        const x = await api('/api/drive/sync', { method: 'POST', body: {} });
        store.set({ drive: x.status });
        if (!x.status.scanning && !x.status.pending) break;
      }
      await loadLibrary(true);
      toast('Library is up to date');
    } catch (e) { toast(e.message, 'bad', 6000); }
    setRunning(false);
  };
  if (!d) return <div class="skeleton" style="height:200px;max-width:820px" />;
  const admin = user.role === 'admin';
  const pct = d.total ? Math.round(((d.total - d.pending) / d.total) * 100) : 0;
  return (
    <div class="setgrid">
      {admin && (!d.clientIdSet || !d.aiSet) && <div class="banner warn rise"><Icon name="alert" /><div class="t">
        {!d.clientIdSet && <div>Add <b class="mono">GOOGLE_CLIENT_ID</b> and <b class="mono">GOOGLE_CLIENT_SECRET</b> in Cloudflare to connect Drive.</div>}
        {!d.aiSet && <div>Add <b class="mono">ANTHROPIC_API_KEY</b> in Cloudflare to switch on Ask HQ.</div>}
      </div></div>}
      <section class="setcard rise">
        <div style="display:flex;gap:14px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap">
          <div><h2>Google Drive</h2><p style="margin:4px 0 0" class="muted">{d.connected ? <>Connected as <b style="color:var(--text)">{d.email}</b>. Edits in HQ write to Google Docs, and changes in Drive land in HQ within about a minute.</> : 'Connect the Google account that owns the SOP folder.'}</p></div>
          {admin && (d.connected ? <div style="display:flex;gap:8px"><a class="btn" href="/api/google/connect">Reconnect</a><button class="btn ghost" onClick={async () => { if (confirm('Disconnect Drive? HQ keeps what it has but stops syncing.')) { await api('/api/google/disconnect', { method: 'POST', body: {} }); loadDrive(); } }}>Disconnect</button></div>
            : <a class="btn violet" href="/api/google/connect"><Icon name="drive" />Connect Google Drive</a>)}
        </div>
        {d.broken && <div class="error-box" style="margin:16px 0 0">{d.broken}</div>}
        {d.connected && <>
          <div class="stats">
            <div><b>{d.total}</b><small>documents</small></div><div><b>{d.folders}</b><small>folders</small></div>
            <div><b>{d.pending}</b><small>waiting to sync</small></div><div><b>{d.errors}</b><small>sync issues</small></div>
          </div>
          {(d.scanning || d.pending > 0) && <><div class="progress"><i style={{ width: (d.scanning ? 6 : Math.max(6, pct)) + '%' }} /></div>
            <p class="muted" style="font-size:13px;margin:0 0 12px">{d.scanning ? `Reading folders from Drive (${d.foldersScanned} done, ${d.scanQueue} to go)…` : `Importing documents: ${d.total - d.pending} of ${d.total}.`} {running ? 'Keep this page open to go faster.' : 'Runs in the background every minute, or speed it up now.'}</p></>}
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn primary" onClick={runSync} disabled={running}>{running ? <><span class="spinner" />Syncing…</> : <><Icon name="refresh" />{d.scanning || d.pending ? 'Import now' : 'Sync now'}</>}</button>
            {admin && <button class="btn ghost" onClick={async () => { await api('/api/drive/rescan', { method: 'POST', body: {} }); loadDrive(); runSync(); }}>Full rescan</button>}
            <span class="muted" style="font-size:13px;align-self:center">{d.lastSync ? 'Last synced ' + ago(d.lastSync) : ''}</span>
          </div>
        </>}
      </section>
      {d.connected && errs.data?.errors.length > 0 && <section class="setcard rise">
        <h2>Sync issues</h2><p>These could not be read from Drive. Usually a permissions issue or a file type HQ cannot show.</p>
        <div class="list">{errs.data.errors.map(e => <div key={e.id} class="li"><Icon name="alert" /><div class="t"><b>{e.title}</b><small>{e.sync_error}</small></div>{e.web_url && <a class="btn ghost sm" href={e.web_url} target="_blank" rel="noopener noreferrer">Open</a>}</div>)}</div>
        <button class="btn" style="margin-top:12px" onClick={async () => { await api('/api/drive/retry', { method: 'POST', body: {} }); runSync(); }}>Retry all</button>
      </section>}
      {admin && d.connected && <Organise onDone={runSync} />}
    </div>
  );
}

function Organise({ onDone }) {
  const o = useAsync(() => api('/api/organise'), []);
  const [running, setRunning] = useState(false), [state, setState] = useState(null), [confirmOpen, setConfirm] = useState(false);
  useEffect(() => { if (o.data?.state) setState(o.data.state); }, [o.data]);
  const run = async () => {
    setRunning(true);
    try {
      for (let i = 0; i < 60; i++) {
        const x = await api('/api/organise/step', { method: 'POST', body: {} });
        setState(x.state);
        if (x.state.finished) break;
      }
      toast('Drive organised. Re-importing the new structure…');
      onDone();
    } catch (e) { toast(e.message, 'bad', 6000); }
    setRunning(false);
  };
  if (!o.data) return null;
  const p = o.data.preview;
  const done = state?.finished;
  return (
    <section class="setcard rise">
      <h2>Organise my Drive</h2>
      <p>Moves your scattered SOPs into one numbered library inside "! SOPs" (renamed to "{p.root.name}"). {p.totals.folders} folders, {p.totals.files} documents moved, not copied, so existing links keep working. Course folders move in whole.</p>
      {state && <><div class="progress"><i style={{ width: Math.round((state.i / (state.total || 1)) * 100) + '%' }} /></div>
        <div class="log">{state.log.slice(-60).map((l, i) => <div key={i} class={l.ok ? '' : 'x'}>{l.ok ? '✓' : '✕'} {l.text}</div>)}</div>
        {done && <p class="muted" style="font-size:13px">Finished {ago(done)}{state.errors ? ` with ${state.errors} skipped (shown in red).` : '.'}</p>}</>}
      {!state && <div class="plan">{p.groups.map(g => <details key={g.path}><summary><span>{g.path}</span><small>{g.from ? `from "${g.from}"` : 'new'}{g.files.length ? ` · ${g.files.length} docs` : ''}</small></summary>{g.files.length > 0 && <ul>{g.files.map(f => <li key={f.id}>{f.rename ? `${f.title} → ${f.rename}` : f.title}</li>)}</ul>}</details>)}</div>}
      <div style="display:flex;gap:8px;margin-top:14px">
        <button class="btn violet" disabled={running} onClick={() => done ? run() : setConfirm(true)}>{running ? <><span class="spinner" />Organising…</> : done ? 'Run again (safe)' : state ? 'Continue' : 'Organise my Drive'}</button>
      </div>
      <Sheet open={confirmOpen} onClose={() => setConfirm(false)} title="Reorganise Google Drive?" sub={`This renames and moves ${p.totals.files} documents and ${p.totals.folders} folders in your Drive. Nothing is deleted. You can move anything back in Drive at any time.`}
        footer={close => <><button class="btn ghost" onClick={close}>Cancel</button><button class="btn violet" onClick={() => { close(); run(); }}>Organise now</button></>} />
    </section>
  );
}

// ---------- Launcher ----------
const COLORS = ['violet', 'mint', 'amber', 'blue', 'sky', 'indigo', 'green', 'rose', 'slate'];
function Launcher() {
  const t = useAsync(() => api('/api/tiles'), []);
  const [tiles, setTiles] = useState(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (t.data) setTiles(t.data.tiles.map(x => ({ ...x, url: x.id === 'drive' ? 'drive:' : x.url }))); }, [t.data]);
  if (!tiles) return <div class="skeleton" style="height:300px;max-width:820px" />;
  const set = (i, k, v) => setTiles(ts => ts.map((x, j) => j === i ? { ...x, [k]: v } : x));
  const move = (i, d) => setTiles(ts => { const c = ts.slice(); const [x] = c.splice(i, 1); c.splice(i + d, 0, x); return c; });
  const save = async () => { setBusy(true); try { await api('/api/tiles', { method: 'PUT', body: { tiles } }); toast('Launcher saved'); } catch (e) { toast(e.message, 'bad', 5000); } setBusy(false); };
  return (
    <div class="setgrid">
      <section class="setcard rise">
        <h2>Launcher</h2><p>The tiles on Home. Internal tiles open inside HQ; links open in a new tab. On iPhone, a tile with an app link opens that app instead, and falls back to the website if the app does not open.</p>
        <div class="list">{tiles.map((x, i) => (
          <div key={x.id} class="tileedit">
            <div style="display:grid;gap:4px"><button class="btn icon sm" disabled={!i} onClick={() => move(i, -1)} aria-label="Move up"><Icon name="up" /></button><button class="btn icon sm" disabled={i === tiles.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><Icon name="down" /></button></div>
            <div class="f">
              <input class="input" value={x.title} onInput={e => set(i, 'title', e.target.value)} placeholder="Title" />
              <input class="input" value={x.subtitle || ''} onInput={e => set(i, 'subtitle', e.target.value)} placeholder="Subtitle" />
              <input class="input" value={x.url || ''} onInput={e => set(i, 'url', e.target.value)} placeholder="https://… or /sops" />
              <div style="display:flex;gap:6px">
                <select class="input" value={x.icon} onChange={e => set(i, 'icon', e.target.value)} aria-label="Icon">{ICON_NAMES.map(n => <option key={n}>{n}</option>)}</select>
                <select class="input" value={x.color} onChange={e => set(i, 'color', e.target.value)} aria-label="Colour">{COLORS.map(n => <option key={n}>{n}</option>)}</select>
              </div>
              <div style="display:flex;gap:6px;grid-column:1/-1">
                <input class="input mono" style="font-size:12.5px" value={x.app || ''} onInput={e => set(i, 'app', e.target.value)} placeholder="iPhone app link (optional), e.g. shortcuts://run-shortcut?name=HQ%20Stripe" aria-label="iPhone app link" />
                {x.app && <button class="btn sm" style="--h:38px" onClick={() => openApp(x.app, null)}>Test</button>}
              </div>
              <div style="display:flex;gap:14px;flex-wrap:wrap;grid-column:1/-1">
                <label class="check"><input type="checkbox" checked={!!x.roles} onChange={e => set(i, 'roles', e.target.checked ? ['admin'] : null)} />Admins only</label>
                <label class="check"><input type="checkbox" checked={x.status === 'soon'} onChange={e => set(i, 'status', e.target.checked ? 'soon' : null)} />Coming soon</label>
              </div>
            </div>
            <button class="btn ghost icon sm" aria-label="Remove" onClick={() => setTiles(ts => ts.filter((_, j) => j !== i))}><Icon name="trash" /></button>
          </div>))}</div>
        <div style="display:flex;gap:8px;margin-top:14px">
          <button class="btn" onClick={() => setTiles([...tiles, { id: 't' + Date.now().toString(36), title: 'New tool', subtitle: '', url: 'https://', icon: 'link', color: 'violet', roles: null, status: null }])}><Icon name="plus" />Add tile</button>
          <button class="btn primary" onClick={save} disabled={busy}>{busy ? <span class="spinner" /> : 'Save launcher'}</button>
        </div>
      </section>
    </div>
  );
}

export function Activity() {
  const [items, setItems] = useState([]), [more, setMore] = useState(true), [loading, setLoading] = useState(false);
  const load = async () => {
    setLoading(true);
    const before = items.length ? items[items.length - 1].at : '';
    const x = await api('/api/activity' + (before ? '?before=' + before : ''));
    setItems(i => [...i, ...x.items]); setMore(x.items.length === 60); setLoading(false);
  };
  useEffect(() => { load(); }, []);
  return (
    <div class="page-enter" style="max-width:820px">
      <div class="ph"><div><h1>Activity</h1><p>Edits, runs, reviews and questions across HQ.</p></div></div>
      <div class="card"><div class="feed">{items.map((a, i) => <FeedItem key={a.id} a={a} i={Math.min(i, 20)} />)}{!items.length && !loading && <div class="empty">Nothing yet.</div>}</div></div>
      {more && items.length > 0 && <button class="btn" style="margin-top:12px" onClick={load} disabled={loading}>{loading ? <span class="spinner" /> : 'Load more'}</button>}
    </div>
  );
}
