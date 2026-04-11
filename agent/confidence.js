/**
 * Confidence Scoring - Phase 1 Architecture
 *
 * Runs a secondary Claude call after the main agent loop completes
 * to assess confidence in the medical advice provided.
 *
 * Architecture decision: Separate confidence call rather than inline scoring
 * because:
 * 1. Claude can better reason about its own output when given the full context
 * 2. Keeps main loop simple - confidence is an add-on, not core logic
 * 3. Can be disabled if needed (performance/cost)
 */

const { getMessagesEndpoint } = require('../server-utils');
const { sendEvent } = require('./stream');

/**
 * Score confidence in the agent's medical advice
 * @param {object} agentState - Full agent state including messages
 * @param {string} finalText - The agent's final response text
 * @param {object} res - Express response (for SSE events)
 * @returns {Promise<object>} { score: 0.0-1.0, reasoning: string, factors: object }
 */
async function scoreConfidence(agentState, finalText, res) {
  // Gather context for confidence assessment
  const symptoms = agentState.workingMemory?.symptoms || {};
  const patientInfo = agentState.workingMemory?.patientInfo || {};
  const toolsUsed = agentState.workingMemory?.toolsUsed || [];
  const ragContext = agentState.ragContext || [];

  // Build the confidence assessment prompt
  const prompt = `作为医疗质量控制检查员，请评估以下AI医疗问诊建议的确定性程度。

请基于以下因素进行评分（0-1分）：
1. 症状信息完整性（患者提供了多少关键信息）
2. 诊断证据质量（是否有足够的症状支持判断）
3. 建议的合理性（是否符合医学常识）
4. 是否有检索资料支持（如有知识库资料参考）

## 患者信息
年龄：${patientInfo.age || '未知'}
性别：${patientInfo.gender || '未知'}
既往病史：${patientInfo.medicalHistory || '无'}
过敏史：${patientInfo.allergies || '无'}

## 收集的症状信息
主诉：${symptoms.chiefComplaint || '未明确'}
部位：${symptoms.location || '未明确'}
持续时间：${symptoms.duration || '未明确'}
严重程度：${symptoms.severity || '未明确'}
伴随症状：${(symptoms.accompanying || []).join('、') || '无'}
诱因：${symptoms.triggers || '未明确'}

## 使用的工具
${toolsUsed.length > 0 ? toolsUsed.join('、') : '未使用工具'}

## 检索的参考资料
${ragContext.length > 0 ? ragContext.map(c => c.text?.slice(0, 100)).join('\n---\n') : '无'}

## AI给出的建议
${finalText}

请返回一个JSON格式的评估结果：
{
  "score": 0.0-1.0,
  "reasoning": "简短说明评分原因",
  "factors": {
    "symptomCompleteness": "低/中/高",
    "evidenceQuality": "低/中/高",
    "recommendationReasonableness": "低/中/高",
    "hasSourceSupport": true/false
  }
}

只返回JSON，不要其他解释。`;

  try {
    const response = await fetch(getMessagesEndpoint(), {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + process.env.ANTHROPIC_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',  // Fast model for scoring
        max_tokens: 500,
        messages: [{ role: 'user', content: prompt }]
      })
    });

    if (!response.ok) {
      // On error, return default medium confidence
      return getDefaultConfidence();
    }

    const data = await response.json();
    const content = data.content?.[0]?.text || '';

    // Parse JSON from response
    let confidence;
    try {
      // Extract JSON from response (may have markdown wrapper)
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        confidence = JSON.parse(jsonMatch[0]);
      } else {
        confidence = getDefaultConfidence();
      }
    } catch {
      confidence = getDefaultConfidence();
    }

    // Validate and normalize
    confidence.score = Math.max(0, Math.min(1, parseFloat(confidence.score) || 0.5));

    // Emit SSE event
    if (res) {
      sendEvent(res, {
        type: 'confidence_score',
        score: confidence.score,
        reasoning: confidence.reasoning,
        factors: confidence.factors
      });
    }

    return confidence;

  } catch (error) {
    // On error, return default
    return getDefaultConfidence();
  }
}

/**
 * Get default confidence when scoring fails
 * @returns {object}
 */
function getDefaultConfidence() {
  return {
    score: 0.5,
    reasoning: '无法评估确定性，建议就医确认',
    factors: {
      symptomCompleteness: '未知',
      evidenceQuality: '未知',
      recommendationReasonableness: '未知',
      hasSourceSupport: false
    }
  };
}

/**
 * Quick confidence estimation without API call
 * Used when confidence scoring is disabled or as fallback
 * @param {object} agentState
 * @returns {object}
 */
function quickConfidence(agentState) {
  const symptoms = agentState.workingMemory?.symptoms || {};
  const toolsUsed = agentState.workingMemory?.toolsUsed || [];
  const ragContext = agentState.ragContext || [];

  // Simple heuristic scoring
  let score = 0.3;  // Base score

  // Add for symptom completeness
  const symptomFields = ['chiefComplaint', 'location', 'duration', 'severity'];
  const filledFields = symptomFields.filter(f => symptoms[f] && symptoms[f] !== '').length;
  score += filledFields * 0.1;

  // Add for tools used
  if (toolsUsed.includes('extract_symptoms')) score += 0.1;
  if (toolsUsed.includes('search_department')) score += 0.05;

  // Add for RAG support
  if (ragContext.length > 0) score += 0.1;

  // Cap at 0.85 (we never claim high confidence without real review)
  score = Math.min(score, 0.85);

  return {
    score,
    reasoning: '基于症状完整性和工具使用情况的快速评估',
    factors: {
      symptomCompleteness: filledFields >= 3 ? '中' : '低',
      evidenceQuality: toolsUsed.length > 1 ? '中' : '低',
      recommendationReasonableness: '中',
      hasSourceSupport: ragContext.length > 0
    }
  };
}

module.exports = {
  scoreConfidence,
  quickConfidence,
  getDefaultConfidence
};