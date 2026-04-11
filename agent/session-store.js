const fs = require('fs');
const path = require('path');

const SESSIONS_DIR = path.join(__dirname, '..', 'data', 'sessions');

function ensureDir() {
  if (!fs.existsSync(SESSIONS_DIR)) {
    fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  }
}

function getFilePath(sessionId) {
  return path.join(SESSIONS_DIR, `${sessionId}.json`);
}

function save(agentState) {
  ensureDir();
  const data = {
    sessionId: agentState.sessionId,
    clientId: agentState.clientId,
    status: agentState.status,
    createdAt: agentState.createdAt,
    updatedAt: new Date().toISOString(),
    messages: agentState.messages,
    workingMemory: {
      ...agentState.workingMemory,
      toolsUsed: Array.isArray(agentState.workingMemory.toolsUsed)
        ? agentState.workingMemory.toolsUsed
        : [...(agentState.workingMemory.toolsUsed || [])]
    },
    currentTask: agentState.currentTask,
    stepCount: agentState.stepCount,
    totalTokens: agentState.totalTokens,
    config: agentState.config
  };
  fs.writeFileSync(getFilePath(agentState.sessionId), JSON.stringify(data, null, 2), 'utf8');
}

function load(sessionId) {
  const filePath = getFilePath(sessionId);
  if (!fs.existsSync(filePath)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    // Restore Set for toolsUsed
    if (data.workingMemory && Array.isArray(data.workingMemory.toolsUsed)) {
      data.workingMemory.toolsUsed = new Set(data.workingMemory.toolsUsed);
    }
    return data;
  } catch {
    return null;
  }
}

function remove(sessionId) {
  const filePath = getFilePath(sessionId);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}

function listSessions() {
  ensureDir();
  return fs.readdirSync(SESSIONS_DIR)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      try {
        return JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, f), 'utf8'));
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

module.exports = { save, load, remove, listSessions };
