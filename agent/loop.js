const { toolRegistry } = require('../tools');
const { getSystemPrompt } = require('./state');
const { save } = require('./session-store');
const { sendEvent, sendDone, sendError, sendStateChange } = require('./stream');
const { appendConversation, getMessagesEndpoint } = require('../server-utils');
const { STATES, transition, isTerminal } = require('./state-machine');

/**
 * Main Agent Loop - Phase 1 Architecture Integration
 *
 * @param {object} agentState - The agent state object
 * @param {string} userMessage - User's latest message
 * @param {object} res - Express response object (SSE stream)
 * @param {object} options
 * @param {string} options.clientId - Client identifier
 * @param {function} options.auditLog - Audit logging function from safety.js (Phase 1)
 */
async function runAgentLoop(agentState, userMessage, res, options = {}) {
  const { clientId, auditLog } = options;
  const MAX_STEPS = agentState.config.maxSteps;

  try {
    // 1. Add user message
    agentState.messages.push({ role: 'user', content: userMessage });
    agentState.status = 'thinking';

    // Phase 1: Audit log user message
    if (auditLog) {
      auditLog('user_message', { messagePreview: userMessage.slice(0, 100) });
    }

    // Inject patient info into working memory if provided
    if (options.patientInfo) {
      agentState.workingMemory.patientInfo = {
        ...agentState.workingMemory.patientInfo,
        ...options.patientInfo
      };
    }

    // Build system prompt with patient context
    const sysPrompt = buildSystemPromptWithContext(agentState);

    // 2. Agent loop
    for (let step = 0; step < MAX_STEPS; step++) {
      agentState.stepCount = step + 1;
      agentState.status = 'thinking';

      // Phase 1: State transition to planning
      sendStateChange(res, 'planning', 'tool_calling');
      if (auditLog) {
        auditLog('step_start', { step: step + 1, maxSteps: MAX_STEPS });
      }

      sendEvent(res, { type: 'step_start', step: step + 1, maxSteps: MAX_STEPS });

      // 3. Call Claude API (streaming)
      const tools = toolRegistry.getToolDefinitions();

      // Include toolsUsed hint in messages to prevent duplicate calls
      const toolsUsedHint = agentState.workingMemory.toolsUsed.length > 0
        ? `\n\n[系统提示：你已经在本次对话中使用了以下工具：${agentState.workingMemory.toolsUsed.join('、')}。请不要重复调用已使用的工具。]`
        : '';

      const messages = [
        { role: 'user', content: sysPrompt + toolsUsedHint },
        ...agentState.messages
      ];

      const requestBody = {
        model: agentState.config.model,
        max_tokens: agentState.config.maxTokens,
        messages: normalizeMessages(messages),
        ...(sysPrompt.trim() ? { system: sysPrompt } : {}),
        tools: tools,
        stream: true
      };

      sendEvent(res, { type: 'llm_call', step: step + 1 });

      const upstreamResponse = await fetch(getMessagesEndpoint(), {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + process.env.ANTHROPIC_API_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestBody)
      });

      if (!upstreamResponse.ok) {
        const errData = await upstreamResponse.json().catch(() => ({}));
        sendError(res, new Error(errData.error?.message || `Upstream error: ${upstreamResponse.status}`));
        return;
      }

      // 4. Parse streaming response
      const { fullText, toolCalls, usage, stopReason } = await parseStreamResponse(upstreamResponse, res);

      // Track token usage
      if (usage) {
        agentState.totalTokens.input += usage.input_tokens || 0;
        agentState.totalTokens.output += usage.output_tokens || 0;
      }

      // 5. Add assistant message to history
      const assistantContent = [];
      if (fullText) assistantContent.push({ type: 'text', text: fullText });
      for (const tc of toolCalls) {
        assistantContent.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.input });
      }
      agentState.messages.push({ role: 'assistant', content: assistantContent });

      // 6. No tool calls → agent is done
      if (toolCalls.length === 0) {
        // Phase 1: Transition to completed
        sendStateChange(res, 'reasoning', 'completed');
        if (auditLog) {
          auditLog('task_complete', { steps: step + 1, fullTextPreview: fullText.slice(0, 100) });
        }

        sendEvent(res, { type: 'task_complete', steps: step + 1 });
        agentState.status = 'idle';
        agentState.updatedAt = new Date().toISOString();
        save(agentState);
        logConversation(agentState, userMessage, fullText, usage, clientId);
        return;
      }

      // 7. Execute tools
      agentState.status = 'executing';

      // Phase 1: State transition for tool calling
      sendStateChange(res, 'planning', 'tool_calling');
      if (auditLog) {
        auditLog('tool_phase_start', { toolCalls: toolCalls.map(tc => tc.name) });
      }

      for (const tc of toolCalls) {
        const tool = toolRegistry.getTool(tc.name);

        // Check for duplicate tool calls
        if (agentState.workingMemory.toolsUsed.includes(tc.name)) {
          const toolResult = JSON.stringify({
            warning: `此工具 "${tc.name}" 已在本轮对话中调用过。`,
            note: '请使用已有的结果，不要重复调用。'
          });
          agentState.messages.push({
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: tc.id, content: toolResult }]
          });
          sendEvent(res, { type: 'tool_skipped', toolName: tc.name, toolId: tc.id, reason: 'already_used' });
          continue;
        }

        sendEvent(res, { type: 'tool_start', toolName: tc.name, toolId: tc.id });

        // Handle tools that need client data
        let toolResult;
        if (tool && tool.requiresClientData) {
          sendEvent(res, { type: 'need_client_data', dataType: 'geolocation', toolId: tc.id });
          toolResult = await waitForClientData(agentState.sessionId, tc.id);
          if (toolResult.error) {
            toolResult = JSON.stringify(toolResult);
          } else {
            const execContext = {
              sessionId: agentState.sessionId,
              workingMemory: agentState.workingMemory,
              clientData: toolResult
            };
            toolResult = await toolRegistry.execute(tc.name, tc.input, execContext);
          }
        } else {
          const execContext = {
            sessionId: agentState.sessionId,
            workingMemory: agentState.workingMemory
          };
          toolResult = await toolRegistry.execute(tc.name, tc.input, execContext);
        }

        agentState.workingMemory.toolsUsed.push(tc.name);

        sendEvent(res, { type: 'tool_complete', toolName: tc.name, toolId: tc.id, result: toolResult });

        // Phase 1: Audit log tool execution
        if (auditLog) {
          auditLog('tool_execution', {
            toolName: tc.name,
            toolId: tc.id,
            inputPreview: JSON.stringify(tc.input).slice(0, 100),
            resultPreview: typeof toolResult === 'string' ? toolResult.slice(0, 200) : JSON.stringify(toolResult).slice(0, 200)
          });
        }

        // Add tool_result to messages
        agentState.messages.push({
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: tc.id, content: toolResult }]
        });

        // Update working memory from extract_symptoms
        if (tc.name === 'extract_symptoms') {
          // workingMemory already updated by the tool's execute function
        }
      } // End for toolCalls

      // Phase 1: Transition to reasoning after all tools
      sendStateChange(res, 'tool_calling', 'reasoning');
      if (auditLog) {
        auditLog('reasoning_phase', { toolsExecuted: toolCalls.map(tc => tc.name) });
      }

      // Save progress after tool execution
      agentState.updatedAt = new Date().toISOString();
      save(agentState);
    } // End for step loop

    // Hit step cap → force final non-tool response
    // Phase 1: Audit log step cap
    if (auditLog) {
      auditLog('step_cap_reached', { maxSteps: MAX_STEPS });
    }

    sendEvent(res, { type: 'step_capped', maxSteps: MAX_STEPS });
    const finalMessages = [
      { role: 'user', content: sysPrompt + '\n\n[系统提示：你已达到最大步骤数限制。请立即给出最终回复，不要调用任何工具。]' },
      ...agentState.messages
    ];

    const finalResponse = await fetch(getMessagesEndpoint(), {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + process.env.ANTHROPIC_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: agentState.config.model,
        max_tokens: agentState.config.maxTokens,
        messages: normalizeMessages(finalMessages),
        stream: true
      })
    });

    if (finalResponse.ok) {
      const { fullText: finalText } = await parseStreamResponse(finalResponse, res);
      agentState.messages.push({ role: 'assistant', content: finalText || '（回复完成）' });
    }

    sendEvent(res, { type: 'task_complete', steps: MAX_STEPS, capped: true });
    agentState.status = 'idle';
    agentState.updatedAt = new Date().toISOString();
    save(agentState);

  } catch (error) {
    sendError(res, error);
    // Try to save state even on error
    try { save(agentState); } catch {}
  }
}

