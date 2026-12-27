// Routes an API token can reach. Mounted at /api ahead of the session check;
// middleware/apiToken.js keeps tokens away from everything else.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { getDb } = require('../db');
const { requireApiToken } = require('../middleware/apiToken');
const { ingestOdometer, haSummary } = require('../services/ingest');

const router = express.Router();

// Its own budget, apart from the sign-in limiter: a sensor that reports every
// few seconds can't crowd out anything else, and a guessing script gets
// nowhere fast. Home Assistant needs a few requests a minute at most.
const tokenLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test' && process.env.RATE_LIMIT_IN_TEST !== 'true',
  message: { error: 'Too many requests with this API token. Slow down to one a second or less.' },
});

const send = (res, fn) => {
  try {
    const out = fn();
    res.status(out.status || 200).json(out.body ?? out);
  } catch (e) {
    if (e.status && e.status < 500) return res.status(e.status).json({ error: e.message });
    throw e;
  }
};

// POST /api/ingest/odometer — { vehicle?, odometer, unit?, fuel_level?, source?, at? }
router.post('/ingest/odometer', tokenLimiter, requireApiToken('readings:write'), (req, res) => {
  send(res, () => ingestOdometer(getDb(), req.body || {}));
});

// GET /api/ha/summary?vehicle=<id, nickname, or VIN>
router.get('/ha/summary', tokenLimiter, requireApiToken('status:read'), (req, res) => {
  send(res, () => haSummary(getDb(), req.query.vehicle));
});

module.exports = router;
