import { useEffect, useRef, useState } from 'preact/hooks';
import { useRoute, Link, navigate, Logo, toast } from '../core.jsx';
import { Icon } from '../icons.jsx';

const SUGGEST = [
  'Walk me through onboarding a new deck builder, step by step',
  'How do I register A2P 10DLC for a new client?',
  'What qualifies as a shown appointment?',
  'How should I handle the "pay on results" objection?',
];

// Small, safe markdown: paragraphs, lists, headings, bold, italics, code, and [S1] citations.
function renderAnswer(text, sources) {
  const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const inline = s => esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[S(\d+)\]/g, (m, n) => { const s = sources?.find(x => x.n === Number(n)); return s ? `<button class="cite" data-n="${n}" title="${esc(s.title)}">${s.code || 'S' + n}</button>` : ''; });
  const lines = text.split('\n'); let html = '', list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const line of lines) {
    let m;
    if (!line.trim()) { close(); continue; }
    if ((m = line.match(/^#{1,4}\s+(.*)/))) { close(); html += `<h4>${inline(m[1])}</h4>`; continue; }
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== 'ol') { close(); html += '<ol>'; list = 'ol'; } html += `<li>${inline(m[1])}</li>`; continue; }
    if ((m = line.match(/^\s*[-*•]\s+(.*)/))) { if (list !== 'ul') { close(); html += '<ul>'; list = 'ul'; } html += `<li>${inline(m[1])}</li>`; continue; }
    close(); html += `<p>${inline(line)}</p>`;
  }
  close();
  return html;
}

