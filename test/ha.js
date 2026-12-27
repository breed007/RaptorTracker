#!/usr/bin/env node
/**
 * Home Assistant integration tests: API tokens, the token allow-list,
 * odometer ingest, the status summary, and the due-date math they share with
 * the reminders.
 *
 * Boots the real app against a throwaway database, like test/api.js.
 *
 * Run:  npm run test:ha
 */
const os = require('os');
const fs = require('fs');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'raptortracker-ha-'));
process.env.DATA_DIR = tmp;
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';
process.env.ADMIN_USERNAME = 'testadmin';
process.env.ADMIN_PASSWORD = 'testpassword';
process.env.SESSION_SECRET = 'test-only-secret';
fs.mkdirSync(process.env.UPLOAD_DIR, { recursive: true });

require('../server/db/init.js');
const app = require('../server.js');
const { getDb } = require('../server/db');
const { localDate, addMonths, addDays, daysBetween } = require('../server/lib/dates');

let failures = 0;
let passed = 0;
const results = [];
function check(name, fn) {
  try { fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (e) { failures++; results.push(`  ✗ ${name} — ${e.message}`); }
}
function eq(actual, expected, what) {
  if (actual !== expected) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function truthy(v, what) { if (!v) throw new Error(`${what}: expected a value, got ${JSON.stringify(v)}`); }

(async () => {
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';

  // opts.token sends a bearer token; opts.noCookie leaves the session out.
  async function req(method, url, body, opts = {}) {
    const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}) };
    if (cookie && !opts.noCookie) headers.Cookie = cookie;
    if (opts.token != null) headers.Authorization = `Bearer ${opts.token}`;
    const res = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie && !opts.noCookie) cookie = setCookie.split(';')[0];
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
    return { status: res.status, body: json, text };
  }

  console.log('RaptorTracker Home Assistant tests');
  console.log(`  data dir: ${tmp}`);
  const db = getDb();
  const today = localDate();

  try {
    // --- Calendar math ---------------------------------------------------
    check('a month after Jan 31 is the end of February, not March 3', () => {
      eq(addMonths('2026-01-31', 1), '2026-02-28', 'non-leap year');
      eq(addMonths('2028-01-31', 1), '2028-02-29', 'leap year');
      eq(addMonths('2026-12-15', 1), '2027-01-15', 'year rollover');
      eq(addMonths('2026-03-31', -1), '2026-02-28', 'backward');
      eq(addMonths('2026-02-30', 1), null, 'not a date');
    });
    check('days between dates count the calendar, not the clock', () => {
      eq(daysBetween('2026-03-07', '2026-03-09'), 2, 'across a DST change');
      eq(daysBetween('2026-01-01', '2026-01-01'), 0, 'same day');
      eq(daysBetween('2026-01-02', '2026-01-01'), -1, 'earlier');
      eq(addDays('2026-02-27', 2), '2026-03-01', 'addDays');
    });

    // --- Setup ---------------------------------------------------------
    await req('POST', '/api/auth/login', { username: 'testadmin', password: 'testpassword' });
    truthy(cookie, 'session cookie');
    const refId = db.prepare('SELECT id FROM vehicles ORDER BY id LIMIT 1').get().id;
    let r = await req('POST', '/api/user-vehicles', { vehicle_id: refId, nickname: 'Blue Raptor', model_year: 2022, vin: '1FTFW1RG0NFA00001' });
    const vid = r.body.id;
    truthy(vid, 'vehicle id');
    await req('POST', '/api/mileage', { user_vehicle_id: vid, date: addDays(today, -30), odometer: 10000 });

    // --- Token management ------------------------------------------------
    r = await req('GET', '/api/api-tokens', null, { noCookie: true });
    check('token management needs a session', () => eq(r.status, 401, 'status'));

    r = await req('POST', '/api/api-tokens', { name: 'No scopes', scopes: [] });
    check('a token needs at least one scope', () => eq(r.status, 400, 'status'));
    r = await req('POST', '/api/api-tokens', { name: 'Bad', scopes: ['settings:write'] });
    check('an unknown scope is refused', () => eq(r.status, 400, 'status'));
    r = await req('POST', '/api/api-tokens', { name: '', scopes: ['status:read'] });
    check('a token needs a name', () => eq(r.status, 400, 'status'));

    r = await req('POST', '/api/api-tokens', { name: 'HA push', scopes: ['readings:write'] });
    const pushToken = r.body && r.body.token;
    const pushId = r.body && r.body.record && r.body.record.id;
    check('creating a token returns it once, with a recognizable prefix', () => {
      eq(r.status, 201, 'status');
      if (!/^rt_[A-Za-z0-9_-]{43}$/.test(pushToken || '')) throw new Error(`token format: ${pushToken}`);
      eq(r.body.record.hint, pushToken.slice(-4), 'hint');
      eq(r.body.record.active, true, 'active');
    });
    r = await req('POST', '/api/api-tokens', { name: 'HA read', scopes: ['status:read'] });
    const readToken = r.body.token;

    r = await req('GET', '/api/api-tokens');
    check('the token list never includes a secret or its hash', () => {
      eq(r.status, 200, 'status');
      eq(r.body.tokens.length, 2, 'count');
      if (r.text.includes(pushToken) || r.text.includes(readToken)) throw new Error('secret in list');
      if (r.text.includes('token_hash')) throw new Error('hash in list');
      const stored = db.prepare('SELECT token_hash FROM api_tokens WHERE id = ?').get(pushId).token_hash;
      if (stored.includes(pushToken.slice(3, 20))) throw new Error('token stored in the clear');
    });

    // --- The allow-list ------------------------------------------------
    const refused = [
      ['GET', '/api/api-tokens'], ['POST', '/api/api-tokens'], ['DELETE', `/api/api-tokens/${pushId}`],
      ['GET', '/api/settings/units'], ['PUT', '/api/settings/units'], ['POST', '/api/settings/updates/check'],
      ['GET', '/api/backup'], ['POST', '/api/backup/run'], ['GET', '/api/backup/offsite'], ['POST', '/api/backup/offsite/test'],
      ['POST', '/api/backup/restore'], ['GET', '/api/notifications/settings'], ['POST', '/api/notifications/test-webhook'],
      ['POST', '/api/notifications/run'], ['POST', '/api/upload'], ['GET', '/api/storage'], ['POST', '/api/storage/clean'],
      ['GET', '/api/user-vehicles'], ['GET', `/api/intervals?vehicle_id=${vid}`], ['PATCH', '/api/intervals/mileage'],
      ['POST', '/api/mileage'], ['GET', '/api/export'], ['GET', '/api/auth/me'], ['POST', '/api/auth/password'],
      ['GET', '/uploads/anything.jpg'], ['GET', '/api/ingest/odometer'], ['POST', '/api/ha/summary'], ['GET', '/api/nope'],
    ];
    for (const token of [pushToken, readToken]) {
      for (const withCookie of [false, true]) {
        const wrong = [];
        for (const [method, url] of refused) {
          const res = await req(method, url, method === 'GET' ? null : {}, { token, noCookie: !withCookie });
          if (res.status !== 403) wrong.push(`${method} ${url} -> ${res.status}`);
        }
        check(`a token is refused on ${refused.length} other routes (${token === pushToken ? 'readings' : 'status'} token, ${withCookie ? 'with' : 'without'} a session cookie)`, () => {
          if (wrong.length) throw new Error(wrong.join('; '));
        });
      }
    }
    r = await req('GET', '/API/HA/SUMMARY/', null, { token: readToken, noCookie: true });
    check('the allow-list matches the way Express routes (case, trailing slash)', () => eq(r.status, 200, 'status'));

    r = await req('GET', '/api/ha/summary', null, { noCookie: true });
    check('the summary needs a token', () => eq(r.status, 401, 'status'));
    r = await req('GET', '/api/ha/summary', null, {});
    check('a session alone does not reach token routes', () => eq(r.status, 401, 'status'));
    r = await req('GET', '/api/ha/summary', null, { token: 'rt_' + 'A'.repeat(43), noCookie: true });
    check('an unknown token is refused', () => eq(r.status, 401, 'status'));
    r = await req('GET', '/api/ha/summary', null, { token: pushToken, noCookie: true });
    check('a readings token cannot read the summary', () => eq(r.status, 403, 'status'));
    r = await req('POST', '/api/ingest/odometer', { odometer: 10100 }, { token: readToken, noCookie: true });
    check('a status token cannot send readings', () => eq(r.status, 403, 'status'));
    r = await req('GET', '/api/user-vehicles', null, { token: readToken, noCookie: true });
    check('a token never grants a session', () => eq(r.status, 403, 'status'));

    // --- Ingest ----------------------------------------------------------
    const push = (body) => req('POST', '/api/ingest/odometer', body, { token: pushToken, noCookie: true });
    const todayRows = () => db.prepare('SELECT * FROM mileage_log WHERE user_vehicle_id = ? AND date = ? AND source IS NOT NULL').all(vid, today);

    r = await push({ odometer: 10500, source: 'home-assistant' });
    check('a reading with only one vehicle needs no vehicle field', () => {
      eq(r.status, 201, `status (${r.text})`);
      eq(r.body.accepted, true, 'accepted');
      eq(r.body.action, 'inserted', 'action');
      eq(r.body.current_mileage, 10500, 'current_mileage');
      eq(r.body.unit, 'mi', 'unit');
      eq(r.body.reading.source, 'home-assistant', 'source');
    });
    check('using a token records when it was last used', () => {
      truthy(db.prepare('SELECT last_used_at FROM api_tokens WHERE id = ?').get(pushId).last_used_at, 'last_used_at');
    });

    r = await push({ vehicle: 'blue raptor', odometer: '10520', source: 'home-assistant' });
    check('a second reading the same day updates the row instead of adding one', () => {
      eq(r.status, 200, `status (${r.text})`);
      eq(r.body.action, 'updated', 'action');
      eq(todayRows().length, 1, 'rows today');
      eq(todayRows()[0].odometer, 10520, 'odometer');
    });

    r = await push({ vehicle: vid, odometer: 10520 });
    check('an unchanged reading is skipped', () => {
      eq(r.status, 200, 'status'); eq(r.body.accepted, false, 'accepted'); eq(r.body.reason, 'unchanged', 'reason');
    });

    r = await push({ vehicle: '1FTFW1RG0NFA00001', odometer: 10400 });
    check('a reading below the current mileage is ignored', () => {
      eq(r.status, 200, 'status'); eq(r.body.accepted, false, 'accepted'); eq(r.body.reason, 'below_current_reading', 'reason');
      eq(r.body.current_mileage, 10520, 'current_mileage unchanged');
    });

    r = await push({ odometer: 99999 });
    check('an implausible jump is ignored', () => {
      eq(r.status, 200, 'status'); eq(r.body.reason, 'implausible', 'reason');
      if (/Saved anyway/.test(r.body.message)) throw new Error('message says it was saved');
      eq(todayRows()[0].odometer, 10520, 'odometer unchanged');
    });

    r = await push({ odometer: 16950, unit: 'km', fuel_level: 'unavailable' });
    check('kilometers are converted to the owner\'s miles', () => {
      eq(r.status, 200, `status (${r.text})`);
      eq(r.body.reading.odometer, 10532, 'odometer');
      eq(r.body.current_mileage, 10532, 'current_mileage');
      eq(r.body.reading.fuel_level_percent, null, 'unavailable fuel level is left out');
    });

    r = await push({ odometer: 10532, fuel_level: 55.04 });
    check('a fuel level alone updates today\'s reading', () => {
      eq(r.body.accepted, true, `accepted (${r.text})`); eq(r.body.reading.fuel_level_percent, 55, 'fuel');
      eq(todayRows().length, 1, 'rows today');
    });

    r = await push({ odometer: 10540, fuel_level: 150 });
    check('a fuel level over 100 percent is refused', () => eq(r.status, 400, 'status'));
    r = await push({ odometer: 'unavailable' });
    check('a non-numeric odometer is refused', () => eq(r.status, 400, 'status'));
    r = await push({ odometer: 10540, unit: 'furlongs' });
    check('an unknown unit is refused', () => eq(r.status, 400, 'status'));
    r = await push({ odometer: 10540, at: new Date(Date.now() + 3 * 86400000).toISOString() });
    check('a reading from the future is refused', () => eq(r.status, 400, 'status'));
    r = await push({ vehicle: 'Nope', odometer: 10540 });
    check('an unknown vehicle is a 404', () => eq(r.status, 404, 'status'));

    r = await req('POST', '/api/user-vehicles', { vehicle_id: refId, nickname: 'Second Truck', model_year: 2020 });
    const vid2 = r.body.id;
    r = await push({ odometer: 10540 });
    check('with two vehicles, the vehicle field is required', () => {
      eq(r.status, 400, 'status');
      if (!/Second Truck/.test(r.body.error)) throw new Error(`error doesn't list vehicles: ${r.body.error}`);
    });
    r = await push({ vehicle: vid2, odometer: 500, at: addDays(today, -1) + 'T18:00:00' });
    check('a reading for a past day is filed on that day', () => {
      eq(r.status, 201, `status (${r.text})`); eq(r.body.reading.date, addDays(today, -1), 'date');
    });

    // --- Summary -----------------------------------------------------------
    await req('POST', '/api/intervals', { user_vehicle_id: vid, service_type: 'Oil Change', interval_miles: 5000, interval_months: 6 });
    await req('POST', '/api/intervals', { user_vehicle_id: vid, service_type: 'Brake Fluid', interval_months: 36 });
    await req('POST', '/api/intervals', { user_vehicle_id: vid, service_type: 'Spark Plugs', interval_miles: 60000 });
    db.prepare("INSERT INTO maintenance_log (user_vehicle_id, service_type, date_performed, mileage) VALUES (?, 'Oil Change', ?, 6000)")
      .run(vid, addDays(today, -200));
    db.prepare("INSERT INTO maintenance_log (user_vehicle_id, service_type, date_performed, mileage) VALUES (?, 'Brake Fluid', ?, 6000)")
      .run(vid, addDays(addMonths(today, -36), 10));
    db.prepare('UPDATE user_vehicles SET registration_expiry = ?, insurance_expiry = ?, confirmed_recalls = ? WHERE id = ?')
      .run(today, addDays(today, -1), JSON.stringify(['21V986000']), vid);
    db.prepare("INSERT INTO documents (user_vehicle_id, name, doc_type, file_path, expires_on) VALUES (?, 'Insurance card', 'insurance', 'x.pdf', ?)")
      .run(vid, addDays(today, 10));

    r = await req('GET', `/api/ha/summary?vehicle=${vid}`, null, { token: readToken, noCookie: true });
    const s = r.body || {};
    check('the summary has flat fields for Home Assistant sensors', () => {
      eq(r.status, 200, `status (${r.text})`);
      eq(s.vehicle_id, vid, 'vehicle_id');
      eq(s.unit, 'mi', 'unit');
      eq(s.current_mileage, 10532, 'current_mileage');
      eq(s.fuel_level_percent, 55, 'fuel_level_percent');
      eq(s.next_service_type, 'Oil Change', 'next_service_type');
      eq(s.next_service_status, 'overdue', 'next_service_status');
      eq(s.oil_change_in_distance, 11000 - 10532, 'oil_change_in_distance');
      eq(s.oil_change_due_date, addMonths(addDays(today, -200), 6), 'oil_change_due_date');
      eq(s.overdue_count, 1, 'overdue_count');
      eq(s.due_soon_count, 1, 'due_soon_count (brake fluid in 10 days)');
      eq(s.open_recalls_confirmed, 1, 'open_recalls_confirmed');
      eq(s.expiring_paperwork_count, 2, 'expiring_paperwork_count (registration today, insurance card)');
      eq(s.expired_paperwork_count, 1, 'expired_paperwork_count (insurance yesterday)');
      truthy(!Number.isNaN(Date.parse(s.updated_at)), 'updated_at');
    });
    check('summary items carry the due detail', () => {
      eq(s.items.length, 3, 'items');
      const oil = s.items.find(i => i.service_type === 'Oil Change');
      eq(oil.status, 'overdue', 'status'); eq(oil.basis, 'time', 'basis'); eq(oil.due_at_mileage, 11000, 'due_at_mileage');
      eq(oil.distance_left, 468, 'distance_left'); eq(oil.last_mileage, 6000, 'last_mileage');
      const plugs = s.items.find(i => i.service_type === 'Spark Plugs');
      eq(plugs.status, 'unknown', 'never-logged status');
      const brake = s.items.find(i => i.service_type === 'Brake Fluid');
      eq(brake.days_left, 10, 'brake days_left');
    });
    r = await req('GET', '/api/ha/summary?vehicle=Second%20Truck', null, { token: readToken, noCookie: true });
    check('the summary takes a nickname', () => { eq(r.status, 200, 'status'); eq(r.body.vehicle_id, vid2, 'vehicle_id'); eq(r.body.next_service_type, null, 'nothing due'); });
    r = await req('GET', '/api/ha/summary', null, { token: readToken, noCookie: true });
    check('with two vehicles the summary asks which', () => eq(r.status, 400, 'status'));

    r = await req('GET', `/api/intervals?vehicle_id=${vid}`);
    check('the Maintenance page gets the same status from the server', () => {
      const oil = r.body.intervals.find(i => i.service_type === 'Oil Change');
      eq(oil.status, 'overdue', 'status'); eq(oil.last_mileage, 6000, 'last_mileage kept'); eq(oil.miles_left, 468, 'miles_left');
    });

    // --- Reminders share the date fixes ----------------------------------
    const { gatherReminders } = require('../server/services/reminders');
    const all = (opts) => gatherReminders(db, { service: true, warranty: true, compliance: true, thresholdDays: 90, ...opts });
    check('a registration expiring today is "expiring", not "Expired"', () => {
      const reg = all().find(i => i.vehicleId === vid && i.title === 'Registration');
      eq(reg.state, 'expiring', 'state');
      if (!/\(today\)/.test(reg.detail)) throw new Error(`detail: ${reg.detail}`);
      const ins = all().find(i => i.vehicleId === vid && i.title === 'Insurance');
      eq(ins.state, 'expired', 'yesterday is expired');
    });
    check('a document with an expiry date reaches the reminders', () => {
      const doc = all().find(i => i.vehicleId === vid && i.title === 'Insurance card (document)');
      truthy(doc, 'document reminder');
      eq(doc.state, 'expiring', 'state');
      eq(doc.category, 'compliance', 'category');
      eq(all({ compliance: false }).some(i => /document/.test(i.title)), false, 'compliance off hides it');
    });
    check('service reminders come from the shared due math', () => {
      const svc = all().filter(i => i.vehicleId === vid && i.category === 'service').map(i => `${i.title}:${i.state}`).sort();
      eq(svc.join(','), 'Brake Fluid:due_soon,Oil Change:overdue', 'service items');
    });

    const modId = db.prepare("INSERT INTO mods (user_vehicle_id, part_name, category, status, warranty_months, warranty_start_date) VALUES (?, 'Bumper', 'Other', 'Installed', 1, '2026-01-31')").run(vid).lastInsertRowid;
    check('a one-month mod warranty from Jan 31 ends Feb 28', () => {
      const m = all({ today: '2026-02-20' }).find(i => i.signature.startsWith(`mod:${modId}:`));
      eq(m.signature, `mod:${modId}:expiring:2026-02-28`, 'signature');
    });
    const savedTz = process.env.TZ;
    process.env.TZ = 'Pacific/Kiritimati'; // UTC+14
    try {
      db.prepare("UPDATE mods SET warranty_months = 12, warranty_start_date = '2026-06-15' WHERE id = ?").run(modId);
      check('a mod warranty date is not a day early east of UTC', () => {
        const m = all({ today: '2027-05-01' }).find(i => i.signature.startsWith(`mod:${modId}:`));
        eq(m.signature, `mod:${modId}:expiring:2027-06-15`, 'signature');
      });
    } finally {
      if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz;
    }
    const { dueStatus } = require('../server/services/dueItems');
    check('a time-based service due tomorrow is due soon, and overdue on the day', () => {
      const iv = { interval_months: 1, last_date: '2026-01-31' };
      eq(dueStatus(iv, null, { today: '2026-02-27' }).status, 'due_soon', 'day before');
      eq(dueStatus(iv, null, { today: '2026-02-27' }).due_date, '2026-02-28', 'due date');
      eq(dueStatus(iv, null, { today: '2026-02-28' }).status, 'overdue', 'on the day');
    });

    // A backup taken while the push token still works, for the restore check below.
    const zipRes = await fetch(`${base}/api/backup`, { headers: { Cookie: cookie } });
    const backupZip = Buffer.from(await zipRes.arrayBuffer());
    await new Promise(res => setTimeout(res, 300)); // the server cleans up as the response finishes

    // --- Revoke and migrations -------------------------------------------
    r = await req('DELETE', `/api/api-tokens/${pushId}`);
    check('revoking a token marks it revoked', () => { eq(r.status, 200, 'status'); eq(r.body.record.active, false, 'active'); });
    r = await push({ odometer: 10600 });
    check('a revoked token stops working', () => eq(r.status, 401, 'status'));
    r = await req('GET', '/api/api-tokens');
    check('a revoked token stays listed, after the active ones', () => {
      eq(r.body.tokens.length, 2, 'count'); eq(r.body.tokens[1].id, pushId, 'order'); truthy(r.body.tokens[1].revoked_at, 'revoked_at');
    });
    check('the new migrations are safe to run twice', () => {
      require('../server/services/apiTokens').ensureTable(db);
      require('../server/services/ingest').ensureColumns(db);
      require('../server/services/ingest').ensureColumns(db);
    });

    // --- Tokens across a restore ----------------------------------------
    r = await req('POST', '/api/api-tokens', { name: 'Made after the backup', scopes: ['status:read'] });
    const lateToken = r.body.token;
    const fd = new FormData();
    fd.append('backup', new Blob([backupZip], { type: 'application/zip' }), 'backup.zip');
    const rr = await fetch(`${base}/api/backup/restore`, { method: 'POST', body: fd, headers: { Cookie: cookie } });
    check('restoring a backup from before a revoke succeeds', () => eq(rr.status, 200, 'status'));
    r = await push({ odometer: 10700 });
    check('a token revoked after the backup stays revoked after restoring it', () => eq(r.status, 401, 'status'));
    r = await req('GET', `/api/ha/summary?vehicle=${vid}`, null, { token: lateToken, noCookie: true });
    check('a token made after the backup keeps working after the restore', () => eq(r.status, 200, 'status'));
    r = await req('GET', `/api/ha/summary?vehicle=${vid}`, null, { token: readToken, noCookie: true });
    check('a token in both copies keeps working', () => eq(r.status, 200, 'status'));
    r = await req('GET', '/api/api-tokens');
    check('the restored install lists each token once', () => eq(r.body.tokens.length, 3, 'count'));
  } catch (e) {
    failures++;
    results.push(`  ✗ fatal: ${e.stack || e.message}`);
  } finally {
    server.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  }

  console.log(results.join('\n'));
  if (failures) {
    console.error(`\nHOME ASSISTANT TESTS FAILED: ${failures} of ${passed + failures} check(s) failed.`);
    process.exit(1);
  }
  console.log(`\nAll ${passed} Home Assistant checks passed.`);
  process.exit(0);
})();
