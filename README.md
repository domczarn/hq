# Booked & Paid HQ

Headquarters for Booked & Paid at **hq.bookednpaid.com**: the SOP library, Ask HQ (AI answers with the SOP they came from), and a launcher for every tool.

- **SOP Library**: numbered folders and subfolders mirrored from Google Drive, SOP codes (BNP-04-012), owners, review dates, version history with diffs and restore, pins, checklist run mode, new SOPs from templates.
- **Two-way Drive sync**: edits in HQ are written into the Google Doc; edits in Google Docs land in HQ within about a minute (Drive change feed, every-minute cron).
- **Ask HQ**: Claude answers only from the SOPs, cites each claim, and links to the exact section.
- **Sign-in**: email + password everywhere, Face ID / Touch ID / fingerprint (passkeys) on any device. Roles (admin, editor, viewer) and per-folder access.
- **Installable**: add to the iPhone home screen and it runs full-screen like an app.

## Stack
Cloudflare Workers + D1 (SQLite with full-text search) + static assets. Preact front end, no framework server. Schema is created automatically on first request.

| Path | What |
| --- | --- |
| `src/worker/index.js` | Router, security headers, cron |
| `src/worker/auth.js` | Passwords, passkeys, sessions, invites, team |
| `src/worker/google.js` | Google OAuth + Drive client |
| `src/worker/sync.js` | Folder scan, change feed, import, versions, indexing |
| `src/worker/html.js` | Cleans Google exports into safe HTML, splits into sections |
| `src/worker/search.js` | Search and Ask HQ |
| `src/worker/sops.js` | Library, docs, editing, versions, runs, home, tiles |
| `src/worker/organise.js` | One-time Drive reorganisation plan |
| `src/web/` | The app |

## Cloudflare settings
Build command `npm run build`, deploy command `npx wrangler deploy`.

Secrets (Workers → hq → Settings → Variables and Secrets):

| Name | What |
| --- | --- |
| `SETUP_KEY` | Any password you choose. Needed once to create the owner account. |
| `HQ_SECRET` | 40+ random characters. Encrypts the Google token and peppers passwords. Never change it after setup. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth client (web), redirect URI `https://hq.bookednpaid.com/api/google/callback`. |
| `ANTHROPIC_API_KEY` | For Ask HQ. |
