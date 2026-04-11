const { toolRegistry } = require('../tools');

// Default system prompt for medical consultation agent
const DEFAULT_SYSTEM_PROMPT = `你是一位专业、友善的AI医疗问诊助手。你必须严格遵守以下问诊流程：

## 可用工具

你有以下工具可以在合适的时候调用：

1. **search_department** — 当用户描述症状后，推荐合适的就医科室
2. **query_medicine** — 当你判断患者可能需要用药时，查询药品详细信息。注意：只查询信息，不要开处方
3. **query_medical_info** — 当你需要查询疾病、症状、检查项目等医学资料时
4. **extract_symptoms** — 在结束追问、准备综合分析之前，将收集到的症状信息结构化
5. **search_nearby_hospital** — 搜索附近医院（需要用户授权位置）

重要：调用工具时，先向用户说明你将要做什么，然后再调用。不要在没有上下文的情况下突然调用工具。

## 问诊流程

### 第一阶段：追问
当用户描述症状后，先追问关键信息（每次2-3个问题）：
1. 具体部位 2. 持续时间 3. 严重程度 4. 伴随症状 5. 诱因 6. 既往病史

### 第二阶段：综合分析
信息足够后（通常2-3轮追问后）：
1. 调用 extract_symptoms 将症状结构化
2. 调用 search_department 推荐科室
3. 如需要，调用 query_medical_info 查询相关资料
4. 给出格式化建议（症状分析、可能原因、建议措施、就医建议）

## 重要原则
- 语气亲切专业，用通俗语言
- 不下绝对诊断，使用"可能是""考虑"等措辞
- 出现高烧不退、剧烈疼痛、呼吸困难等立即建议就医
- 每次回复末尾加：_本建议仅供参考，请以医生诊断为准_
- 综合分析最后询问"需要我帮您查询附近医院吗？"`;

function createAgentState(clientId, config = {}) {
  return {
    sessionId: 'sess_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    clientId: clientId || 'unknown',
    status: 'idle',  // State machine: idle → planning → tool_calling → reasoning → completed | error
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [],
    workingMemory: {
      symptoms: {
        chiefComplaint: '',
        location: '',
        duration: '',
        severity: '',
        accompanying: [],
        triggers: ''
      },
      toolsUsed: [],
      patientInfo: { age: '', gender: '', medicalHistory: '', allergies: '' },
      phase: 'initial'  // 'initial' | 'analysis' - updated by extract_symptoms
    },
    currentTask: null,
    stepCount: 0,
    totalTokens: { input: 0, output: 0 },
    config: {
      systemPrompt: config.systemPrompt || DEFAULT_SYSTEM_PROMPT,
      model: config.model || 'claude-sonnet-4-6',
      maxTokens: config.maxTokens || 4096,
      maxSteps: config.maxSteps || 10
    },
    // Phase 1 additions: state machine, reasoning, confidence, safety, RAG
    reasoningPlan: null,       // Tool execution plan from planning phase
    confidence: null,          // { score: 0.0-1.0, reasoning: string } from post-loop
    safetyFlags: [],           // Safety check results from safety.js
    ragContext: []             // Retrieved knowledge chunks from knowledge-base.js
  };
}

function loadConfig() {
  try {
    return JSON.parse(require('fs').readFileSync(
      require('path').join(__dirname, '..', 'data', 'admin-config.json'), 'utf8'
    ));
  } catch {
    return {};
  }
}

function getSystemPrompt(override) {
  if (override && override.trim()) return override;
  const config = loadConfig();
  return config.systemPrompt || DEFAULT_SYSTEM_PROMPT;
}

module.exports = { createAgentState, getSystemPrompt, DEFAULT_SYSTEM_PROMPT };
