#!/usr/bin/env node
/**
 * Idempotency-Key tests. The phone replays entries it queued without a
 * signal; these prove a replay returns the first answer and never adds a
 * second row, while requests without the header behave as before.
 *
 * Run:  npm run test:api   (runs after test/api.js)
 */
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'raptortracker-idem-'));
process.env.DATA_DIR = tmp;
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.NODE_ENV = 'test';
process.env.ADMIN_USERNAME = 'testadmin';
process.env.ADMIN_PASSWORD = 'testpassword';
process.env.SESSION_SECRET = 'test-only-secret';
fs.mkdirSync(process.env.UPLOAD_DIR, { recursive: true });

require('../server/db/init.js');
const app = require('../server.js');
const { getDb, closeDb } = require('../server/db');
const { ensureTable } = require('../server/middleware/idempotency');

let failures = 0;
const results = [];
function check(name, fn) {
  try { fn(); results.push(`  ✓ ${name}`); }
  catch (e) { failures++; results.push(`  ✗ ${name} — ${e.message}`); }
}
function eq(actual, expected, what) {
  if (actual !== expected) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

(async () => {
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';

  async function req(method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
    return { status: res.status, body: json, replayed: res.headers.get('idempotent-replayed') };
  }
  const count = (table, vid) => getDb().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_vehicle_id = ?`).get(vid).n;

  console.log('RaptorTracker idempotency tests');

  try {
    await req('POST', '/api/auth/login', { username: 'testadmin', password: 'testpassword' });
    const ref = (await req('GET', '/api/vehicles')).body[0];
    const vid = (await req('POST', '/api/user-vehicles', { vehicle_id: ref.id, nickname: 'Idem Raptor', model_year: 2023 })).body.id;

    check('the migration is safe to run twice', () => { ensureTable(getDb()); ensureTable(getDb()); });

    const fill = { user_vehicle_id: vid, date: '2026-01-02', odometer: 1000, gallons: 20, price_per_gallon: 3.5 };
    const key = crypto.randomUUID();
    const first = await req('POST', '/api/fuel', fill, { 'Idempotency-Key': key });
    const second = await req('POST', '/api/fuel', fill, { 'Idempotency-Key': key });
    check('a replayed fill-up returns the first response', () => {
      eq(first.status, 200, 'first status');
      eq(second.status, 200, 'replay status');
      eq(second.body.id, first.body.id, 'replayed id');
      eq(second.replayed, 'true', 'Idempotent-Replayed header');
    });
    check('a replayed fill-up adds no second row', () => eq(count('fuel_log', vid), 1, 'fuel rows'));

    await req('POST', '/api/fuel', { ...fill, odometer: 1300 }, { 'Idempotency-Key': crypto.randomUUID() });
    check('different keys insert twice', () => eq(count('fuel_log', vid), 2, 'fuel rows'));

    await req('POST', '/api/fuel', { ...fill, odometer: 1600 });
    await req('POST', '/api/fuel', { ...fill, odometer: 1600 });
    check('requests without the header behave as before', () => eq(count('fuel_log', vid), 4, 'fuel rows'));

    const odoKey = crypto.randomUUID();
    const reading = { user_vehicle_id: vid, date: '2026-01-03', odometer: 1700 };
    const o1 = await req('POST', '/api/mileage', reading, { 'Idempotency-Key': odoKey });
    const o2 = await req('POST', '/api/mileage', reading, { 'Idempotency-Key': odoKey });
    check('a replayed odometer reading keeps its status and adds no row', () => {
      eq(o1.status, 201, 'first status'); eq(o2.status, 201, 'replay status');
      eq(count('mileage_log', vid), 1, 'mileage rows');
    });

    const svcKey = crypto.randomUUID();
    const svc = { user_vehicle_id: vid, service_type: 'Oil Change', date_performed: '2026-01-04', mileage: 1750 };
    await req('POST', '/api/maintenance', svc, { 'Idempotency-Key': svcKey });
    await req('POST', '/api/maintenance', svc, { 'Idempotency-Key': svcKey });
    check('a replayed service record adds no row', () => eq(count('maintenance_log', vid), 1, 'service rows'));

    const bad = crypto.randomUUID();
    const b1 = await req('POST', '/api/fuel', { user_vehicle_id: vid }, { 'Idempotency-Key': bad });
    const b2 = await req('POST', '/api/fuel', { user_vehicle_id: vid }, { 'Idempotency-Key': bad });
    check('a rejected request is not stored, so a retry runs again', () => {
      eq(b1.status, 400, 'first'); eq(b2.status, 400, 'retry'); eq(b2.replayed, null, 'replayed header');
    });

    const shared = crypto.randomUUID();
    await req('POST', '/api/mileage', { ...reading, odometer: 1800 }, { 'Idempotency-Key': shared });
    const other = await req('POST', '/api/fuel', { ...fill, odometer: 1900 }, { 'Idempotency-Key': shared });
    check('the same key on another route runs that route', () => {
      eq(other.status, 200, 'status'); eq(other.replayed, null, 'replayed header');
    });

    const db = getDb();
    const pendingKey = crypto.randomUUID();
    db.prepare("INSERT INTO idempotency_keys (key, scope, method, route) VALUES (?, 'testadmin', 'POST', '/api/fuel')").run(pendingKey);
    const busy = await req('POST', '/api/fuel', fill, { 'Idempotency-Key': pendingKey });
    check('a key still in flight answers 409', () => eq(busy.status, 409, 'status'));

    db.prepare("INSERT INTO idempotency_keys (key, scope, method, route, status, response_body, created_at) VALUES ('old', 'testadmin', 'POST', '/api/fuel', 200, '{}', datetime('now', '-8 days'))").run();
    ensureTable(db);
    check('keys older than 7 days are pruned', () => {
      eq(db.prepare("SELECT COUNT(*) AS n FROM idempotency_keys WHERE key = 'old'").get().n, 0, 'old keys');
    });

    const stale = await req('POST', '/api/fuel', { ...fill, odometer: 2600 }, { 'Idempotency-Key': crypto.randomUUID(), 'X-RaptorTracker-Units': 'km/l' });
    check('an entry saved in other units is refused, not stored', () => {
      eq(stale.status, 422, 'status');
      eq(db.prepare('SELECT COUNT(*) AS n FROM fuel_log WHERE user_vehicle_id = ? AND odometer = 2600').get(vid).n, 0, 'rows');
    });
    const same = await req('POST', '/api/fuel', { ...fill, odometer: 2700 }, { 'Idempotency-Key': crypto.randomUUID(), 'X-RaptorTracker-Units': 'mi/gal' });
    check('an entry saved in the current units goes through', () => eq(same.status < 300, true, `status ${same.status}`));

    cookie = '';
    const anon = await req('POST', '/api/fuel', fill, { 'Idempotency-Key': key });
    check('a replay without a session is still refused', () => eq(anon.status, 401, 'status'));
  } catch (e) {
    failures++;
    results.push(`  ✗ test run aborted — ${e.message}`);
  }

  console.log(results.join('\n'));
  server.close();
  try { closeDb(); } catch { /* already closed */ }
  fs.rmSync(tmp, { recursive: true, force: true });
  if (failures) { console.error(`\n${failures} idempotency check(s) failed.`); process.exit(1); }
  console.log(`\nAll ${results.length} idempotency checks passed.`);
  process.exit(0);
})();
