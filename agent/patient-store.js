const fs = require('fs');
const path = require('path');

const PATIENTS_DIR = path.join(__dirname, '..', 'data', 'patients');

function ensureDir() {
  if (!fs.existsSync(PATIENTS_DIR)) {
    fs.mkdirSync(PATIENTS_DIR, { recursive: true });
  }
}

function getFilePath(clientId) {
  return path.join(PATIENTS_DIR, `${clientId}.json`);
}

function loadPatient(clientId) {
  const filePath = getFilePath(clientId);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function savePatient(clientId, data) {
  ensureDir();
  const existing = loadPatient(clientId) || {};
  const merged = {
    clientId,
    profile: { ...(existing.profile || {}), ...(data.profile || {}) },
    consultationCount: (existing.consultationCount || 0) + (data.incrementCount ? 1 : 0),
    lastConsultation: data.lastConsultation || existing.lastConsultation || null,
    knownConditions: [...new Set(existing.knownConditions || []), ...(data.knownConditions || [])],
    createdAt: existing.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  fs.writeFileSync(getFilePath(clientId), JSON.stringify(merged, null, 2), 'utf8');
}

function listPatients() {
  ensureDir();
  return fs.readdirSync(PATIENTS_DIR)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      try {
        return JSON.parse(fs.readFileSync(path.join(PATIENTS_DIR, f), 'utf8'));
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

module.exports = { loadPatient, savePatient, listPatients };
