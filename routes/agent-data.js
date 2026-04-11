const express = require('express');
const { resolveClientData } = require('../agent/loop');

const router = express.Router();

// POST /api/agent/:sessionId/data - Client sends data (e.g., GPS coordinates)
router.post('/', (req, res) => {
  const { toolId, type, ...data } = req.body;

  if (!toolId) {
    return res.status(400).json({ error: 'toolId is required' });
  }

  // Resolve the pending promise in the agent loop
  resolveClientData(toolId, data);

  res.json({ ok: true });
});

module.exports = router;
