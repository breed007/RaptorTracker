require('dotenv').config();
const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');

// Auto-initialize database on first run (creates tables + seeds vehicles)
const DATA_DIR_EARLY = process.env.DATA_DIR || './data';
const DB_PATH_EARLY = path.join(DATA_DIR_EARLY, 'raptortracker.db');
if (!fs.existsSync(DB_PATH_EARLY)) {
  console.log('First run detected — initializing database…');
  require('./server/db/init.js');
}

const { requireAuth, login, logout, me, changePassword, usingBootstrapPassword } = require('./server/middleware/auth');
const { productionProblems } = require('./server/config');
const { getDb } = require('./server/db');
const APP_VERSION = require('./package.json').version;
const rateLimit = require('express-rate-limit');
const { serveUploads } = require('./server/services/uploads');
const { SqliteSessionStore } = require('./server/services/sessionStore');
const { securityHeaders } = require('./server/middleware/securityHeaders');
const { idempotency } = require('./server/middleware/idempotency');
const { unitsGuard } = require('./server/middleware/unitsGuard');
const { originCheck } = require('./server/middleware/originCheck');
const vehiclesRouter = require('./server/routes/vehicles');
const userVehiclesRouter = require('./server/routes/userVehicles');
const modsRouter = require('./server/routes/mods');
const maintenanceRouter = require('./server/routes/maintenance');
const uploadRouter = require('./server/routes/upload');
const summaryRouter = require('./server/routes/summary');
const exportRouter = require('./server/routes/export');
const vinRouter        = require('./server/routes/vin');
const modTransferRouter = require('./server/routes/modTransfer');
const vehicleTransferRouter = require('./server/routes/vehicleTransfer');
const { router: intervalsRouter } = require('./server/routes/intervals');
const wishlistRouter = require('./server/routes/wishlist');
const fuelRouter = require('./server/routes/fuel');
const warrantyRouter = require('./server/routes/warranty');
const tcoRouter = require('./server/routes/tco');
const notificationsRouter = require('./server/routes/notifications');
const tiresRouter = require('./server/routes/tires');
const recallsRouter = require('./server/routes/recalls');
const backupRouter = require('./server/routes/backup');
const searchRouter = require('./server/routes/search');
const importRouter = require('./server/routes/import');
const auxCapacityRouter = require('./server/routes/auxCapacity');
const forecastRouter = require('./server/routes/forecast');
const budgetRouter = require('./server/routes/budget');
const documentsRouter = require('./server/routes/documents');
const specsRouter = require('./server/routes/specs');
const overviewRouter = require('./server/routes/overview');
const outingsRouter = require('./server/routes/outings');
const shareRouter = require('./server/routes/share');
const storageRouter = require('./server/routes/storage');
const settingsRouter = require('./server/routes/settings');
const trashRouter = require('./server/routes/trash');
const sampleRouter = require('./server/routes/sample');
const logbookRouter = require('./server/routes/logbook');
const mileageRouter = require('./server/routes/mileage');
const analyticsRouter = require('./server/routes/analytics');
const haRouter = require('./server/routes/ha');
const apiTokensRouter = require('./server/routes/apiTokens');
const { tokenGate } = require('./server/middleware/apiToken');
const scheduler = require('./server/scheduler');

const DATA_DIR = process.env.DATA_DIR || './data';
const UPLOAD_DIR = process.env.UPLOAD_DIR || './data/uploads';
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const app = express();
const PORT = process.env.PORT || 3000;

// Refuse to start in production on a configuration that would boot fine but
// leave the install open: a missing or placeholder session secret, or a
// placeholder admin password while it is still the one that signs people in.
const IS_PROD = process.env.NODE_ENV === 'production';
if (IS_PROD) {
  const problems = productionProblems(process.env, { usingBootstrapPassword: usingBootstrapPassword() });
  if (problems.length) {
    console.error('FATAL: refusing to start in production:\n');
    for (const p of problems) console.error(`  - ${p}\n`);
    process.exit(1);
  }
}
const SESSION_SECRET = process.env.SESSION_SECRET || 'raptortracker-dev-insecure-secret';

// install.sh puts the app behind nginx, so req.ip is the proxy unless we say
// otherwise — and without this every visitor shares one rate-limit bucket,
// meaning one attacker could lock the owner out. Default to one proxy hop.
app.set('trust proxy', process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY : 1);

app.disable('x-powered-by');
app.use(securityHeaders({ https: process.env.COOKIE_SECURE === 'true' }));
app.use(originCheck());
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

app.use(session({
  secret: SESSION_SECRET,
  store: new SqliteSessionStore({ dataDir: DATA_DIR_EARLY }),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    // Set COOKIE_SECURE=true when serving over HTTPS so the cookie isn't sent in cleartext
    secure: process.env.COOKIE_SECURE === 'true',
    maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days
  }
}));


// A single shared password with no throttle is brute-forceable, and the
// install docs walk people through exposing this to the internet. Disabled
// under test so the suite can drive login freely.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  skip: () => process.env.NODE_ENV === 'test' && process.env.RATE_LIMIT_IN_TEST !== 'true',
  message: { error: 'Too many sign-in attempts. Try again in 15 minutes.' },
});

