// ZIP Radius Finder: every US ZIP (ZCTA) with its centre point and Census numbers, searched by distance and ranked by a
// "deck buyer" score built from home value, household income and homeownership.
// Data: Census Gazetteer (ZIP centre points) + American Community Survey 5-year estimates (needs a free CENSUS_API_KEY).
import { unzipSync, strFromU8 } from 'fflate';
import { HttpError, json, readJson, getSetting, setSetting, delSetting, now } from './util.js';
import { writeBody, readBody } from './db.js';

const GAZ_YEARS = [2025, 2024, 2023, 2022];
const ACS_YEARS = [2024, 2023, 2022];
const ACS_VARS = 'B19013_001E,B25077_001E,B25003_001E,B25003_002E,B01003_001E';
const UA = { 'user-agent': 'BookedAndPaidHQ/1.0 (hq.bookednpaid.com)' };

async function fetchGazetteer() {
  for (const y of GAZ_YEARS) {
    const res = await fetch(`https://www2.census.gov/geo/docs/maps-data/data/gazetteer/${y}_Gazetteer/${y}_Gaz_zcta_national.zip`, { headers: UA });
    if (!res.ok) continue;
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const name = Object.keys(files).find(f => /\.txt$/i.test(f));
    if (!name) continue;
    const lines = strFromU8(files[name]).split(/\r?\n/);
    const head = lines[0].split(/[|\t]/).map(h => h.trim().toUpperCase());
    const iZ = head.indexOf('GEOID'), iLat = head.indexOf('INTPTLAT'), iLng = head.indexOf('INTPTLONG');
    const out = new Map();
    for (const line of lines.slice(1)) {
      const c = line.split(/[|\t]/);
      if (c.length < 3) continue;
      const zip = c[iZ]?.trim(), lat = parseFloat(c[iLat]), lng = parseFloat(c[iLng]);
      if (/^\d{5}$/.test(zip) && Number.isFinite(lat) && Number.isFinite(lng)) out.set(zip, [lat, lng]);
    }
    if (out.size > 10000) return { year: y, points: out };
  }
  throw new HttpError(502, 'Could not download the Census ZIP centre points. Try again in a few minutes.');
}

async function fetchAcs(env) {
  if (!env.CENSUS_API_KEY) throw new HttpError(409, 'Add a CENSUS_API_KEY secret in Cloudflare first (free from api.census.gov/data/key_signup.html).');
  let lastErr = '';
  for (const y of ACS_YEARS) {
    const url = `https://api.census.gov/data/${y}/acs/acs5?get=${ACS_VARS}&for=zip%20code%20tabulation%20area:*&key=${encodeURIComponent(env.CENSUS_API_KEY)}`;
    const res = await fetch(url, { headers: UA });
    const text = await res.text();
    if (!res.ok || !text.startsWith('[')) { lastErr = text.slice(0, 160); continue; }
    const rows = JSON.parse(text);
    const h = rows[0], ix = k => h.indexOf(k);
    const out = new Map();
    const num = v => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : null; }; // Census uses -666666666 for "no data"
    for (const r of rows.slice(1)) {
      const zip = r[ix('zip code tabulation area')];
      const occupied = num(r[ix('B25003_001E')]), owners = num(r[ix('B25003_002E')]);
      out.set(zip, { income: num(r[ix('B19013_001E')]), home: num(r[ix('B25077_001E')]), owner: occupied ? Math.round((owners / occupied) * 1000) / 10 : null, pop: num(r[ix('B01003_001E')]), hh: occupied });
    }
    if (out.size > 10000) return { year: y, data: out };
  }
  throw new HttpError(502, 'The Census API refused the request: ' + (lastErr || 'unknown error') + '. Check the CENSUS_API_KEY.');
}