// ---- Internal helpers ----

function buildSystemPromptWithContext(agentState) {
  let prompt = agentState.config.systemPrompt || getSystemPrompt();

  // Inject patient info
  const pi = agentState.workingMemory.patientInfo;
  if (pi.age || pi.gender) {
    const userBlock = `\n\n## 当前患者信息\n- 年龄：${pi.age || '未知'}岁\n- 性别：${pi.gender || '未知'}\n- 既往病史：${pi.medicalHistory || '无'}\n- 过敏史：${pi.allergies || '无'}\n\n请在分析时参考以上信息。`;
    prompt += userBlock;
  }

  return prompt;
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.map(m => ({
    role: m.role,
    content: m.content
  }));
}

async function parseStreamResponse(upstreamResponse, res) {
  const reader = upstreamResponse.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';
  let toolCalls = [];
  let currentToolId = null;
  let usage = null;
  let stopReason = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data: ')) continue;
      const data = trimmed.slice(6);
      if (data === '[DONE]') continue;

      try {
        const parsed = JSON.parse(data);

        if (parsed.type === 'content_block_start' && parsed.content_block?.type === 'tool_use') {
          currentToolId = parsed.content_block.id;
          toolCalls.push({ id: currentToolId, name: parsed.content_block.name, input: '' });
        } else if (parsed.type === 'content_block_delta' && parsed.delta?.type === 'text_delta') {
          fullText += parsed.delta.text;
          // Forward text delta to client
          sendEvent(res, { type: 'content_block_delta', delta: { type: 'text_delta', text: parsed.delta.text } });
        } else if (parsed.type === 'content_block_delta' && parsed.delta?.type === 'input_json_delta') {
          if (currentToolId && toolCalls.length > 0) {
            toolCalls[toolCalls.length - 1].input += parsed.delta.partial_json;
          }
        } else if (parsed.type === 'message_delta') {
          usage = parsed.usage;
        } else if (parsed.type === 'message_stop') {
          stopReason = 'stop';
          // Parse tool call inputs
          for (const tc of toolCalls) {
            try { tc.input = JSON.parse(tc.input || '{}'); } catch { tc.input = {}; }
          }
        }
      } catch {}
    }
  }

  return { fullText, toolCalls, usage, stopReason };
}

// Pending client data promises
const pendingClientData = new Map(); // toolId -> { resolve, timeout }

function waitForClientData(sessionId, toolId) {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      pendingClientData.delete(toolId);
      resolve({ error: 'timeout', message: '等待位置数据超时' });
    }, 15000);
    pendingClientData.set(toolId, { resolve, timeout });
  });
}

function resolveClientData(toolId, data) {
  const pending = pendingClientData.get(toolId);
  if (pending) {
    clearTimeout(pending.timeout);
    pendingClientData.delete(toolId);
    pending.resolve(data);
  }
}

function logConversation(agentState, userMessage, assistantText, usage, clientId) {
  try {
    const ip = 'agent-session';
    appendConversation({
      createdAt: new Date().toISOString(),
      model: agentState.config.model,
      system: agentState.config.systemPrompt,
      messages: normalizeMessages(agentState.messages.slice(-2)),
      response: { content: [{ type: 'text', text: assistantText }] },
      assistantText,
      usage,
      toolResult: { agentSteps: agentState.stepCount },
      clientId: clientId || agentState.clientId,
      ip
    });
  } catch {}
}

module.exports = { runAgentLoop, resolveClientData, waitForClientData };