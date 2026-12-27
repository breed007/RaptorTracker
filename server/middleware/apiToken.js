/**
 * Bearer-token access for machines (Home Assistant and the like).
 *
 * Two pieces:
 *
 * - tokenGate runs ahead of everything else. A request that carries a bearer
 *   token may only go to a route in TOKEN_ROUTES; anywhere else it is refused
 *   outright, even if it also carries a signed-in session cookie. Settings,
 *   backups, off-box copies, notifications, and uploads are never reachable
 *   with a token: some of them make the server call addresses the caller
 *   picks.
 * - requireApiToken(scope) guards each of those routes: the token must exist,
 *   be unrevoked, and carry the scope. It sets req.apiToken and never touches
 *   the session.
 */
const { getDb } = require('../db');
const { findActiveToken, touchToken } = require('../services/apiTokens');

// The complete list of what a token can reach. Adding a line here is a
// security decision; test/ha.js checks that nothing else answers a token.
const TOKEN_ROUTES = {
  'POST /api/ingest/odometer': 'readings:write',
  'GET /api/ha/summary': 'status:read',
};

// Express matches routes case-insensitively and ignores a trailing slash, so
// compare the same way.
const routeKey = (req) => `${req.method} ${req.path.replace(/\/+$/, '').toLowerCase()}`;

// The token from "Authorization: Bearer <token>"; '' for a malformed bearer
// header; null when there is no bearer header at all.
function bearerToken(req) {
  const h = req.get('authorization');
  if (!h) return null;
  const m = /^\s*bearer(?:\s+(\S*))?\s*$/i.exec(h);
  if (!m) return /^\s*bearer\b/i.test(h) ? '' : null;
  return m[1] || '';
}

function tokenGate(req, res, next) {
  if (bearerToken(req) === null) return next();
  if (Object.hasOwn(TOKEN_ROUTES, routeKey(req))) return next();
  res.status(403).json({ error: 'API tokens can only send readings and read the summary. Sign in to use the rest of the app.' });
}

function requireApiToken(scope) {
  return (req, res, next) => {
    const token = bearerToken(req);
    if (!token) {
      res.set('WWW-Authenticate', 'Bearer');
      return res.status(401).json({ error: 'This endpoint needs an API token: send "Authorization: Bearer <token>". Create one under Settings, Integrations.' });
    }
    const db = getDb();
    const row = findActiveToken(db, token);
    if (!row) {
      res.set('WWW-Authenticate', 'Bearer error="invalid_token"');
      return res.status(401).json({ error: 'That API token is not valid or has been revoked.' });
    }
    if (!row.scopes.includes(scope)) {
      return res.status(403).json({ error: `This token doesn't have the "${scope}" permission.` });
    }
    touchToken(db, row.id);
    req.apiToken = { id: row.id, name: row.name, scopes: row.scopes };
    next();
  };
}

module.exports = { tokenGate, requireApiToken, bearerToken, TOKEN_ROUTES };