// Load in steps: 1) download + join into a stored blob, 2+) insert 2,400 rows per call.
export async function loadStep(env) {
  let st = await getSetting(env, 'zips_load', null);
  if (!st || st.done) {
    const [gaz, acs] = await Promise.all([fetchGazetteer(), fetchAcs(env)]);
    const rows = [];
    for (const [zip, [lat, lng]] of gaz.points) {
      const a = acs.data.get(zip) || {};
      rows.push([zip, Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5, a.income ?? null, a.home ?? null, a.owner ?? null, a.pop ?? null, a.hh ?? null]);
    }
    await writeBody(env, 'blobs', 'key', 'zips', JSON.stringify(rows));
    await env.DB.prepare('DELETE FROM zips').run();
    st = { offset: 0, total: rows.length, gazYear: gaz.year, acsYear: acs.year, started: now() };
    await setSetting(env, 'zips_load', st);
    return st;
  }
  const rows = JSON.parse(await readBody(env, 'blobs', 'key', 'zips'));
  const slice = rows.slice(st.offset, st.offset + 2400);
  const stmts = [];
  for (let i = 0; i < slice.length; i += 12) { // D1 allows 100 bound values per statement: 12 rows x 8 columns
    const chunk = slice.slice(i, i + 12);
    stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO zips (zip, lat, lng, income, home_value, owner_pct, pop, households) VALUES ${chunk.map(() => '(?,?,?,?,?,?,?,?)').join(',')}`).bind(...chunk.flat()));
  }
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  st.offset += slice.length;
  if (st.offset >= st.total) {
    st.done = now();
    await env.DB.prepare("DELETE FROM blobs WHERE key = 'zips'").run();
  }
  await setSetting(env, 'zips_load', st);
  return st;
}

// ---------- Search ----------
const R = 3958.8; // miles
const rad = d => d * Math.PI / 180;
export function miles(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export async function geocode(env, query) {
  const q = String(query || '').trim();
  if (!q) throw new HttpError(400, 'Enter an address or ZIP code.');
  if (/^\d{5}$/.test(q)) {
    const z = await env.DB.prepare('SELECT lat, lng FROM zips WHERE zip = ?').bind(q).first();
    if (z) return { lat: z.lat, lng: z.lng, label: `ZIP ${q}` };
  }
  try {
    const res = await fetch('https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?' + new URLSearchParams({ address: q, benchmark: 'Public_AR_Current', format: 'json' }), { headers: UA });
    const m = (await res.json())?.result?.addressMatches?.[0];
    if (m) return { lat: m.coordinates.y, lng: m.coordinates.x, label: m.matchedAddress };
  } catch {}
  try { // Census only matches full street addresses; OpenStreetMap also understands "Charlotte, NC"
    const res = await fetch('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q, format: 'json', countrycodes: 'us', limit: '1' }), { headers: { ...UA, 'accept-language': 'en' } });
    const m = (await res.json())?.[0];
    if (m) return { lat: Number(m.lat), lng: Number(m.lon), label: m.display_name.split(',').slice(0, 3).join(',') };
  } catch {}
  throw new HttpError(404, `Could not find "${q}". Try a full street address, a city and state, or a 5-digit ZIP.`);
}

const pct = (values, v) => { if (v == null) return 0; let below = 0; for (const x of values) if (x < v) below++; return values.length > 1 ? below / (values.length - 1) : 1; };

export async function radius(env, center, mi) {
  mi = Math.max(1, Math.min(100, Number(mi) || 30));
  const dLat = mi / 69, dLng = mi / (69 * Math.cos(rad(center.lat)));
  const { results } = await env.DB.prepare('SELECT * FROM zips WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?')
    .bind(center.lat - dLat, center.lat + dLat, center.lng - dLng, center.lng + dLng).all();
  const inside = results.map(z => ({ ...z, dist: Math.round(miles(center, z) * 10) / 10 })).filter(z => z.dist <= mi);
  // Score against the other ZIPs in the same area, so the best local areas always rise to the top.
  const live = inside.filter(z => (z.pop || 0) >= 300 && z.income && z.home_value);
  const inc = live.map(z => z.income), home = live.map(z => z.home_value), own = live.map(z => z.owner_pct ?? 0);
  for (const z of inside) {
    z.score = live.includes(z) ? Math.round(100 * (0.4 * pct(home, z.home_value) + 0.35 * pct(inc, z.income) + 0.25 * pct(own, z.owner_pct ?? 0))) : null;
  }
  inside.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.dist - b.dist);
  return { center, miles: mi, zips: inside };
}

export async function handleZips(request, env, path, user) {
  if (!path.startsWith('/api/zips')) return null;
  if (user.role === 'viewer') throw new HttpError(403, 'The Client Hub is for admins and editors.');
  if (path === '/api/zips/status' && request.method === 'GET') {
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM zips').first();
    return json({ count: n, load: await getSetting(env, 'zips_load', null), keySet: !!env.CENSUS_API_KEY });
  }
  if (path === '/api/zips/load' && request.method === 'POST') {
    if (user.role !== 'admin') throw new HttpError(403, 'Admins only.');
    const body = await readJson(request);
    if (body.restart) await delSetting(env, 'zips_load');
    return json(await loadStep(env));
  }
  if (path === '/api/zips/search' && request.method === 'POST') {
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM zips').first();
    if (!n) throw new HttpError(409, 'Load the US ZIP data first (one-time, about a minute).');
    const body = await readJson(request);
    const center = body.lat != null && body.lng != null ? { lat: Number(body.lat), lng: Number(body.lng), label: body.label || 'Pinned point' } : await geocode(env, body.query);
    return json(await radius(env, center, body.miles));
  }
  return null;
}
