/**
 * SSE stream helpers for agent events
 * Phase 1 Architecture: Added state_change, planning, reasoning, confidence_score events
 */

function createAgentStream(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*'
  });
}

function sendEvent(res, data) {
  if (!res.writableEnded) {
    res.write('data: ' + JSON.stringify(data) + '\n\n');
  }
}

function sendDone(res) {
  if (!res.writableEnded) {
    res.write('data: [DONE]\n\n');
    res.end();
  }
}

function sendError(res, error) {
  if (!res.writableEnded) {
    sendEvent(res, { type: 'error', error: error.message || String(error) });
    sendDone(res);
  }
}

// Claude API streaming helpers (pass-through)
function sendStreamStart(res, data) {
  sendEvent(res, data);
}

function sendStreamChunk(res, chunk) {
  sendEvent(res, chunk);
}

function endStream(res) {
  sendDone(res);
}

// Phase 1 additions: State machine events
function sendStateChange(res, from, to) {
  sendEvent(res, { type: 'state_change', from, to, timestamp: new Date().toISOString() });
}

function sendPlanning(res, plan) {
  sendEvent(res, { type: 'planning', plan, timestamp: new Date().toISOString() });
}

function sendReasoning(res, synthesis) {
  sendEvent(res, { type: 'reasoning', synthesis, timestamp: new Date().toISOString() });
}

function sendConfidenceScore(res, score, reasoning, factors) {
  sendEvent(res, { type: 'confidence_score', score, reasoning, factors, timestamp: new Date().toISOString() });
}

function sendSafetyEscalation(res, pattern, message) {
  sendEvent(res, { type: 'safety_escalation', pattern, message, timestamp: new Date().toISOString() });
}

function sendRAGContext(res, chunks) {
  sendEvent(res, { type: 'rag_context', chunks: chunks.map(c => ({ id: c.id, score: c.score, keywords: c.keywords })), timestamp: new Date().toISOString() });
}

module.exports = {
  createAgentStream,
  sendEvent,
  sendDone,
  sendError,
  sendStreamStart,
  sendStreamChunk,
  endStream,
  // Phase 1 additions
  sendStateChange,
  sendPlanning,
  sendReasoning,
  sendConfidenceScore,
  sendSafetyEscalation,
  sendRAGContext
};
