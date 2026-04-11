const express = require('express');
const { load, remove, listSessions } = require('../agent/session-store');

const router = express.Router();

// GET /api/agent/:sessionId - Get session info
router.get('/', (req, res) => {
  const sessionId = req.params.sessionId || req.query.sessionId;
  if (!sessionId) {
    return res.status(400).json({ error: 'sessionId is required' });
  }

  const session = load(sessionId);
  if (!session) {
    return res.status(404).json({ error: 'Session not found' });
  }

  // Return safe subset (no full message history by default)
  res.json({
    sessionId: session.sessionId,
    status: session.status,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    stepCount: session.stepCount,
    totalTokens: session.totalTokens,
    workingMemory: {
      symptoms: session.workingMemory?.symptoms,
      phase: session.workingMemory?.phase,
      toolsUsed: session.workingMemory?.toolsUsed
    },
    messageCount: session.messages?.length || 0
  });
});

// DELETE /api/agent/:sessionId - Delete session
router.delete('/', (req, res) => {
  const sessionId = req.params.sessionId || req.query.sessionId;
  if (!sessionId) {
    return res.status(400).json({ error: 'sessionId is required' });
  }

  remove(sessionId);
  res.json({ ok: true });
});

// GET /api/agent/sessions - List all sessions
router.get('/sessions', (req, res) => {
  const sessions = listSessions().map(s => ({
    sessionId: s.sessionId,
    status: s.status,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    stepCount: s.stepCount,
    messageCount: s.messages?.length || 0
  }));
  res.json(sessions);
});

module.exports = router;
