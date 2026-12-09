// One-time Drive reorganisation into a numbered SOP library. Built from a scan of Dom's Drive on 9 Dec 2026.
// Nothing is copied: originals are renamed and moved, so links people already have keep working.
// Runs in small steps from Settings → Google Drive → Organise, and can be re-run safely (finished moves are skipped).
import { HttpError, json, getSetting, setSetting, logActivity, now } from './util.js';
import { gjson, DRIVE, q } from './google.js';
import { requireConnected } from './sync.js';

export const PLAN = {
  root: { id: '13GpVJSoFjGPP25IrI8K3mxbxmZeRaTBH', name: 'B&P HQ · SOP Library' },
  folders: [
    { path: '00 Start Here' },
    { path: '01 Foundations & Strategy', id: '19cnr3P11Vjn21KCQc11M-jMdNCtRy_DC', was: '1. Foundations.' },
    { path: '02 Offers & Pricing', id: '1Y2WoRYRvuC6IXTvAMA5fD3nuuZh0WvNy', was: '2. Offers & Pricing.' },
    { path: '03 Acquisition', id: '1lIlGWzInJkBdB13fyh5LIyV93RjmnhNg', was: '3. Acquisition' },
    { path: '03 Acquisition/B2B Ads', id: '1kGvYnGN0UPGbUiLLWAuHRLjnKGGkmMNB', was: 'Acquisition / ADS' },
    { path: '03 Acquisition/Outbound', id: '1jTq0e-r_he5Zc7xvki198TCaoy25Y5aw', was: 'Acquisition (SMS, Email, Cold Calls)' },
    { path: '03 Acquisition/Research & Competition', id: '1NsC10OPNRHYZb3mcMg5Npdmq2v-Q_dGn', was: 'Competition!' },
    { path: '04 Sales' },
    { path: '04 Sales/Call Notes & Recordings', id: '1_KXEJxRcsZz4WL_0Fi96Af6lcrZkykcl', was: 'Resources - CALLS' },
    { path: '05 Onboarding' },
    { path: '06 Fulfilment & Delivery', id: '101mOGfa53luQj8uT5OJbfJGYz_r_S_j1', was: '6. Fullfillment' },
    { path: '06 Fulfilment & Delivery/Client Ads' },
    { path: '06 Fulfilment & Delivery/Deck Offers', id: '1i-93mWo8qxuem6JtMpbH2VHkOYz-UdkP', was: 'DECKING OFFERS' },
    { path: '06 Fulfilment & Delivery/GHL & Automation' },
    { path: '06 Fulfilment & Delivery/GHL & Automation/AI Calling', id: '1Yc9yirrMg9zgmpS-dFjCzgywB7Djau4D', was: 'AI' },
    { path: '06 Fulfilment & Delivery/A2P & SMS Compliance' },
    { path: '06 Fulfilment & Delivery/A2P & SMS Compliance/A2P Files', id: '1YFG_AR-K2gA2i-HdGRIP6bjafwu3u9WT', was: 'A2P' },
    { path: '06 Fulfilment & Delivery/Client Management' },
    { path: '07 Operations & Finance' },
    { path: '07 Operations & Finance/Trackers', id: '1KDGHKh-oT9oz1YxL3jZWPBfCmZm7_Z2T', was: 'Trackers' },
    { path: '08 Team & Hiring' },
    { path: '09 Legal' },
    { path: '09 Legal/Contracts & Policies', id: '1S2C5sz37ZruqHq8wTpEHFXJyzaTUI82U', was: 'Legal' },
    { path: '09 Legal/Chargebacks & Collections', id: '1ZYDH7ZzMowdiHtElhe9N7SuahKBK9NMa', was: 'JACK SMMA COURSE / Legal' },
    { path: '10 Founder Playbook' },
    { path: '11 Course Library' },
    { path: '11 Course Library/Agency Course Library', id: '1eQnfgbEJsMKfcddBIzIqmW4tJHgmhakM', was: 'Course Library' },
    { path: '11 Course Library/Jack SMMA Course', id: '1n-u_F4mBsBg4OHuCmN3EKqPjor1LGdUd', was: 'JACK SMMA COURSE' },
    { path: '12 Brand & Assets' },
    { path: '12 Brand & Assets/Logo', id: '1i9GiZ53GO8prnpH0vbFaXrGJccH1kc_3', was: 'LOGO' },
    { path: '12 Brand & Assets/Proof', id: '16sWAlWmKqjOJZfuLrCSUHUIYaOdhaufx', was: 'Proof' },
    { path: '12 Brand & Assets/Social Media & Content', id: '1jFFq034POsVLSEu7JfRiPVJ-jLUn1I9b', was: 'Social Media & Content' },
    { path: '12 Brand & Assets/Client Ad Creatives', id: '1Z5lGfHCdexpaHmQRDyAh0bZQsa7eZimH', was: 'Clients - Ad Creatives' },
    { path: '99 Archive' },
    { path: '99 Archive/Old ! BOOKED & PAID folder', id: '1SvJLWlARtvbFjtB9avAj93XrUs2AzOUz', was: '! BOOKED & PAID' },
    { path: '99 Archive/Old CLIENT Resources folder', id: '1PuinQfvt_uS1xNMtsH7b5RlZdFM-evl4', was: 'CLIENT Resources' },
    // Dom's original numbered skeleton inside "! SOPs": empty categories become subfolders in the new structure.
    { path: '06 Fulfilment & Delivery/AI Follow-Up', id: '1CiVlo_liyScdY518LnyMFeWMyrOCL7b5', was: '7. AI Follow-Up' },
    { path: '06 Fulfilment & Delivery/Database Reactivation', id: '1PXRCYaVaSyOQs9dwElPpPJFYsoopx-s1', was: '8. Database Reactivation.' },
    { path: '06 Fulfilment & Delivery/Reporting', id: '1f54--TvJZKSnTGnmpXBX4NX3ZmGI4nxL', was: '9. Reporting' },
    { path: '07 Operations & Finance/KPIs & Dashboards', id: '1kavfA-G9Cp_Q8tKUXEyB-2NC1Qw2i5MV', was: '14. KPIs & Dashboards.' },
    { path: '12 Brand & Assets/Templates', id: '1iXXLGMNxj6CPIwZobyQioJV-t5I8s0lF', was: '10. Templates & Assets.' },
    { path: '99 Archive/Old folders' },
  ],
  // Old skeleton folders that hold files: their contents move into the matching new folder, then the empty shell is archived.
  merges: [
    { id: '129STuP2oXvAEKw-RpXnmLbNa7M6lV7X_', was: '4. Sales', to: '04 Sales' },
    { id: '1EzxrSttd8RwYU9xHJm5VNJ3a-gJ7E0Ra', was: '5. Client Onboarding.', to: '05 Onboarding' },
    { id: '10X7zo8XqsZxhhGy_6dOaJbN04XavAwct', was: '11. Contracts & Legal.', to: '09 Legal/Contracts & Policies' },
    { id: '13WIuZuWi9JbGRyQROR1b3p-LlBxBpkzG', was: '12. Finance & Admin.', to: '07 Operations & Finance' },
    { id: '1OinRwufKMrywj264qWvbZjnwJLuMtZ4t', was: '13. Hiring & Team Training.', to: '08 Team & Hiring' },
    { id: '1Qe2puUqJwycj0wTr_yvhAEplRTbcmrv8', was: '99. Archive.', to: '99 Archive' },
  ],
  files: [
    ['00 Start Here', '1I53_QLUfgMLmM-Q9pfl5GN4lLsIEopb0ei9eHilg3q8', 'Booked & Paid - Foundations SOP'],
    ['00 Start Here', '19McHZoUq_MxPuY7f_fEAnvHXZCjiWNa6fsdJEUM6Ku8', 'SOP Structure', 'SOP Template (Structure)'],
    ['00 Start Here', '1uXzCbqhWNxezFqP-f2GKNhiG0f1c31hFixjyPBKaJU0', 'Booked_and_Paid_Full_Process_Checklist.md', 'Booked & Paid Full Process Checklist'],
    ['00 Start Here', '1_z740KB5uvWYOgyUsxsOcLMqdrBlYqwlU1vZRTJo_hM', 'Booked & Paid | The Decking Agency Playbook (2026)'],
    ['00 Start Here', '16I2VpbICQLZNZKjuWyizlRA1k-eu7MzxDthnnyxwk8w', 'AI - BOOKED & PAID CONTEXT'],
    ['00 Start Here', '1-eIOXzfP59w7jWVlblQDgrazUFnbmtedjGNinHre6HU', '! B&P - SOPS', 'B&P Master SOPs (original)'],
    ['01 Foundations & Strategy', '1Xuv7uGxWZ7mD3enod0xxhQuSWUoo83uTO-6kkSIal8w', 'BOOKED & PAID FOUNDATIONS'],
    ['01 Foundations & Strategy', '1rh8wawANN-Jx-VhvdL0GMmx_EX7zJG1OorR9atKa8lw', 'Booked & Paid'],
    ['01 Foundations & Strategy', '1LZvMvUchC4_ok4mUV-zMGfKKKqXEre-E9p3kphSt3BI', 'booked-and-paid-marketing-principles.md', 'Booked & Paid Marketing Principles'],
    ['01 Foundations & Strategy', '12y7TanzHDRH4Dwu46seGFMnDjZP3O6-U6aR6X5tZlDE', '0 -> 20k'],
    ['01 Foundations & Strategy', '1z1duFq3kIeE8CGddnJqhYd8jeHB-Ql7MISF1D8CFNh0', '$0 → $20k/mo Roadmap'],
    ['01 Foundations & Strategy', '1WOW5Dcfe51b0DQp_rDQsPOf9tTNOxeG2kb5Zi9J6_CI', '$0 - $100/day Plan | Scale Phase 1'],
    ['01 Foundations & Strategy', '1axOCKKWM-ffTSJRolaIg8oAZOK0BBHVSWgByeuOjHjE', 'BP-Mentor-Playbook-Applied'],
    ['01 Foundations & Strategy', '1PUf6mn-UI88yOfMHvrozO2NF-JTQ_fUDz1m2tOcWcp8', 'dom - Launch & Land - 30-Day Sprint'],
    ['02 Offers & Pricing', '17L2fceVDO78KFtZXLXbcy1oMytPX-1UGVvn-HDYwBys', 'B&P Pricing Structures'],
    ['02 Offers & Pricing', '11MuibsLBp0DBeNJ_iObjKDTuZc0rvLp7NVAvm8hV_5Y', 'B&P - Offer Creation Cheat Sheet'],
    ['02 Offers & Pricing', '1_pBJjBcwUmM0DxHbn0E4h-aRXzGbQWbOlUB9Gso4KD8', 'B&P - Client Offer Swipe File'],
    ['03 Acquisition/B2B Ads', '1-o3FUpYmc8nVzl5e5k6_FRS_JJ_4oGcKRTqTs6DGhXg', 'B&P - Ads For Dummies'],
    ['03 Acquisition/B2B Ads', '1IpAJDWaQWDPhBlI2ZtccpD4mcuobU4Y3UJhjeos3v9k', 'B&P Video Ad Scripts'],
    ['03 Acquisition/Outbound', '15bJCimfWx1r_ApSK5T3YXKeWig2c1pjicvOaagolVok', 'B2B LEADS Call script'],
    ['03 Acquisition/Outbound', '1ydsngriXgq8iOgmdoBDT_B06swfSS6dpr3Apvp7lJyc', 'Loose Leads Guide'],
    ['03 Acquisition/Research & Competition', '1X4Djp1A36Qj2FJsA6qwUkfI2gOFrOktxtJB7QA784Ds', 'Yard Reach Website Content Extraction'],
    ['04 Sales', '1bcs64HYrsYNxdvLjZOpfwt5i3AwpOU8SVUG8KNrJSoI', 'PPSA SALES SOP'],
    ['04 Sales', '1rPvioEPpnpZJdY8RWkt-FCReqy8_2A8POqs8IIWibRQ', 'SALES SCRIPT'],
    ['04 Sales', '1Kd3Cmq_fe3eVpX3IXw094uSTn0KwZLx-p1-B02QlMc4', 'Pre Call Actions'],
    ['04 Sales', '1lM_uLR6dpb1jpmusXFSlJV574zS5hGhFHkB7_a03Th4', 'BP-Sales-Education-Companion'],
    ['04 Sales', '1mSn0uqyNNtJdSG2bQFsAXvKV2_y_8Sd3fcvyQh1m6Ws', 'Client Closing philosophy'],
    ['05 Onboarding', '1NIk8zJ-iwdNan4CJQXZVEv0WeChfhMkBuLvVmMQTxHI', 'BP-Client-Onboarding-SOP'],
    ['05 Onboarding', '1bvwNZTGYUWEbFucU5bsnEdzEBoC7qO0nttsAmacyur4', 'Onboarding Call Framework'],
    ['05 Onboarding', '1EH09yf8rU-2bbQp6iOZ7MxgajfD0qWuYxv_Kfnvy1n4', 'Onboarding Process & Steps A-Z'],
    ['06 Fulfilment & Delivery/Client Ads', '1z4s0wX1tJpoparV_uJeEktP0vh5F7b8u4yoy963RkZ4', 'Swipe File For Winning Video Scripts'],
    ['06 Fulfilment & Delivery/Client Ads', '12fauGyUkEXsMaMpB-hT31k7UgSARFsfOKtW0bIEAeBc', 'DECK B2C Ads Psychology'],
    ['06 Fulfilment & Delivery/Client Ads', '1i0ghrJJADZ32aYGjOl_sRgq4SW0l87mYLl1Wv-onFm4', 'B&P = Client Ads Playbook', 'B&P Client Ads Playbook'],
    ['06 Fulfilment & Delivery/Client Ads', '1y3dIPw4gH-h79oCMtVopoqlvjuRyIO39qYVmbYPMc1M', 'Homeowner Psychology'],
    ['06 Fulfilment & Delivery/Client Ads', '1b69Neo1Zkknzhd7XPEsOCk5jhfSBF3hyH9sxr1Mvlx4', 'B2C Voiceover B-Roll Ads SOP'],
    ['06 Fulfilment & Delivery/Client Ads', '1Bldryuba3QtT_-ONRv_AjjtF2BMpnyAJgJL0rKpqyK4', 'Copy of Shared Screen AI Ads SOP', 'Shared Screen AI Ads SOP'],
    ['06 Fulfilment & Delivery/Client Ads', '10Vvjdbc1f-tuLgdivcsM2wjI4S0FPnE68I4i8UCGiGo', 'Copy of Transformation AI Ads SOP', 'Transformation AI Ads SOP'],
    ['06 Fulfilment & Delivery/Client Ads', '1azWCAhqD4cN9w_Aidj6Wo5IKl-58Zg_n5qciTNdISLs', 'Copy of Talking Head / Testimonial AI Ads SOP', 'Talking Head - Testimonial AI Ads SOP'],
    ['06 Fulfilment & Delivery/Client Ads', '1Sfe8md0tRFMYDVv086We17UuIgKdPGrDdSCCCdDb8Nk', 'ArcAds AI Video Creation'],
    ['06 Fulfilment & Delivery/Client Ads', '1bX2-wu1hMV9RHyGFR6nO7LgamiKMndRBw5eDaqytBns', 'Copy of VIKTOR AI: Full Ad Management & Reporting SOP', 'VIKTOR AI - Full Ad Management & Reporting SOP'],
    ['06 Fulfilment & Delivery/GHL & Automation', '134cXg_mWProa439WxvQScvn59rOY07PXxb-5ZXml2Uw', 'GoHighLevel CRM Architecture Specification'],
    ['06 Fulfilment & Delivery/GHL & Automation', '1-40i2EEXIHmQh906_Mhxo7uJ4N3x0jtNZxeIL9gQXeY', 'Copy of L&L - B2C Other GHL Snapshot Set Up SOP', 'B2C GHL Snapshot Set Up SOP'],
    ['06 Fulfilment & Delivery/GHL & Automation', '1k7UE3j6-Sl_iKMk8op1VKOp2ZPkBnNxCwMg0HejSoJs', 'Fulfilment Sheet Setup'],
    ['06 Fulfilment & Delivery/A2P & SMS Compliance', '1p-xRHQoV3OEVdCyArKD45dPmaYc2qLCp_Y0sFISSRfQ', 'A2P SOP 2026'],
    ['06 Fulfilment & Delivery/A2P & SMS Compliance', '1uj3yKdygebYjtWDyBPoyuhODymlBx97eZjhPo7WzkYI', 'B&P A2P Setup SOP'],
    ['06 Fulfilment & Delivery/A2P & SMS Compliance', '1eSkS2vpM1CeqB33843Wmm7ZaJZHTcXsiaLJMzHtdLhg', 'B&P - A2P 10DLC Setup SOP'],
    ['06 Fulfilment & Delivery/Client Management', '1vlKLCCcTN57BHBav1zxp_EH9VbM2G97D36YUfATvvb8', ' Client Check In Call SOP', 'Client Check In Call SOP'],
    ['07 Operations & Finance', '1ybkBgTHCvrHFqh6Sc7LD3w-mj4S0TDUsRpbE6QgO0Ig', 'B&P- Payment Log 2025'],
    ['08 Team & Hiring', '10tKZlv909DwY8jVKn54h8PGe_EXywMeLCp7LN7pS_Lk', 'B&P - Interview Process'],
    ['08 Team & Hiring', '1suKTGOBQMtdLvDsQzHK7rXbEGHTMoa8oU2KLEDx8JEI', 'B&P - UGC Hiring Outreach Script'],
    ['08 Team & Hiring', '1B8PNQaTdRbmQ_yb45BynsdqcSbfX6dNnUAygrGhfRyk', 'Copy of Time Audits, Delegation & SOP Creation Mastery', 'Time Audits, Delegation & SOP Creation Mastery'],
    ['10 Founder Playbook', '1HUJE37Mi1HGrwB_dKiGYOQEJ5F-RgPb5EUc1aHRdaFs', 'Copy of Personal Habit Tracking SOP [L&L]', 'Personal Habit Tracking SOP'],
    ['99 Archive', '1bkufKh-nS36gBq5wdDr-ZqSwxHx5Sd15bLBKneEPCN8', 'Copy of A2P SOP 2026 (duplicate)'],
    ['99 Archive', '1TeDNyVjeKtlOmvIPiMpqlFG3JeI0YSnaGsplEK8Sfas', 'Copy of Onboarding Process & Steps A-Z (Template 2025)'],
    ['99 Archive', '1ExT9dtyz7PFtUIyGeIUSRR-HY3fZue8cQ3mw7uQWFzk', 'Copy of L&L - B2C Other GHL Snapshot Set Up SOP (duplicate)'],
  ],
};

