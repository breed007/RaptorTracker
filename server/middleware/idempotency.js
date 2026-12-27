/**
 * Idempotency-Key support for POST /api/*.
 *
 * The phone queues entries made without a signal and sends them later, maybe
 * twice (two tabs, a retry after a dropped response). Each queued entry
 * carries a UUID in the Idempotency-Key header. The first request with a key
 * runs normally and a successful response is stored; a later request with the same key
 * on the same route gets the stored response back without running the route
 * again, so a replay never adds a second row.
 *
 * Keys are scoped to the signed-in owner, not the session: a replay after the
 * owner signs in again (sessions last 7 days) has a new session but must still
 * match. Requests without the header are untouched.
 */
const { getDb } = require('../db');

const KEEP_DAYS = 7;
// A request still marked in flight after this long died with the process.
const STALE_PENDING_MS = 2 * 60 * 1000;
const MAX_KEY_LENGTH = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

function ensureTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key TEXT NOT NULL,
      scope TEXT NOT NULL,
      method TEXT NOT NULL,
      route TEXT NOT NULL,
      status INTEGER,
      response_body TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (key, scope, method, route)
    );
    CREATE INDEX IF NOT EXISTS idx_idempotency_keys_created ON idempotency_keys(created_at);
  `);
  prune(db);
}

function prune(db) {
  db.prepare(`DELETE FROM idempotency_keys WHERE created_at < datetime('now', ?)`).run(`-${KEEP_DAYS} days`);
}

function idempotency() {
  let lastPrune = Date.now();

  return function idempotencyMiddleware(req, res, next) {
    if (req.method !== 'POST') return next();
    const key = req.get('Idempotency-Key');
    if (!key) return next();
    if (key.length > MAX_KEY_LENGTH) {
      return res.status(400).json({ error: 'Idempotency-Key is too long.' });
    }

    const db = getDb();
    if (Date.now() - lastPrune > DAY_MS) { lastPrune = Date.now(); prune(db); }

    const scope = (req.session && req.session.username) || 'owner';
    const route = req.baseUrl + req.path;
    const id = [key, scope, req.method, route];

    // better-sqlite3 is synchronous, so the check and the claim below happen
    // without another request getting in between.
    db.prepare(`DELETE FROM idempotency_keys
      WHERE key = ? AND scope = ? AND method = ? AND route = ? AND status IS NULL
        AND created_at < datetime('now', ?)`).run(...id, `-${Math.round(STALE_PENDING_MS / 1000)} seconds`);
    const claimed = db.prepare(`INSERT OR IGNORE INTO idempotency_keys (key, scope, method, route)
      VALUES (?, ?, ?, ?)`).run(...id).changes === 1;

    if (!claimed) {
      const seen = db.prepare(`SELECT status, response_body FROM idempotency_keys
        WHERE key = ? AND scope = ? AND method = ? AND route = ?`).get(...id);
      if (!seen || seen.status == null) {
        return res.status(409).json({ error: 'This entry is already being saved. Try again in a moment.' });
      }
      res.set('Idempotent-Replayed', 'true');
      let body = null;
      try { body = seen.response_body ? JSON.parse(seen.response_body) : null; } catch (_) { /* stored as text */ }
      return body === null ? res.status(seen.status).end() : res.status(seen.status).json(body);
    }

    // Keep what the route answers. Every API route answers in JSON.
    let captured;
    const json = res.json.bind(res);
    res.json = (body) => { captured = body; return json(body); };

    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      try {
        // Only a success is worth replaying. A refusal, a server error, or a
        // dropped connection wrote nothing, so release the key and let the
        // next attempt (say, a retry after the owner fixes something) run.
        if (!res.writableFinished || res.statusCode < 200 || res.statusCode >= 300 || captured === undefined) {
          db.prepare(`DELETE FROM idempotency_keys WHERE key = ? AND scope = ? AND method = ? AND route = ?`).run(...id);
        } else {
          db.prepare(`UPDATE idempotency_keys SET status = ?, response_body = ?
            WHERE key = ? AND scope = ? AND method = ? AND route = ?`)
            .run(res.statusCode, JSON.stringify(captured), ...id);
        }
      } catch (e) {
        console.error('[idempotency] could not record a response:', e.message);
      }
    };
    res.on('finish', settle);
    res.on('close', settle);
    next();
  };
}

module.exports = { idempotency, ensureTable, prune };
