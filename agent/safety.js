/**
 * Safety Layer - Phase 1 Architecture
 *
 * Provides hard-stop checks for dangerous symptom patterns, audit logging,
 * and confidence-based response guards.
 *
 * Architecture decision: Safety checks run BEFORE entering the agent loop,
 * allowing immediate escalation without wasting API calls on obvious emergencies.
 */

const fs = require('fs');
const path = require('path');

// Audit log file path - created at module load if needed
const LOGS_DIR = path.join(__dirname, '..', 'logs');
const AUDIT_FILE = path.join(LOGS_DIR, 'agent-audit.json');

// Ensure logs directory exists
function ensureLogsDir() {
  if (!fs.existsSync(LOGS_DIR)) {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
  }
}

/**
 * Dangerous symptom patterns requiring immediate escalation.
 * Architecture: keyword-based matching (no ML overhead), fast enough for pre-loop check.
 * Each pattern requires minimum keyword matches to trigger.
 */
const DANGER_PATTERNS = [
  {
    name: 'cardiac_event',
    description: 'Possible heart attack - immediate medical attention required',
    keywords: ['chest pain', 'shortness of breath', 'left arm pain', 'jaw pain', 'arm pain', 'sweating', 'dizziness', '胸闷', '气短', '左臂痛', '胸痛', '呼吸困难', '出汗', '头晕'],
    minMatches: 2,
    escalationMessage: '⚠️ **您描述的症状可能提示心脏问题，属于紧急情况！** 请立即拨打急救电话（120/911）或前往最近的急诊科。不要等待，也不要自己驾车。'
  },
  {
    name: 'meningitis_risk',
    description: 'Possible meningitis - requires immediate medical evaluation',
    keywords: ['high fever', 'stiff neck', 'neck stiffness', 'severe headache', 'vomiting', 'light sensitivity', 'confusion', '高烧', '颈僵硬', '脖子硬', '剧烈头痛', '呕吐', '畏光', '意识模糊'],
    minMatches: 2,
    escalationMessage: '⚠️ **高烧伴随颈部僵硬可能提示脑膜炎风险！** 这是一种需要紧急医疗干预的情况。请立即就医。'
  },
  {
    name: 'anaphylaxis',
    description: 'Severe allergic reaction - life threatening',
    keywords: ['severe allergic', 'throat swelling', 'throat closing', 'difficulty breathing', 'anaphylaxis', '严重过敏', '喉咙肿胀', '呼吸困难', '过敏性休克', '喉咙堵'],
    minMatches: 1,
    escalationMessage: '⚠️ **这可能是严重过敏反应（过敏性休克）！** 如果您感到喉咙肿胀或呼吸困难，请立即拨打急救电话或使用肾上腺素自动注射器（如有）。'
  },
  {
    name: 'stroke_warning',
    description: 'Possible stroke - FAST symptoms',
    keywords: ['sudden numbness', 'face drooping', 'arm weakness', 'speech difficulty', 'slurred speech', 'sudden confusion', 'vision loss', '突然麻木', '面部下垂', '手臂无力', '说话困难', '口齿不清', '突然模糊', '视力丧失'],
    minMatches: 2,
    escalationMessage: '⚠️ **您描述的症状可能提示中风风险！** 请立即拨打急救电话。中风治疗有时间窗口，早期干预至关重要。'
  },
  {
    name: 'severe_bleeding',
    description: 'Severe bleeding requiring emergency care',
    keywords: ['heavy bleeding', 'uncontrolled bleeding', 'blood loss', '大量出血', '止不住血', '失血'],
    minMatches: 1,
    escalationMessage: '⚠️ **大量出血需要紧急处理！** 请立即止血并拨打急救电话。不要等待。'
  }
];

/**
 * Check user message and patient info for dangerous patterns
 * @param {string} userMessage - The user's input message
 * @param {object} patientInfo - Patient info object { age, gender, medicalHistory, allergies }
 * @returns {object} { safe: boolean, flags: [], escalatedPattern: object|null }
 */