function ops() {
  const list = [{ type: 'root' }];
  for (const f of PLAN.folders) list.push({ type: 'folder', ...f });
  for (const [to, id, title, rename] of PLAN.files) list.push({ type: 'file', to, id, title, rename });
  for (const m of PLAN.merges) list.push({ type: 'merge', ...m });
  return list;
}

export function preview() {
  const groups = {};
  for (const f of PLAN.folders) groups[f.path] = { path: f.path, from: f.was || null, files: [] };
  for (const [to, id, title, rename] of PLAN.files) groups[to].files.push({ id, title: title.trim(), rename: rename || null });
  for (const m of PLAN.merges) groups[m.to].files.push({ id: m.id, title: `Everything in "${m.was}"`, rename: null });
  return { root: PLAN.root, groups: Object.values(groups), totals: { folders: PLAN.folders.length, files: PLAN.files.length + PLAN.merges.length } };
}

const patch = (env, id, params, body) => gjson(env, DRIVE + '/files/' + id + q({ supportsAllDrives: 'true', fields: 'id,name,parents', ...params }),
  { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
const get = (env, id) => gjson(env, DRIVE + '/files/' + id + q({ supportsAllDrives: 'true', fields: 'id,name,parents,trashed,ownedByMe' }));

async function moveInto(env, id, parentId, name) {
  const cur = await get(env, id);
  if (cur.trashed) return 'skipped (in Drive bin)';
  const params = {};
  if (!(cur.parents || []).includes(parentId)) { params.addParents = parentId; if (cur.parents?.length) params.removeParents = cur.parents.join(','); }
  const body = name && cur.name !== name ? { name } : {};
  if (!params.addParents && !body.name) return 'already in place';
  await patch(env, id, params, body);
  return 'done';
}

async function runOp(env, op, state) {
  if (op.type === 'root') {
    const cur = await get(env, PLAN.root.id);
    if (cur.name !== PLAN.root.name) await patch(env, PLAN.root.id, {}, { name: PLAN.root.name });
    state.paths[''] = PLAN.root.id;
    return 'Renamed the library folder to ' + PLAN.root.name;
  }
  if (op.type === 'folder') {
    const parts = op.path.split('/'), name = parts.pop(), parentPath = parts.join('/');
    const parentId = state.paths[parentPath];
    if (!parentId) throw new Error('parent folder missing');
    if (op.id) {
      try { const r = await moveInto(env, op.id, parentId, name); state.paths[op.path] = op.id; return `${op.path}: ${r}`; }
      catch (e) { if (!/not found/i.test(e.message)) throw e; } // the old folder is gone: create a fresh one below
    }
    const found = await gjson(env, DRIVE + '/files' + q({
      q: `'${parentId}' in parents and name = '${name.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`, fields: 'files(id)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
    }));
    if (found.files?.length) { state.paths[op.path] = found.files[0].id; return `${op.path}: already there`; }
    const made = await gjson(env, DRIVE + '/files' + q({ supportsAllDrives: 'true', fields: 'id' }), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parentId] }),
    });
    state.paths[op.path] = made.id;
    return `${op.path}: created`;
  }
  if (op.type === 'merge') {
    const target = state.paths[op.to], archive = state.paths['99 Archive/Old folders'];
    if (!target || !archive) throw new Error('target folder missing');
    let src;
    try { src = await get(env, op.id); } catch (e) { if (/not found/i.test(e.message)) return `${op.was}: already gone`; throw e; }
    if (src.trashed) return `${op.was}: in Drive bin, skipped`;
    const kids = await gjson(env, DRIVE + '/files' + q({ q: `'${op.id}' in parents and trashed = false`, fields: 'files(id,name)', pageSize: '1000', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' }));
    for (const k of kids.files || []) await moveInto(env, k.id, target, null);
    await moveInto(env, op.id, archive, `${op.was.replace(/\.$/, '')} (old, emptied)`);
    return `${op.was}: ${kids.files?.length || 0} items → ${op.to}`;
  }
  const parentId = state.paths[op.to];
  if (!parentId) throw new Error('target folder missing');
  return `${(op.rename || op.title).trim()} → ${op.to}: ${await moveInto(env, op.id, parentId, op.rename)}`;
}

export async function handleOrganise(request, env, path, user) {
  if (!path.startsWith('/api/organise')) return null;
  if (user.role !== 'admin') throw new HttpError(403, 'Admins only.');
  if (path === '/api/organise' && request.method === 'GET') return json({ preview: preview(), state: await getSetting(env, 'organise', null) });
  if (path === '/api/organise/step' && request.method === 'POST') {
    await requireConnected(env);
    return json({ state: await organiseStep(env, user.id) });
  }
  return null;
}

// One slice of the reorganisation (about 15 seconds of Drive calls). Used by the Settings screen and by the cron
// when an admin has queued it (settings key organise_request).
export async function organiseStep(env, userId = null) {
  const list = ops();
  let state = await getSetting(env, 'organise', null);
  if (!state || state.finished) state = { i: 0, paths: {}, log: [], errors: 0, started: now() };
  const t0 = Date.now();
  while (state.i < list.length && Date.now() - t0 < 15000) {
    const op = list[state.i];
    try { state.log.push({ ok: true, text: await runOp(env, op, state) }); }
    catch (e) {
      state.errors++;
      const what = op.type === 'file' ? (op.rename || op.title).trim() : op.type === 'merge' ? op.was : op.path || 'library folder';
      const why = /insufficient|permission|forbidden|cannotMove|owner/i.test(e.message) ? 'Drive would not let the connected account move it (not owned by you?)' : e.message;
      state.log.push({ ok: false, text: `${what}: ${why}` });
      if (op.type === 'folder' && op.id) state.paths[op.path] ||= op.id;
    }
    state.i++;
  }
  state.total = list.length;
  if (state.i >= list.length) {
    state.finished = now();
    await setSetting(env, 'library_root', PLAN.root.id);
    await setSetting(env, 'scan', {}); // rescan the new structure
    await logActivity(env, userId, 'drive-organised', null, { moved: list.length - state.errors, errors: state.errors });
  }
  state.log = state.log.slice(-400);
  await setSetting(env, 'organise', state);
  return state;
}
