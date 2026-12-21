import { SETTER_SCHEMA } from './setter_schema.js';

// Schema lives here and is applied on the first request of each Worker instance (idempotent),
// so deploying from GitHub never needs a separate migration step.

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT, role TEXT NOT NULL DEFAULT 'viewer',
     pw TEXT, folder_scope TEXT, created_at INTEGER, last_seen INTEGER, disabled INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER, expires_at INTEGER, device TEXT)`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, public_key TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0,
     transports TEXT, name TEXT, created_at INTEGER, last_used INTEGER)`,
  `CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, user_id TEXT, expires_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS invites (token_hash TEXT PRIMARY KEY, email TEXT, role TEXT, folder_scope TEXT, kind TEXT NOT NULL,
     user_id TEXT, created_by TEXT, expires_at INTEGER, used_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS rate (key TEXT PRIMARY KEY, win INTEGER, n INTEGER)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`,
  `CREATE TABLE IF NOT EXISTS folders (id TEXT PRIMARY KEY, parent_id TEXT, name TEXT, path TEXT, depth INTEGER, modified TEXT, scan INTEGER)`,
  `CREATE INDEX IF NOT EXISTS folders_parent ON folders(parent_id)`,
  `CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, folder_id TEXT, title TEXT, mime TEXT, code TEXT UNIQUE, owner_id TEXT,
     review_days INTEGER NOT NULL DEFAULT 90, reviewed_at INTEGER, drive_modified TEXT, drive_version TEXT, remote_version TEXT, content_hash TEXT,
     has_images INTEGER DEFAULT 0, words INTEGER DEFAULT 0, size INTEGER, web_url TEXT, synced_at INTEGER, needs_sync INTEGER NOT NULL DEFAULT 1,
     sync_error TEXT, created_at INTEGER, updated_at INTEGER, summary TEXT, scan INTEGER, editable INTEGER DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS docs_folder ON docs(folder_id)`,
  `CREATE INDEX IF NOT EXISTS docs_sync ON docs(needs_sync)`,
  `CREATE TABLE IF NOT EXISTS doc_body (doc_id TEXT NOT NULL, part INTEGER NOT NULL, html TEXT, PRIMARY KEY (doc_id, part))`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS chunks USING fts5(doc_id UNINDEXED, anchor UNINDEXED, title, heading, body, tokenize='porter unicode61')`,
  `CREATE TABLE IF NOT EXISTS versions (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT NOT NULL, n INTEGER NOT NULL, source TEXT,
     user_id TEXT, at INTEGER, hash TEXT, words INTEGER, note TEXT)`,
  `CREATE INDEX IF NOT EXISTS versions_doc ON versions(doc_id, n)`,
  `CREATE TABLE IF NOT EXISTS version_body (version_id INTEGER NOT NULL, part INTEGER NOT NULL, html TEXT, PRIMARY KEY (version_id, part))`,
  `CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, doc_id TEXT NOT NULL, user_id TEXT, steps TEXT, done TEXT, started_at INTEGER,
     finished_at INTEGER, note TEXT)`,
  `CREATE INDEX IF NOT EXISTS runs_doc ON runs(doc_id, started_at)`,
  `CREATE TABLE IF NOT EXISTS activity (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, user_id TEXT, kind TEXT, doc_id TEXT, detail TEXT)`,
  `CREATE INDEX IF NOT EXISTS activity_at ON activity(at)`,
  `CREATE INDEX IF NOT EXISTS activity_user ON activity(user_id, kind, at)`,
  `CREATE TABLE IF NOT EXISTS tiles (id TEXT PRIMARY KEY, title TEXT NOT NULL, subtitle TEXT, url TEXT, icon TEXT, color TEXT,
     sort INTEGER, roles TEXT, internal INTEGER NOT NULL DEFAULT 0, status TEXT)`,
  `CREATE TABLE IF NOT EXISTS pins (user_id TEXT NOT NULL, doc_id TEXT NOT NULL, at INTEGER, PRIMARY KEY (user_id, doc_id))`,
  // ---- Client Hub ----
  `CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT, email TEXT, phone TEXT, website TEXT,
     address TEXT, city TEXT, state TEXT, zip TEXT, lat REAL, lng REAL, status TEXT NOT NULL DEFAULT 'onboarding', plan TEXT NOT NULL DEFAULT 'standard',
     start_date TEXT, float_monthly INTEGER, radius_miles INTEGER DEFAULT 30, zips TEXT, area_center TEXT,
     ghl_location_id TEXT, ghl_calendar_id TEXT, ghl_token TEXT, ghl_autobill INTEGER NOT NULL DEFAULT 1, ghl_synced_at INTEGER, ghl_error TEXT,
     notes TEXT, created_at INTEGER, updated_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS client_tasks (client_id TEXT NOT NULL, key TEXT NOT NULL, done_at INTEGER, done_by TEXT, PRIMARY KEY (client_id, key))`,
  `CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL,
     amount INTEGER NOT NULL, note TEXT, ref TEXT, source TEXT, by TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ledger_ref ON ledger(client_id, ref)`,
  `CREATE INDEX IF NOT EXISTS ledger_client ON ledger(client_id, at)`,
  `CREATE TABLE IF NOT EXISTS metrics (client_id TEXT NOT NULL, week TEXT NOT NULL, leads INTEGER, booked INTEGER, shown INTEGER, no_shows INTEGER,
     cancelled INTEGER, ad_spend INTEGER, jobs_won INTEGER, revenue INTEGER, updated_at INTEGER, PRIMARY KEY (client_id, week))`,
  `CREATE TABLE IF NOT EXISTS appts (client_id TEXT NOT NULL, id TEXT NOT NULL, start_at INTEGER, status TEXT, contact TEXT, updated_at INTEGER,
     PRIMARY KEY (client_id, id))`,
  `CREATE TABLE IF NOT EXISTS zips (zip TEXT PRIMARY KEY, lat REAL, lng REAL, income INTEGER, home_value INTEGER, owner_pct REAL, pop INTEGER, households INTEGER)`,
  `CREATE INDEX IF NOT EXISTS zips_lat ON zips(lat)`,
  `CREATE TABLE IF NOT EXISTS leads (client_id TEXT NOT NULL, contact_id TEXT NOT NULL, name TEXT, source TEXT, ad TEXT, created_at INTEGER,
     touched_at INTEGER, touch_type TEXT, touch_auto INTEGER, call_at INTEGER, replied INTEGER, checks INTEGER NOT NULL DEFAULT 0,
     booked_at INTEGER, appt_at INTEGER, appt_status TEXT, opp_status TEXT, value INTEGER, won_at INTEGER, updated_at INTEGER, PRIMARY KEY (client_id, contact_id))`,
  `CREATE INDEX IF NOT EXISTS leads_created ON leads(client_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS ads (client_id TEXT NOT NULL, ad_id TEXT NOT NULL, name TEXT, campaign_id TEXT, spend INTEGER, impressions INTEGER, clicks INTEGER,
     leads INTEGER, frequency REAL, ctr REAL, ctr_prev REAL, impressions_prev INTEGER, updated_at INTEGER, PRIMARY KEY (client_id, ad_id))`,
  `CREATE TABLE IF NOT EXISTS client_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT, mood TEXT, text TEXT, by TEXT)`,
  `CREATE INDEX IF NOT EXISTS client_notes_c ON client_notes(client_id, at)`,
  `CREATE TABLE IF NOT EXISTS briefs (client_id TEXT NOT NULL, week TEXT NOT NULL, client_text TEXT, internal TEXT, created_at INTEGER, by TEXT, PRIMARY KEY (client_id, week))`,
  `CREATE TABLE IF NOT EXISTS audits (id TEXT PRIMARY KEY, token TEXT UNIQUE, client_id TEXT, name TEXT, inputs TEXT, result TEXT, zips TEXT, created_at INTEGER, by TEXT)`,
  `CREATE TABLE IF NOT EXISTS deals (id TEXT PRIMARY KEY, name TEXT NOT NULL, company TEXT, phone TEXT, email TEXT, source TEXT, stage TEXT NOT NULL DEFAULT 'lead',
     value INTEGER, stage_at TEXT, lost_reason TEXT, notes TEXT, client_id TEXT, next_at INTEGER, created_at INTEGER, updated_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS blobs (key TEXT NOT NULL, part INTEGER NOT NULL, html TEXT, PRIMARY KEY (key, part))`,
  ...SETTER_SCHEMA,
];

const DEFAULT_TILES = [
  ['sops', 'SOP Library', 'Every process, searchable', '/sops', 'book', 'violet', 1, null, 1, null],
  ['ask', 'Ask HQ', 'AI that answers from your SOPs', '/ask', 'spark', 'mint', 2, null, 1, null],
  ['boots', 'Boots on Drive System', 'The full lead-gen system walkthrough', 'https://system.bookednpaid.com', 'route', 'amber', 3, null, 0, null],
  ['ghl', 'GoHighLevel', 'CRM, funnels, calendars, automations', 'https://get.bookednpaid.com', 'grid', 'blue', 4, null, 0, null],
  ['meta', 'Meta Ads Manager', 'Campaigns and creatives', 'https://adsmanager.facebook.com', 'target', 'sky', 5, null, 0, null],
  ['stripe', 'Stripe', 'Billing and payouts', 'https://dashboard.stripe.com', 'card', 'indigo', 6, '["admin"]', 0, null],
  ['drive', 'SOP Drive Folder', 'The Google Drive behind the library', 'drive:', 'folder', 'green', 7, null, 0, null],
  ['fathom', 'Fathom', 'Call recordings and summaries', 'https://fathom.video/home', 'mic', 'rose', 8, null, 0, null],
  ['clients', 'Client Hub', 'Clients, billing, performance and ZIP areas', '/clients', 'users', 'mint', 9, '["admin","editor"]', 1, null],
  ['setter', 'Setter', 'Bookings, speed to lead, show rate, call reviews', '/setter', 'mic', 'amber', 10, '["admin","editor"]', 1, null],
];

// iPhone: Drive opens its app directly. The others open through a one-step Shortcut (Shortcuts app → Open App),
// because Stripe, Meta and GoHighLevel publish no link that opens their app from a home-screen web app.
const DEFAULT_APPS = {
  drive: 'googledrive://',
  stripe: 'shortcuts://run-shortcut?name=Stripe',
  meta: 'shortcuts://run-shortcut?name=Ads%20Manager',
  ghl: 'shortcuts://run-shortcut?name=GHL',
};

let ready = null;
export function ensureSchema(env) {
  if (!ready) ready = (async () => {
    await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s)));
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM tiles').first();
    if (!n) await env.DB.batch(DEFAULT_TILES.map(t => env.DB.prepare(
      'INSERT OR IGNORE INTO tiles (id, title, subtitle, url, icon, color, sort, roles, internal, status) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(...t)));
    // v2: tiles can open a phone app instead of the website.
    const cols = (await env.DB.prepare('PRAGMA table_info(tiles)').all()).results.map(c => c.name);
    if (!cols.includes('app')) {
      await env.DB.prepare('ALTER TABLE tiles ADD COLUMN app TEXT').run();
      await env.DB.batch(Object.entries(DEFAULT_APPS).map(([id, app]) => env.DB.prepare('UPDATE tiles SET app = ? WHERE id = ? AND app IS NULL').bind(app, id)));
    }
    // v4: Client Hub extras (Meta spend, report links).
    const ccols = (await env.DB.prepare('PRAGMA table_info(clients)').all()).results.map(c => c.name);
    for (const [col, type] of [['meta_campaigns', 'TEXT'], ['meta_synced_at', 'INTEGER'], ['meta_error', 'TEXT'], ['report_token', 'TEXT'], ['report_billing', 'INTEGER NOT NULL DEFAULT 0'],
      ['ghl_warn', 'TEXT'], ['avg_job_value', 'INTEGER'], ['booked_out_weeks', 'INTEGER'], ['targets', 'TEXT'], ['report_brief', 'INTEGER NOT NULL DEFAULT 0']])
      if (!ccols.includes(col)) await env.DB.prepare(`ALTER TABLE clients ADD COLUMN ${col} ${type}`).run();
    // v5: funnel data (Phase 1 constraint engine).
    const acols = (await env.DB.prepare('PRAGMA table_info(appts)').all()).results.map(c => c.name);
    for (const [col, type] of [['contact_id', 'TEXT'], ['created_at', 'INTEGER']]) if (!acols.includes(col)) await env.DB.prepare(`ALTER TABLE appts ADD COLUMN ${col} ${type}`).run();
    const mcols = (await env.DB.prepare('PRAGMA table_info(metrics)').all()).results.map(c => c.name);
    for (const col of ['impressions', 'clicks', 'meta_leads']) if (!mcols.includes(col)) await env.DB.prepare(`ALTER TABLE metrics ADD COLUMN ${col} INTEGER`).run();
    await env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS clients_report ON clients(report_token)').run();
    // v6: Setter module. Deals can be linked to a GHL contact so the Pipeline moves itself.
    const dcols = (await env.DB.prepare('PRAGMA table_info(deals)').all()).results.map(c => c.name);
    if (!dcols.includes('ghl_contact_id')) await env.DB.prepare('ALTER TABLE deals ADD COLUMN ghl_contact_id TEXT').run();
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS deals_ghl ON deals(ghl_contact_id)').run();
    await env.DB.prepare(`INSERT OR IGNORE INTO tiles (id, title, subtitle, url, icon, color, sort, roles, internal, status) VALUES ('setter', 'Setter', 'Bookings, speed to lead, show rate, call reviews', '/setter', 'mic', 'amber', 10, '["admin","editor"]', 1, NULL)`).run();
    // v3: Client Hub is live.
    await env.DB.prepare("UPDATE tiles SET url = '/clients', status = NULL, icon = 'users', color = 'mint', subtitle = 'Clients, billing, performance and ZIP areas', roles = '[\"admin\",\"editor\"]' WHERE id = 'clients' AND status = 'soon'").run();
  })().catch(err => { ready = null; throw err; });
  return ready;
}

// Bodies are split into parts so one huge SOP never hits D1's row size limit.
const PART = 400_000;
export async function writeBody(env, table, keyCol, key, html) {
  const parts = [];
  for (let i = 0; i < Math.max(1, html.length); i += PART) parts.push(html.slice(i, i + PART));
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM ${table} WHERE ${keyCol} = ?`).bind(key),
    ...parts.map((p, i) => env.DB.prepare(`INSERT INTO ${table} (${keyCol}, part, html) VALUES (?, ?, ?)`).bind(key, i, p)),
  ]);
}
export async function readBody(env, table, keyCol, key) {
  const { results } = await env.DB.prepare(`SELECT html FROM ${table} WHERE ${keyCol} = ? ORDER BY part`).bind(key).all();
  return results.map(r => r.html).join('');
}
