const fs = require('fs');
const path = require('path');

const PATIENTS_FILE = path.join(__dirname, '..', 'data', 'patients.json');
const MAX_CONSULTATIONS = 20;
const MAX_SUMMARY_LENGTH = 500;

// ---- Helper functions (exported for routes/agent.js) ----

function extractAssistantText(msg) {
  if (!msg || !Array.isArray(msg.content)) return '';
  return msg.content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n');
}

function extractDepartmentFromMessages(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      if (block.type === 'tool_result' && block.content) {
        try {
          const text = typeof block.content === 'string' ? block.content : JSON.stringify(block.content);
          const parsed = JSON.parse(text);
          if (parsed.recommended_departments && parsed.recommended_departments.length > 0) {
            return parsed.recommended_departments[0].name || null;
          }
        } catch {}
      }
    }
  }
  return null;
}

// ---- MemoryManager class ----

class MemoryManager {
  constructor() {
    this.filePath = PATIENTS_FILE;
  }

  _loadStore() {
    try {
      if (!fs.existsSync(this.filePath)) return {};
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch {
      return {};
    }
  }

  _saveStore(store) {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.filePath, JSON.stringify(store, null, 2), 'utf8');
  }

  loadPatient(clientId) {
    const store = this._loadStore();
    return store[clientId] || null;
  }

  saveConsultation(clientId, record) {
    const store = this._loadStore();
    const now = new Date().toISOString();

    if (!store[clientId]) {
      store[clientId] = {
        profile: {},
        consultations: [],
        knownConditions: [],
        lastVisit: now,
        consultationCount: 0,
        createdAt: now,
        updatedAt: now
      };
    }

    const patient = store[clientId];

    // Merge profile (only fill non-empty values)
    if (record.profile) {
      for (const [key, value] of Object.entries(record.profile)) {
        if (value && value !== '') {
          patient.profile[key] = value;
        }
      }
    }

    // Build consultation entry
    const consultation = {
      sessionId: record.sessionId,
      date: now,
      summary: (record.summary || '').slice(0, MAX_SUMMARY_LENGTH),
      symptoms: record.symptoms || {},
      recommendedDepartment: record.recommendedDepartment || null,
      toolsUsed: record.toolsUsed || []
    };

    patient.consultations.push(consultation);

    // Trim to max consultations (oldest first)
    if (patient.consultations.length > MAX_CONSULTATIONS) {
      patient.consultations = patient.consultations.slice(-MAX_CONSULTATIONS);
    }

    // Track known conditions from chief complaints
    if (record.symptoms && record.symptoms.chiefComplaint) {
      if (!patient.knownConditions.includes(record.symptoms.chiefComplaint)) {
        patient.knownConditions.push(record.symptoms.chiefComplaint);
      }
    }

    patient.consultationCount = (patient.consultationCount || 0) + 1;
    patient.lastVisit = now;
    patient.updatedAt = now;

    this._saveStore(store);
    return patient;
  }

  buildContextSummary(clientId) {
    const patient = this.loadPatient(clientId);
    if (!patient || !patient.consultations || patient.consultations.length === 0) {
      return '';
    }

    const recentCount = Math.min(patient.consultations.length, 3);
    const recent = patient.consultations.slice(-recentCount);

    let text = '\n\n## 患者历史就诊信息\n';
    text += `- 就诊次数：${patient.consultationCount}次\n`;
    text += `- 上次就诊：${patient.lastVisit ? patient.lastVisit.slice(0, 10) : '未知'}\n`;

    if (patient.knownConditions && patient.knownConditions.length > 0) {
      text += `\n### 已知健康问题\n${patient.knownConditions.join('、')}\n`;
    }

    text += `\n### 最近就诊记录（最近${recentCount}次）\n`;
    recent.forEach((c, i) => {
      const date = c.date ? c.date.slice(0, 10) : '未知';
      const summary = c.summary ? c.summary.slice(0, 100) : '';
      const dept = c.recommendedDepartment ? `，推荐科室：${c.recommendedDepartment}` : '';
      text += `${i + 1}. [${date}] ${summary}${dept}\n`;
    });

    text += '\n请参考以上历史信息，关注患者的既往健康状况和就诊历史。如果患者提到相关症状，可以与历史记录关联。';

    return text;
  }

  listPatients() {
    const store = this._loadStore();
    return Object.entries(store).map(([clientId, patient]) => ({
      clientId,
      consultationCount: patient.consultationCount || 0,
      lastVisit: patient.lastVisit || null,
      knownConditions: patient.knownConditions || []
    }));
  }
}

module.exports = { MemoryManager, extractAssistantText, extractDepartmentFromMessages };