// The limiter above is keyed on the visitor's address, which comes from
// X-Forwarded-For when TRUST_PROXY is set. With no proxy in front (a plain
// Docker install), anyone can forge that header and get a fresh bucket per
// guess. This backstop counts failures from every address together, so a
// forged header buys at most 50 guesses an hour. It can lock the owner out
// for the rest of the hour during an attack, which beats a guessed password.
const GLOBAL_LOGIN_FAILURES = 50;
let lastGlobalLockoutLog = 0;
const globalLoginLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: GLOBAL_LOGIN_FAILURES,
  keyGenerator: () => 'all-addresses',
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  skip: () => process.env.NODE_ENV === 'test' && process.env.RATE_LIMIT_IN_TEST !== 'true',
  handler: (req, res, next, options) => {
    // Once per window, not once per refused attempt.
    if (Date.now() - lastGlobalLockoutLog > options.windowMs) {
      lastGlobalLockoutLog = Date.now();
      console.warn(`[security] ${GLOBAL_LOGIN_FAILURES} failed sign-ins within an hour from all addresses; sign-in is paused until the window resets`);
    }
    res.status(options.statusCode).json({ error: 'Too many failed sign-in attempts. Sign-in is paused for up to an hour.' });
  },
});

// Liveness for Docker HEALTHCHECK and uptime monitors. Unauthenticated, so it
// reports only what the login page already shows: that the app is up and its
// version. A database that can't answer a trivial query fails the check.
app.get('/api/health', (req, res) => {
  try {
    getDb().prepare('SELECT 1').get();
    res.json({ status: 'ok', version: APP_VERSION });
  } catch (e) {
    res.status(503).json({ status: 'error', version: APP_VERSION });
  }
});

// Home Assistant and other machines with an API token. A bearer token can
// reach only the routes in middleware/apiToken.js; tokenGate refuses it
// everywhere else, and it never counts as a signed-in session.
app.use(tokenGate);
app.use('/api', haRouter);

// Auth endpoints (no requireAuth guard)
app.post('/api/auth/login', loginLimiter, globalLoginLimiter, login);
app.post('/api/auth/logout', logout);
app.get('/api/auth/me', me);
app.post('/api/auth/password', requireAuth, changePassword);

// Uploaded files include registration and insurance scans, so they sit behind
// the same login as the API. Only allow-listed file types are ever served.
app.use('/uploads', requireAuth, serveUploads(UPLOAD_DIR));

// All other API routes require auth
app.use('/api', requireAuth);
// Entries queued on a phone without a signal are replayed with an
// Idempotency-Key, so a second send returns the first answer instead of a
// duplicate row.
app.use('/api', unitsGuard());
app.use('/api', idempotency());
app.use('/api/vehicles', vehiclesRouter);
app.use('/api/user-vehicles', userVehiclesRouter);
app.use('/api/mods', modsRouter);
app.use('/api/maintenance', maintenanceRouter);
app.use('/api/upload', uploadRouter);
app.use('/api/summary', summaryRouter);
app.use('/api/export', exportRouter);
app.use('/api/vin',    vinRouter);
app.use('/api/mods',  modTransferRouter);
app.use('/api/user-vehicles', vehicleTransferRouter);
app.use('/api/intervals', intervalsRouter);
app.use('/api/wishlist', wishlistRouter);
app.use('/api/fuel', fuelRouter);
app.use('/api/warranty', warrantyRouter);
app.use('/api/tco', tcoRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/tires', tiresRouter);
app.use('/api/recalls', recallsRouter);
app.use('/api/backup', backupRouter);
app.use('/api/search', searchRouter);
app.use('/api/import', importRouter);
app.use('/api/aux-capacity', auxCapacityRouter);
app.use('/api/forecast', forecastRouter);
app.use('/api/budget', budgetRouter);
app.use('/api/documents', documentsRouter);
app.use('/api/specs', specsRouter);
app.use('/api/overview', overviewRouter);
app.use('/api/outings', outingsRouter);
app.use('/api/share', shareRouter);
app.use('/api/storage', storageRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/trash', trashRouter);
app.use('/api/sample', sampleRouter);
app.use('/api/logbook', logbookRouter);
app.use('/api/mileage', mileageRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/api-tokens', apiTokensRouter);

// An unknown API path is a 404 in JSON — not the app's HTML page with a 200,
// which the client would try to parse as data.
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// Serve React frontend in production
const DIST_DIR = path.join(__dirname, 'dist');
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

// Last-resort error handler. Anything a route didn't handle lands here as a
// JSON 500 with the detail in the server log, instead of Express's default
// HTML page (which includes a stack trace outside production).
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(`[error] ${req.method} ${req.originalUrl}:`, err.stack || err);
  const message = status >= 500 ? 'Something went wrong on the server. The details are in the server log.' : err.message;
  res.status(status).json({ error: message });
});

// Only bind a port when run directly. Requiring this file (integration tests)
// gets the configured app without a listening socket or a live cron scheduler.
if (require.main === module) {
  // Log, don't crash silently, on a promise nobody awaited. PM2 or Docker
  // restarts the process on a real crash; this keeps the reason in the log.
  process.on('unhandledRejection', (reason) => {
    console.error('[error] unhandled promise rejection:', reason && reason.stack ? reason.stack : reason);
  });

  app.listen(PORT, () => {
    console.log(`RaptorTracker running on http://localhost:${PORT}`);
    try {
      if (usingBootstrapPassword()) {
        console.warn('WARNING: still signing in with the password from .env.');
        console.warn('         Set a real one under Settings -> Account; .env is then ignored.');
      }
    } catch (_) { /* database not ready yet — the app will say so on first login */ }
    scheduler.start();
  });
}

module.exports = app;
