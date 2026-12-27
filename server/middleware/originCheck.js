// SameSite=Lax keeps the session cookie off cross-site requests, but "site"
// means the registrable domain: another app on a sibling subdomain (common on
// a homelab, e.g. photos.home.example and raptor.home.example) counts as the
// same site and gets the cookie. Every browser sends Origin on a cross-origin
// state-changing request, so a request that carries the session cookie and an
// Origin naming another host is refused. Requests without Origin (curl,
// scripts, Home Assistant with a token) pass: they can't ride on someone's
// browser session.

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function expectedHost(req) {
  // Behind a trusted proxy the browser's host arrives in X-Forwarded-Host
  // (when the proxy sets it); otherwise Host is what the browser asked for.
  const trust = req.app.get('trust proxy fn');
  const forwarded = trust && trust(req.socket.remoteAddress, 0) && req.get('X-Forwarded-Host');
  const raw = (forwarded ? forwarded.split(',')[0] : req.get('Host')) || '';
  return hostnameOf(raw.trim());
}

// Hostname only: nginx's `proxy_set_header Host $host` drops the port, so a
// site served on :8443 would otherwise never match its own Origin.
function hostnameOf(host) {
  try { return new URL(`http://${host}`).hostname.toLowerCase(); } catch { return ''; }
}

function originCheck({ cookieName = 'connect.sid' } = {}) {
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const origin = req.get('Origin');
    if (!origin) return next();
    const cookies = req.get('Cookie') || '';
    if (!cookies.split(';').some(c => c.trim().startsWith(`${cookieName}=`))) return next();

    let originHost = '';
    try { originHost = new URL(origin).hostname.toLowerCase(); } catch { /* "null" or garbage */ }
    if (originHost && originHost === expectedHost(req)) return next();
    console.warn(`[security] refused ${req.method} ${req.originalUrl} from origin ${origin}`);
    res.status(403).json({ error: 'This request came from another site and was refused.' });
  };
}

module.exports = { originCheck };
