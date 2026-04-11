/**
 * Agent Route - Phase 1 Architecture Integration
 *
 * Main SSE endpoint for medical agent.
 * Integrates: safety checks, RAG retrieval, state machine, confidence scoring
 */

const express = require('express');
const { createAgentState } = require('../agent/state');
const { load, remove, listSessions } = require('../agent/session-store');
const { runAgentLoop } = require('../agent/loop');
const { createAgentStream, sendEvent, sendError, sendDone, sendSafetyEscalation, sendRAGContext } = require('../agent/stream');
const { checkSafety, auditLog, applyConfidenceGuard } = require('../agent/safety');
const { retrieve, buildRAGContext, hallucinationCheck } = require('../agent/knowledge-base');
const { scoreConfidence, quickConfidence } = require('../agent/confidence');
const { MemoryManager, extractAssistantText, extractDepartmentFromMessages } = require('../memory/manager');

const router = express.Router();
const memoryManager = new MemoryManager();

// POST /api/agent - Main agent endpoint (SSE stream)
router.post('/', async (req, res) => {
  // Support both userId (from spec) and x-client-id (existing)
  const clientId = req.body.userId || req.headers['x-client-id'] || 'unknown';
  const { message, sessionId, patientInfo, model } = req.body;

  if (!message || typeof message !== 'string') {
    return res.status(400).json({ error: 'message is required' });
  }

  try {
    // ====== PHASE 1: Safety Check (before entering loop) ======
    const safetyResult = checkSafety(message, patientInfo);

    // If safety escalation triggered, return immediately
    if (!safetyResult.safe && safetyResult.escalatedPattern) {
      createAgentStream(res);
      sendSafetyEscalation(res, safetyResult.escalatedPattern.name, safetyResult.escalatedPattern.escalationMessage);

      // Send the escalation message as the response
      sendEvent(res, {
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: safetyResult.escalatedPattern.escalationMessage }
      });

      sendEvent(res, { type: 'task_complete', reason: 'safety_stop', pattern: safetyResult.escalatedPattern.name });
      sendDone(res);

      // Log to audit
      auditLog('safety_' + Date.now().toString(36), 'safety_escalation', {
        pattern: safetyResult.escalatedPattern.name,
        flags: safetyResult.flags,
        messagePreview: message.slice(0, 100)
      }, null, clientId);

      return;
    }

    // ====== Load or create session ======
    let agentState;
    if (sessionId) {
      agentState = load(sessionId);
      if (!agentState) {
        return res.status(404).json({ error: 'Session not found' });
      }
    } else {
      agentState = createAgentState(clientId, {
        model: model || undefined
      });
    }

    // Store safety flags in agent state
    agentState.safetyFlags = safetyResult.flags;

    // ====== PHASE 1: RAG Retrieval (before loop) ======
    const ragChunks = retrieve(message, 3);
    agentState.ragContext = ragChunks;

    // Build RAG context string for system prompt
    const ragContextString = buildRAGContext(ragChunks);
    if (ragContextString) {
      agentState.config.systemPrompt += ragContextString;
    }

    // ====== Profile restoration from episodic memory ======
    const patientRecord = memoryManager.loadPatient(clientId);
    if (patientRecord && patientRecord.profile) {
      const profile = patientRecord.profile;
      if (!agentState.workingMemory.patientInfo.age && profile.age) {
        agentState.workingMemory.patientInfo.age = profile.age;
      }
      if (!agentState.workingMemory.patientInfo.gender && profile.gender) {
        agentState.workingMemory.patientInfo.gender = profile.gender;
      }
      if (!agentState.workingMemory.patientInfo.medicalHistory && profile.medicalHistory) {
        agentState.workingMemory.patientInfo.medicalHistory = profile.medicalHistory;
      }
      if (!agentState.workingMemory.patientInfo.allergies && profile.allergies) {
        agentState.workingMemory.patientInfo.allergies = profile.allergies;
      }
    }

    // ====== Episodic context injection ======
    const contextSummary = memoryManager.buildContextSummary(clientId);
    if (contextSummary) {
      agentState.config.systemPrompt += contextSummary;
    }

    // ====== Set up SSE stream ======
    createAgentStream(res);

    // Send session info and initial state
    sendEvent(res, { type: 'session_start', sessionId: agentState.sessionId });

    // Send RAG context info (for frontend debug)
    if (ragChunks.length > 0) {
      sendRAGContext(res, ragChunks);
    }

    // Initial audit log
    auditLog(agentState.sessionId, 'session_start', {
      clientId,
      safetyFlags: safetyResult.flags,
      ragChunksUsed: ragChunks.length,
      hasPatientInfo: !!patientInfo
    }, null, clientId);

    // ====== Run the agent loop ======
    await runAgentLoop(agentState, message, res, {
      clientId,
      patientInfo,
      auditLog: (event, data) => auditLog(agentState.sessionId, event, data, agentState.totalTokens, clientId)
    });

    // ====== PHASE 1: Confidence Scoring (after loop) ======
    // Get the final assistant message
    const lastAssistantMsg = [...agentState.messages].reverse().find(m => m.role === 'assistant');
    const finalText = extractAssistantText(lastAssistantMsg);

    // Run confidence scoring
    const confidence = await scoreConfidence(agentState, finalText, res);
    agentState.confidence = confidence;

    // ====== PHASE 1: Hallucination Check ======
    const hallucinationResult = hallucinationCheck(finalText, ragChunks);
    if (!hallucinationResult.passed) {
      agentState.confidence.requiresReview = true;
      auditLog(agentState.sessionId, 'hallucination_flag', {
        contradictions: hallucinationResult.contradictions
      }, agentState.totalTokens, clientId);
    }

    // ====== Apply confidence guard to response (already sent) ======
    // Note: Response was already streamed, so confidence guard is logged but not modifying
    // (Would need to intercept before streaming for full guard)

    // ====== Save to episodic memory ======
    try {
      const recommendedDepartment = extractDepartmentFromMessages(agentState.messages);

      memoryManager.saveConsultation(clientId, {
        sessionId: agentState.sessionId,
        summary: finalText.slice(0, 500),
        symptoms: agentState.workingMemory.symptoms,
        recommendedDepartment,
        toolsUsed: agentState.workingMemory.toolsUsed || [],
        profile: agentState.workingMemory.patientInfo,
        confidence: agentState.confidence?.score
      });
    } catch (memoryErr) {
      console.error('[MemoryManager] Failed to save consultation:', memoryErr.message);
    }

    // ====== Final audit log ======
    auditLog(agentState.sessionId, 'session_complete', {
      steps: agentState.stepCount,
      toolsUsed: agentState.workingMemory.toolsUsed,
      confidence: agentState.confidence?.score,
      requiresReview: agentState.confidence?.requiresReview,
      finalStatus: agentState.status
    }, agentState.totalTokens, clientId);

  } catch (error) {
    console.error('[Agent] Error:', error.message);

    if (!res.headersSent) {
      // Return safe error response
      res.status(500).json({
        error: '处理过程中发生错误',
        safe_message: '系统暂时无法处理您的请求，请稍后重试或直接就医咨询。'
      });
    } else {
      // SSE already started, send error event
      sendError(res, new Error('系统错误，请稍后重试'));
    }

    // Log error
    try {
      auditLog('error_' + Date.now().toString(36), 'session_error', {
        error: error.message,
        stack: error.stack?.slice(0, 200)
      }, null, clientId);
    } catch {}
  }
});

module.exports = router;