export function Ask() {
  const r = useRoute();
  const [msgs, setMsgs] = useState(() => { try { return JSON.parse(sessionStorage.getItem('hq_chat') || '[]'); } catch { return []; } });
  const [q, setQ] = useState(''), [busy, setBusy] = useState(false);
  const ta = useRef(), end = useRef(), ctl = useRef();
  useEffect(() => { sessionStorage.setItem('hq_chat', JSON.stringify(msgs.slice(-20))); }, [msgs]);
  useEffect(() => { const pre = r.query.get('q'); if (pre) { navigate('/ask', { replace: true, transition: false }); send(pre); } }, [r.query.get('q')]);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs.length, busy]);
  useEffect(() => () => ctl.current?.abort(), []);

  const send = async text => {
    text = (text ?? q).trim();
    if (!text || busy) return;
    setQ(''); if (ta.current) ta.current.style.height = '';
    const history = msgs.flatMap(m => m.role === 'user' ? [{ role: 'user', content: m.text }] : m.text ? [{ role: 'assistant', content: m.text }] : []);
    setMsgs(ms => [...ms, { role: 'user', text }, { role: 'ai', text: '', sources: null, streaming: true }]);
    setBusy(true);
    const patch = fn => setMsgs(ms => { const c = ms.slice(); c[c.length - 1] = fn(c[c.length - 1]); return c; });
    try {
      ctl.current = new AbortController();
      const res = await fetch('/api/ask', { method: 'POST', signal: ctl.current.signal, headers: { 'content-type': 'application/json', 'x-hq': '1' }, body: JSON.stringify({ q: text, history }) });
      if (!res.ok) { let e = 'HQ could not answer.'; try { e = (await res.json()).error || e; } catch {} throw new Error(e); }
      const reader = res.body.getReader(), td = new TextDecoder(); let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += td.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = block.match(/^event: (\w+)/m)?.[1], data = JSON.parse(block.match(/^data: (.*)$/m)?.[1] || '{}');
          if (ev === 'sources') patch(m => ({ ...m, sources: data }));
          else if (ev === 'delta') patch(m => ({ ...m, text: m.text + data.t }));
          else if (ev === 'error') patch(m => ({ ...m, error: data.message }));
        }
      }
    } catch (e) { if (e.name !== 'AbortError') patch(m => ({ ...m, error: e.message })); }
    patch(m => ({ ...m, streaming: false }));
    setBusy(false);
  };
  const onCite = (e, sources) => {
    const b = e.target.closest('.cite'); if (!b) return;
    const s = sources.find(x => x.n === Number(b.dataset.n)); if (!s) return;
    navigate(`/sops/d/${s.docId}${s.anchor ? '#' + s.anchor : ''}`);
  };
  const grow = e => { setQ(e.target.value); e.target.style.height = 'auto'; e.target.style.height = Math.min(180, e.target.scrollHeight) + 'px'; };

  return (
    <div class="ask page-enter">
      {!msgs.length ? (
        <div class="ask-empty">
          <div class="orb"><Icon name="spark" /></div>
          <h1>Ask HQ</h1>
          <p>Answers come straight from your SOPs, and every answer shows the SOP it came from.</p>
          <div class="suggest">{SUGGEST.map((s, i) => <button key={s} class="rise" style={{ '--i': i }} onClick={() => send(s)}>{s}</button>)}</div>
        </div>
      ) : (
        <div class="msgs">
          {msgs.map((m, i) => m.role === 'user' ? <div key={i} class="msg user">{m.text}</div> : (
            <div key={i} class="msg ai">
              <div class="who"><Logo sm />HQ{m.sources?.length ? <span class="dim">· read {m.sources.length} sections from {new Set(m.sources.map(s => s.docId)).size} SOPs</span> : null}</div>
              {m.error ? <div class="error-box" style="margin:0">{m.error}</div> :
                !m.text && m.streaming ? <div class="thinking"><i /><i /><i />{m.sources ? 'Writing the answer…' : 'Searching your SOPs…'}</div> :
                <div class="answer" onClick={e => onCite(e, m.sources || [])}>
                  <span dangerouslySetInnerHTML={{ __html: renderAnswer(m.text, m.sources) }} />
                  {m.streaming && <span class="caret" />}
                </div>}
              {!m.streaming && m.sources?.length > 0 && <div class="sources">{dedupe(m.sources, m.text).map((s, k) => (
                <Link key={s.n} href={`/sops/d/${s.docId}${s.anchor ? '#' + s.anchor : ''}`} class="source" style={{ '--i': k }}>
                  <span class="top"><span class="n">S{s.n}</span>{s.code && <span class="chip code" style="height:20px">{s.code}</span>}{s.course && <span class="chip" style="height:20px">Course</span>}</span>
                  <b>{s.title}</b><small>{s.heading || s.crumbs.join(' › ')}</small>
                </Link>))}</div>}
              {!m.streaming && m.text && <div style="display:flex;gap:6px"><button class="btn ghost sm" onClick={() => { navigator.clipboard.writeText(m.text.replace(/\[S\d+\]/g, '')); toast('Answer copied'); }}><Icon name="copy" />Copy</button></div>}
            </div>))}
          <div ref={end} />
        </div>
      )}
      <div class="composer">
        <form onSubmit={e => { e.preventDefault(); send(); }}>
          <textarea ref={ta} rows={1} value={q} onInput={grow} placeholder={msgs.length ? 'Ask a follow-up…' : 'How do we…?'} aria-label="Ask HQ"
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
          {msgs.length > 0 && !busy && <button type="button" class="btn ghost icon" title="New chat" aria-label="New chat" onClick={() => setMsgs([])}><Icon name="refresh" /></button>}
          {busy ? <button type="button" class="btn icon" aria-label="Stop" onClick={() => ctl.current?.abort()}><Icon name="x" /></button>
            : <button class="btn violet icon" aria-label="Send" disabled={!q.trim()}><Icon name="up" /></button>}
        </form>
      </div>
    </div>
  );
}

// One card per distinct section, keeping the first citation number.
function dedupe(all, text) {
  const cited = new Set([...String(text).matchAll(/\[S(\d+)\]/g)].map(m => Number(m[1])));
  const sources = cited.size ? all.filter(s => cited.has(s.n)) : all.slice(0, 4);
  const seen = new Set();
  return sources.filter(s => { const k = s.docId + '|' + (s.anchor || ''); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 8);
}
