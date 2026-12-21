import { render } from 'preact';
import { useEffect } from 'preact/hooks';
import { useStore, useRoute, navigate, Toasts, loadDrive, loadAlerts, Logo } from './core.jsx';
import { boot, Login, Setup, Join, FaceIdOffer } from './screens/auth.jsx';
import { Shell } from './screens/shell.jsx';
import { Home } from './screens/home.jsx';
import { Library } from './screens/library.jsx';
import { Doc } from './screens/doc.jsx';
import { Editor, History } from './screens/editor.jsx';
import { Ask } from './screens/ask.jsx';
import { Settings, Activity } from './screens/settings.jsx';
import { Clients, ClientPage, ZipPage, Report } from './screens/clients.jsx';
import { Audit, PublicAudit, Pipeline } from './screens/growth.jsx';
import { Setter } from './screens/setter.jsx';
import './styles.css';

function Page({ path }) {
  let m;
  if (path === '/') return <Home />;
  if (path === '/sops') return <Library />;
  if ((m = path.match(/^\/sops\/f\/([\w-]+)$/))) return <Library key={m[1]} folderId={m[1]} />;
  if ((m = path.match(/^\/sops\/d\/([\w-]+)\/edit$/))) return <Editor key={m[1]} id={m[1]} />;
  if ((m = path.match(/^\/sops\/d\/([\w-]+)\/history$/))) return <History key={m[1]} id={m[1]} />;
  if ((m = path.match(/^\/sops\/d\/([\w-]+)$/))) return <Doc key={m[1]} id={m[1]} />;
  if (path.startsWith('/ask')) return <Ask />;
  if (path === '/clients') return <Clients />;
  if ((m = path.match(/^\/clients\/([\w-]+)(?:\/(\w+))?$/))) return <ClientPage key={m[1]} id={m[1]} tab={m[2]} />;
  if (path === '/zips') return <ZipPage />;
  if (path === '/audit') return <Audit />;
  if ((m = path.match(/^\/audit\/([\w-]+)$/))) return <Audit key={m[1]} id={m[1]} />;
  if (path === '/pipeline') return <Pipeline />;
  if ((m = path.match(/^\/setter(?:\/(\w+))?$/))) return <Setter tab={m[1]} />;
  if (path.startsWith('/activity')) return <Activity />;
  if ((m = path.match(/^\/settings(?:\/(\w+))?$/))) return <Settings tab={m[1]} />;
  return <div class="empty" style="padding:80px 0"><h2>Not found</h2><a class="btn" href="/">Go home</a></div>;
}

function App() {
  const { user, booted, setup } = useStore(s => ({ user: s.user, booted: s.booted, setup: s.setup }));
  const r = useRoute();
  useEffect(() => { boot().catch(() => setTimeout(() => location.reload(), 4000)); }, []);
  const isReport = r.path.startsWith('/r/') || r.path.startsWith('/a/');
  useEffect(() => {
    if (!booted || isReport) return;
    const open = ['/login', '/setup', '/join'];
    if (!user && setup && r.path !== '/setup') navigate('/setup', { replace: true, transition: false });
    else if (!user && !setup && !open.includes(r.path)) navigate('/login' + (r.path !== '/' ? '?next=' + encodeURIComponent(r.path + location.hash) : ''), { replace: true, transition: false });
    else if (user && open.includes(r.path) && r.path !== '/join') navigate('/', { replace: true, transition: false });
  }, [booted, user, setup, r.path]);
  useEffect(() => {
    if (!user) return;
    loadDrive(); loadAlerts();
    const t = setInterval(() => { if (!document.hidden) { loadDrive(); loadAlerts(); } }, 30000);
    return () => clearInterval(t);
  }, [user?.id]);

  if (isReport) return <>{r.path.startsWith('/a/') ? <PublicAudit token={r.path.slice(3)} /> : <Report token={r.path.slice(3)} />}<Toasts /></>;
  if (!booted) return <div style="min-height:100dvh;display:grid;place-items:center"><div class="fade"><Logo /></div></div>;
  if (r.path === '/join') return <><Join /><Toasts /></>;
  if (!user) return <>{setup ? <Setup /> : <Login />}<Toasts /></>;
  return <><Shell><Page key={r.path.startsWith('/settings') ? '/settings' : r.path.match(/^\/clients\/[\w-]+/)?.[0] || (r.path.startsWith('/audit') ? '/audit' : r.path.startsWith('/setter') ? '/setter' : r.path)} path={r.path} /></Shell><FaceIdOffer /><Toasts /></>;
}

render(<App />, document.getElementById('app'));

if ('serviceWorker' in navigator && location.protocol === 'https:') addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