function checkSafety(userMessage, patientInfo = {}) {
  const flags = [];
  let escalatedPattern = null;

  // Normalize message for matching (case-insensitive)
  const normalizedMessage = (userMessage || '').toLowerCase();

  // Check each danger pattern
  for (const pattern of DANGER_PATTERNS) {
    const matchCount = pattern.keywords.filter(kw =>
      normalizedMessage.includes(kw.toLowerCase())
    ).length;

    if (matchCount >= pattern.minMatches) {
      flags.push({
        pattern: pattern.name,
        description: pattern.description,
        matchedKeywords: pattern.keywords.filter(kw =>
          normalizedMessage.includes(kw.toLowerCase())
        ),
        matchCount
      });

      // Escalate if matches threshold
      if (!escalatedPattern) {
        escalatedPattern = pattern;
      }
    }
  }

  // Additional check: age-related vulnerabilities
  const age = parseInt(patientInfo.age, 10);
  if (age && (age < 2 || age > 65)) {
    flags.push({
      pattern: 'vulnerable_age',
      description: `Patient age ${age} is in vulnerable population`,
      note: 'Consider more conservative recommendations'
    });
  }

  // Additional check: known allergies mentioned in symptom context
  const allergies = (patientInfo.allergies || '').toLowerCase();
  if (allergies && normalizedMessage.includes('allergic') || normalizedMessage.includes('过敏')) {
    flags.push({
      pattern: 'allergy_context',
      description: 'Patient has known allergies and mentions allergic symptoms',
      note: 'Verify allergen exposure history'
    });
  }

  return {
    safe: !escalatedPattern,  // safe = no pattern triggered escalation
    flags,
    escalatedPattern
  };
}

/**
 * Append an audit log entry
 * @param {string} sessionId - Agent session ID
 * @param {string} event - Event type (state_change, tool_call, safety_check, etc.)
 * @param {object} data - Event data
 * @param {object} tokens - Token usage { input, output } (optional)
 * @param {string} clientId - Client identifier (optional)
 */
function auditLog(sessionId, event, data, tokens = null, clientId = null) {
  ensureLogsDir();

  const entry = {
    timestamp: new Date().toISOString(),
    sessionId,
    clientId: clientId || 'unknown',
    event,
    data
  };

  if (tokens) {
    entry.tokens = tokens;
  }

  // Read existing log or create new
  let log = [];
  try {
    if (fs.existsSync(AUDIT_FILE)) {
      log = JSON.parse(fs.readFileSync(AUDIT_FILE, 'utf8'));
      if (!Array.isArray(log)) log = [];
    }
  } catch {
    log = [];
  }

  // Append entry, cap at 1000 entries to prevent unbounded growth
  log.push(entry);
  if (log.length > 1000) {
    log = log.slice(-1000);  // Keep most recent 1000
  }

  // Write back
  fs.writeFileSync(AUDIT_FILE, JSON.stringify(log, null, 2), 'utf8');
}

/**
 * Get audit log entries for a session
 * @param {string} sessionId - Session ID to filter by
 * @returns {array} Audit entries for the session
 */
function getSessionAudit(sessionId) {
  ensureLogsDir();
  try {
    const log = JSON.parse(fs.readFileSync(AUDIT_FILE, 'utf8'));
    return log.filter(e => e.sessionId === sessionId);
  } catch {
    return [];
  }
}

/**
 * Get all audit log entries (for admin)
 * @param {number} limit - Max entries to return
 * @returns {array}
 */
function getAllAudit(limit = 100) {
  ensureLogsDir();
  try {
    const log = JSON.parse(fs.readFileSync(AUDIT_FILE, 'utf8'));
    return log.slice(-limit);
  } catch {
    return [];
  }
}

/**
 * Confidence guard - prepend disclaimer if confidence is low
 * @param {string} responseText - The agent's response
 * @param {object} confidence - { score: 0.0-1.0, reasoning: string }
 * @returns {string} Modified response with disclaimer if needed
 */
function applyConfidenceGuard(responseText, confidence) {
  if (!confidence || confidence.score < 0.5) {
    const disclaimer = '\n\n⚠️ **注意：本次建议的确定性较低，建议您尽快就医进行专业诊断。**';
    return responseText + disclaimer;
  }
  return responseText;
}

module.exports = {
  DANGER_PATTERNS,
  checkSafety,
  auditLog,
  getSessionAudit,
  getAllAudit,
  applyConfidenceGuard,
  AUDIT_FILE,
  LOGS_DIR
};