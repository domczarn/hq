// Setter module tables. Kept in their own file with no imports so db.js can load them without an import cycle.
export const SETTER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS setter_bookings (id TEXT PRIMARY KEY, contact_id TEXT, name TEXT, company TEXT, phone TEXT, area TEXT, tz TEXT,
     created_at INTEGER, due_at INTEGER, appt_at INTEGER, calendar_id TEXT, status TEXT, assigned_user TEXT, setter_id TEXT,
     first_call_at INTEGER, first_call_id TEXT, call1_secs INTEGER, connected INTEGER NOT NULL DEFAULT 0, saved INTEGER NOT NULL DEFAULT 0, saved_at INTEGER,
     recovered INTEGER NOT NULL DEFAULT 0, opp_status TEXT, won_at INTEGER, value INTEGER, alert_new INTEGER NOT NULL DEFAULT 0, alert_speed INTEGER NOT NULL DEFAULT 0,
     alert_status INTEGER NOT NULL DEFAULT 0, last_check INTEGER, checks INTEGER NOT NULL DEFAULT 0, objection TEXT, updated_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS setter_bookings_created ON setter_bookings(created_at)`,
  `CREATE INDEX IF NOT EXISTS setter_bookings_appt ON setter_bookings(appt_at)`,
  `CREATE INDEX IF NOT EXISTS setter_bookings_contact ON setter_bookings(contact_id)`,
  `CREATE TABLE IF NOT EXISTS setter_calls (id TEXT PRIMARY KEY, contact_id TEXT, booking_id TEXT, at INTEGER, direction TEXT, secs INTEGER, status TEXT,
     user_id TEXT, setter_id TEXT, kind TEXT, review_state TEXT NOT NULL DEFAULT 'todo', transcript TEXT, score INTEGER, review TEXT, reviewed_at INTEGER, error TEXT)`,
  `CREATE INDEX IF NOT EXISTS setter_calls_at ON setter_calls(at)`,
  `CREATE INDEX IF NOT EXISTS setter_calls_review ON setter_calls(review_state, at)`,
  `CREATE TABLE IF NOT EXISTS setter_eod (date TEXT NOT NULL, setter_id TEXT NOT NULL, data TEXT, created_at INTEGER, by TEXT, PRIMARY KEY (date, setter_id))`,
  `CREATE TABLE IF NOT EXISTS setter_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, person_id TEXT, text TEXT, created_at INTEGER, sent_at INTEGER, tries INTEGER NOT NULL DEFAULT 0, error TEXT)`,
];
