/**
 * API tokens for machines that call in, such as Home Assistant.
 *
 * A token is shown once, when it is created; only its SHA-256 hash is stored.
 * Each token carries scopes, and a token can reach only the few routes its
 * scopes allow (see middleware/apiToken.js). It never signs anyone in.
 */
const crypto = require('crypto');

// Everything a token can be allowed to do. Keep this short on purpose: each
// entry is a route a stolen token could reach.
const SCOPES = {
  'readings:write': 'Send odometer and fuel level readings',
  'status:read': 'Read the maintenance summary',
};

// "rt_" makes a leaked token easy to recognize (and to search for in logs or
// a public repo); 32 random bytes is 256 bits.
const PREFIX = 'rt_';
const TOKEN_RE = /^rt_[A-Za-z0-9_-]{43}$/;

const NAME_MAX = 60;

function ensureTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS api_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      hint TEXT NOT NULL DEFAULT '',
      scopes TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT,
      revoked_at TEXT
    );
  `);
}

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

function parseScopes(text) {
  try {
    const list = JSON.parse(text || '[]');
    return Array.isArray(list) ? list.filter(s => Object.hasOwn(SCOPES, s)) : [];
  } catch (_) { return []; }
}

// What the Settings page sees: never the hash.
function publicRow(row) {
  return {
    id: row.id,
    name: row.name,
    hint: row.hint,
    scopes: parseScopes(row.scopes),
    created_at: row.created_at,
    last_used_at: row.last_used_at,
    revoked_at: row.revoked_at,
    active: !row.revoked_at,
  };
}

function listTokens(db) {
  return db.prepare('SELECT * FROM api_tokens ORDER BY revoked_at IS NOT NULL, created_at DESC, id DESC').all().map(publicRow);
}

/**
 * Create a token. Returns { token, record }; `token` is the only time the
 * secret exists outside the caller's copy. Throws with `status = 400` on bad
 * input.
 */
function createToken(db, { name, scopes } = {}) {
  const cleanName = String(name || '').trim().slice(0, NAME_MAX);
  if (!cleanName) throw Object.assign(new Error('Give the token a name, such as "Home Assistant".'), { status: 400 });
  const wanted = Array.isArray(scopes) ? [...new Set(scopes)] : [];
  const unknown = wanted.filter(s => !Object.hasOwn(SCOPES, s));
  if (unknown.length) throw Object.assign(new Error(`Unknown scope: ${unknown.join(', ')}`), { status: 400 });
  if (!wanted.length) throw Object.assign(new Error('Pick at least one permission.'), { status: 400 });

  const token = PREFIX + crypto.randomBytes(32).toString('base64url');
  const r = db.prepare('INSERT INTO api_tokens (name, token_hash, hint, scopes) VALUES (?, ?, ?, ?)')
    .run(cleanName, hashToken(token), token.slice(-4), JSON.stringify(wanted));
  return { token, record: publicRow(db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(r.lastInsertRowid)) };
}

/** Revoke a token. Returns the updated record, or null when there is none. */
function revokeToken(db, id) {
  const row = db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id);
  if (!row) return null;
  if (!row.revoked_at) db.prepare("UPDATE api_tokens SET revoked_at = datetime('now') WHERE id = ?").run(row.id);
  return publicRow(db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(row.id));
}

/**
 * The active token matching `presented`, or null. Compares hashes with
 * timingSafeEqual against every active token, so the time taken says nothing
 * about how close a guess was.
 */
function findActiveToken(db, presented) {
  if (typeof presented !== 'string' || !TOKEN_RE.test(presented)) return null;
  const want = Buffer.from(hashToken(presented), 'hex');
  let match = null;
  for (const row of db.prepare('SELECT * FROM api_tokens WHERE revoked_at IS NULL').all()) {
    const have = Buffer.from(row.token_hash, 'hex');
    if (have.length === want.length && crypto.timingSafeEqual(have, want) && !match) match = row;
  }
  return match ? { ...match, scopes: parseScopes(match.scopes) } : null;
}

function touchToken(db, id) {
  db.prepare("UPDATE api_tokens SET last_used_at = datetime('now') WHERE id = ?").run(id);
}

// A restore puts back the backup's database, api_tokens included. Tokens are
// credentials rather than records, so the install's own tokens carry over:
// read them before the swap, merge them in after. A token revoked in either
// copy stays revoked (a restore must never bring a revoked token back), tokens
// made since the backup keep working, and tokens only the backup has (a move
// to a new machine) are kept.
function snapshotTokens(db) {
  try {
    return db.prepare('SELECT name, token_hash, hint, scopes, created_at, last_used_at, revoked_at FROM api_tokens').all();
  } catch (_) {
    return []; // a database from before 1.1 has no tokens
  }
}

function mergeTokens(db, rows) {
  if (!rows.length) return;
  ensureTable(db);
  const find = db.prepare('SELECT id, last_used_at, revoked_at FROM api_tokens WHERE token_hash = ?');
  const update = db.prepare('UPDATE api_tokens SET revoked_at = ?, last_used_at = ? WHERE id = ?');
  const insert = db.prepare(`INSERT INTO api_tokens (name, token_hash, hint, scopes, created_at, last_used_at, revoked_at)
    VALUES (@name, @token_hash, @hint, @scopes, @created_at, @last_used_at, @revoked_at)`);
  const later = (a, b) => (!a ? b : !b ? a : a > b ? a : b);
  const earlier = (a, b) => (!a ? b : !b ? a : a < b ? a : b);
  db.transaction(() => {
    for (const row of rows) {
      const have = find.get(row.token_hash);
      if (have) update.run(earlier(have.revoked_at, row.revoked_at), later(have.last_used_at, row.last_used_at), have.id);
      else insert.run(row);
    }
  })();
}

module.exports = { SCOPES, ensureTable, listTokens, createToken, revokeToken, findActiveToken, touchToken, hashToken, snapshotTokens, mergeTokens };
