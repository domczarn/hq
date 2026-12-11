import { api, store, useStore, useAsync, Link, Stars, glow, ago, navigate, dueLabel, isIOS, openApp } from '../core.jsx';
import { Icon, mimeIcon, mimeClass } from '../icons.jsx';
import { SyncPill } from './shell.jsx';
import { AlertList } from './clients.jsx';

const greet = () => { const h = new Date().getHours(); return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
const PROMPTS = ['How do I onboard a new deck builder?', 'A2P registration steps', 'What do we charge per shown appointment?', 'Discovery call script'];

export function DocRow({ d, i = 0, meta }) {
  return (
    <Link href={`/sops/d/${d.id}`} class="row rise" style={{ '--i': i }}>
      <span class={'fi ' + mimeClass(d.mime)}><Icon name={mimeIcon(d.mime)} /></span>
      <span class="t"><b>{d.title}</b><small>{(d.crumbs || []).join(' › ')}</small></span>
      <span class="meta">{meta}{d.code && <span class="chip code">{d.code}</span>}</span>
    </Link>
  );
}

export function verb(kind) {
  return ({ view: 'viewed', edit: 'edited', created: 'created', 'run-finished': 'completed a run of', 'run-started': 'started a run of', reviewed: 'marked as reviewed',
    renamed: 'renamed', moved: 'moved', ask: 'asked HQ', 'drive-connected': 'connected Google Drive', 'drive-organised': 'organised the Drive library', joined: 'joined HQ',
    invited: 'invited', 'folder-created': 'created folder', 'passkey-added': 'turned on Face ID / passkey', setup: 'set up HQ', 'user-updated': 'updated a team member',
    'password-changed': 'changed their password', 'password-reset': 'reset their password', 'drive-disconnected': 'disconnected Google Drive' })[kind] || kind;
}

export function FeedItem({ a, i }) {
  const d = a.detail;
  return (
    <div class="fe rise" style={{ '--i': i }}>
      <span class="avatar">{(a.user || '?').slice(0, 1).toUpperCase()}</span>
      <div class="t">
        <span><b style="font-weight:550">{a.user || 'Someone'}</b> {verb(a.kind)} {a.doc_id && a.title ? <Link href={`/sops/d/${a.doc_id}`}>{a.title}</Link> : null}
          {a.kind === 'ask' && d?.q ? <span class="muted"> "{d.q}"</span> : null}
          {a.kind === 'invited' && d?.email ? <span class="muted"> {d.email}</span> : null}
          {a.kind === 'folder-created' && d ? <span class="muted"> {String(d)}</span> : null}
          {a.kind === 'edit' && d ? <span class="muted"> · {String(d)}</span> : null}
        </span>
        <small>{ago(a.at)}</small>
      </div>
    </div>
  );
}

export function Home() {
  const user = useStore(s => s.user);
  const tiles = useAsync(() => api('/api/tiles'), []);
  const home = useAsync(() => api('/api/home'), []);
  const h = home.data;
  const first = (user?.name || '').split(' ')[0];
  const open = q => q ? navigate('/ask?q=' + encodeURIComponent(q)) : store.set({ palette: true });
  return (
    <div class="page-enter">
      <section class="hero">
        <Stars density={34} />
        <div class="hide-d" style="margin-bottom:14px"><SyncPill /></div>
        <h1 class="rise">{greet()}{first ? `, ${first}` : ''}</h1>
        <p class="date rise" style="--i:1">{new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}{h ? ` · ${h.counts.docs} SOPs in ${h.counts.folders} folders` : ''}</p>
        <button class="bigsearch rise" style="--i:2" onClick={() => open()}><span class="spark"><Icon name="spark" /></span><span class="txt">Search any SOP or ask how something is done…</span><span class="kbd hide-m">⌘K</span></button>
        <div class="prompts rise" style="--i:3">{PROMPTS.map(p => <button key={p} onClick={() => open(p)}>{p}</button>)}</div>
      </section>

      <AlertList compact />
      <div class="section-title"><h2><Icon name="grid" />Launch</h2>{user?.role === 'admin' && <Link href="/settings/launcher">Edit</Link>}</div>
      <div class="tiles">
        {tiles.loading && [0, 1, 2, 3].map(i => <div key={i} class="skeleton" style="height:148px;border-radius:20px" />)}
        {tiles.data?.tiles.map((t, i) => {
          const internal = t.url?.startsWith('/');
          const body = <>
            <span class="ic"><Icon name={t.icon} /></span>
            <div style="margin-top:auto"><b>{t.title}</b>{t.subtitle && <small>{t.subtitle}</small>}</div>
            {t.status === 'soon' ? <span class="chip">Coming soon</span> : !internal && <Icon name="ext" class="ext" />}
          </>;
          return t.status === 'soon' || !t.url
            ? <div key={t.id} class="tile soon rise" data-c={t.color} style={{ '--i': i }}>{body}</div>
            : <Link key={t.id} href={t.url} class="tile rise" data-c={t.color} style={{ '--i': i }} onPointerMove={glow}
                onClick={e => { if (t.app && isIOS()) { e.preventDefault(); e.stopPropagation(); openApp(t.app, internal ? null : t.url); } }}>{body}</Link>;
        })}
      </div>

      <div class="grid3" style="margin-top:34px">
        <div class="card rise" style="--i:2"><h3><Icon name="star" />Pinned</h3>
          {h?.pinned.length ? <div class="rows">{h.pinned.map((d, i) => <DocRow key={d.id} d={d} i={i} />)}</div> : <div class="empty">{home.loading ? '…' : 'Pin the SOPs you use most. They show up here.'}</div>}
        </div>
        <div class="card rise" style="--i:3"><h3><Icon name="clock" />Recently opened</h3>
          {h?.recent.length ? <div class="rows">{h.recent.map((d, i) => <DocRow key={d.id} d={d} i={i} meta={<span>{ago(d.at)}</span>} />)}</div> : <div class="empty">{home.loading ? '…' : 'Nothing opened yet.'}</div>}
        </div>
        <div class="card rise" style="--i:4"><h3><Icon name="alert" />Due for review</h3>
          {h?.due.length ? <div class="rows">{h.due.map((d, i) => { const l = dueLabel(d.due); return <DocRow key={d.id} d={d} i={i} meta={<span class={'chip ' + l.cls}>{l.text}</span>} />; })}</div> : <div class="empty">{home.loading ? '…' : 'Every SOP is up to date.'}</div>}
        </div>
      </div>

      {h?.feed?.length > 0 && <>
        <div class="section-title"><h2><Icon name="pulse" />Latest activity</h2><Link href="/activity">See all</Link></div>
        <div class="card"><div class="feed">{h.feed.map((a, i) => <FeedItem key={a.id} a={a} i={i} />)}</div></div>
      </>}
    </div>
  );
}
