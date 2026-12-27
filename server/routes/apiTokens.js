// Settings, Integrations: the signed-in owner manages API tokens here. Mounted
// behind requireAuth, and tokenGate refuses any bearer token on these paths,
// so a token can never mint or revoke tokens.
const express = require('express');
const { getDb } = require('../db');
const { SCOPES, listTokens, createToken, revokeToken } = require('../services/apiTokens');

const router = express.Router();

// GET /api/api-tokens — every token (active first), never the secret
router.get('/', (req, res) => {
  res.json({ tokens: listTokens(getDb()), scopes: SCOPES });
});

// POST /api/api-tokens — { name, scopes: [] }. The token is in this response
// and nowhere else, ever.
router.post('/', (req, res) => {
  try {
    const { token, record } = createToken(getDb(), req.body || {});
    res.status(201).json({ token, record });
  } catch (e) {
    if (e.status === 400) return res.status(400).json({ error: e.message });
    throw e;
  }
});

// DELETE /api/api-tokens/:id — revoke. The row stays so the list shows when
// it was revoked and last used.
router.delete('/:id', (req, res) => {
  const record = revokeToken(getDb(), Number(req.params.id));
  if (!record) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true, record });
});

module.exports = router;
