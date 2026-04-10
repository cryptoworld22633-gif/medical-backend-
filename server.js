require('dotenv').config();

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.join(__dirname, 'data');
const CONVERSATIONS_FILE = path.join(DATA_DIR, 'conversations.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

if (!fs.existsSync(CONVERSATIONS_FILE)) {
  fs.writeFileSync(CONVERSATIONS_FILE, '[]', 'utf8');
}

function loadConversations() {
  try {
    const raw = fs.readFileSync(CONVERSATIONS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveConversations(conversations) {
  fs.writeFileSync(CONVERSATIONS_FILE, JSON.stringify(conversations, null, 2), 'utf8');
}

function appendConversation(record) {
  const conversations = loadConversations();
  conversations.push(record);
  saveConversations(conversations);
}

function buildStats(conversations) {
  const totalRequests = conversations.length;
  const totalInputTokens = conversations.reduce((sum, item) => sum + (item.usage?.input_tokens || 0), 0);
  const totalOutputTokens = conversations.reduce((sum, item) => sum + (item.usage?.output_tokens || 0), 0);
  const totalCacheReadTokens = conversations.reduce((sum, item) => sum + (item.usage?.cache_read_input_tokens || 0), 0);
  const totalCacheCreationTokens = conversations.reduce((sum, item) => sum + (item.usage?.cache_creation_input_tokens || 0), 0);
  const byModel = conversations.reduce((acc, item) => {
    const model = item.model || 'unknown';
    if (!acc[model]) {
      acc[model] = { requests: 0, input_tokens: 0, output_tokens: 0 };
    }
    acc[model].requests += 1;
    acc[model].input_tokens += item.usage?.input_tokens || 0;
    acc[model].output_tokens += item.usage?.output_tokens || 0;
    return acc;
  }, {});

  return {
    totalRequests,
    totalInputTokens,
    totalOutputTokens,
    totalCacheReadTokens,
    totalCacheCreationTokens,
    byModel
  };
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages)) {
    return [];
  }

  return messages.map((message) => ({
    role: message.role,
    content: message.content
  }));
}

function extractText(content) {
  if (!Array.isArray(content)) {
    return '';
  }

  return content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

function getMessagesEndpoint() {
  const baseUrl = (process.env.ANTHROPIC_BASE_URL || '').trim();
  if (!baseUrl) {
    throw new Error('ANTHROPIC_BASE_URL is not configured on the server.');
  }

  return `${baseUrl.replace(/\/+$/, '')}/v1/messages`;
}

app.use(cors());
app.use(express.json({ limit: '10mb' }));

app.get('/health', (req, res) => {
  res.json({ ok: true });
});

// =================== 流式响应支持 ===================
function createStreamResponse(res, data) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*'
  });

  res.write('data: ' + JSON.stringify(data) + '\n\n');
}

function sendStreamChunk(res, chunk) {
  if (!res.writableEnded) {
    res.write('data: ' + JSON.stringify(chunk) + '\n\n');
  }
}

function sendStreamError(res, error) {
  if (!res.writableEnded) {
    res.write('data: ' + JSON.stringify({ type: 'error', error: error.message }) + '\n\n');
    res.end();
  }
}

function endStream(res) {
  if (!res.writableEnded) {
    res.write('data: [DONE]\n\n');
    res.end();
  }
}

app.post('/api/chat-stream', async (req, res) => {
  try {
    const { messages, system, max_tokens, model, tools } = req.body || {};

    console.log('实际读取的API密钥：', process.env.ANTHROPIC_API_KEY ? `${process.env.ANTHROPIC_API_KEY.substring(0, 10)}...${process.env.ANTHROPIC_API_KEY.substring(process.env.ANTHROPIC_API_KEY.length - 4)}` : 'undefined');
    console.log('实际读取的BASE_URL：', process.env.ANTHROPIC_BASE_URL);

    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(500).json({ error: 'ANTHROPIC_API_KEY is not configured on the server.' });
    }

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'messages must be a non-empty array.' });
    }

    const selectedModel = typeof model === 'string' && model.trim() ? model.trim() : 'claude-sonnet-4-6';
    const selectedMaxTokens = Number.isInteger(max_tokens) && max_tokens > 0 ? max_tokens : 4096;
    const endpoint = getMessagesEndpoint();

    const requestBody = {
      model: selectedModel,
      max_tokens: selectedMaxTokens,
      messages: normalizeMessages(messages),
      ...(typeof system === 'string' && system.trim() ? { system } : {}),
      ...(Array.isArray(tools) && tools.length > 0 ? { tools } : {}),
      stream: true
    };

    createStreamResponse(res, { type: 'message_start', role: 'assistant' });

    const upstreamResponse = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + process.env.ANTHROPIC_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(requestBody)
    });

    if (!upstreamResponse.ok) {
      const errorData = await upstreamResponse.json().catch(() => ({}));
      sendStreamError(res, new Error(errorData.error?.message || `Upstream error: ${upstreamResponse.status}`));
      return;
    }

    const reader = upstreamResponse.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let toolCalls = [];
    let currentToolId = null;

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

          if (parsed.type === 'message_start') {
            sendStreamChunk(res, { type: 'message_start', model: parsed.model });
          } else if (parsed.type === 'content_block_start' && parsed.content_block?.type === 'tool_use') {
            currentToolId = parsed.content_block.id;
            toolCalls.push({ id: currentToolId, name: parsed.content_block.name, input: '' });
            sendStreamChunk(res, {
              type: 'content_block_start',
              content_block: {
                type: 'tool_use',
                id: currentToolId,
                name: parsed.content_block.name
              }
            });
          } else if (parsed.type === 'content_block_delta' && parsed.delta?.type === 'text_delta') {
            fullText += parsed.delta.text;
            sendStreamChunk(res, { type: 'content_block_delta', delta: { type: 'text_delta', text: parsed.delta.text } });
          } else if (parsed.type === 'content_block_delta' && parsed.delta?.type === 'input_json_delta') {
            if (currentToolId && toolCalls.length > 0) {
              toolCalls[toolCalls.length - 1].input += parsed.delta.partial_json;
              sendStreamChunk(res, {
                type: 'content_block_delta',
                delta: { type: 'input_json_delta', partial_json: parsed.delta.partial_json }
              });
            }
          } else if (parsed.type === 'content_block_stop') {
            currentToolId = null;
            sendStreamChunk(res, { type: 'content_block_stop' });
          } else if (parsed.type === 'message_delta') {
            sendStreamChunk(res, { type: 'message_delta', delta: parsed.delta, usage: parsed.usage });
          } else if (parsed.type === 'message_stop') {
            const toolResult = toolCalls.length > 0 ? { toolCalls: toolCalls.map(tc => ({
              id: tc.id,
              name: tc.name,
              input: JSON.parse(tc.input || '{}')
            })) } : {};
            appendConversation({
              createdAt: new Date().toISOString(),
              model: selectedModel,
              system: typeof system === 'string' ? system : '',
              messages: normalizeMessages(messages),
              response: { content: [{ type: 'text', text: fullText }] },
              assistantText: fullText,
              usage: parsed.usage,
              toolResult
            });
            endStream(res);
            return;
          }
        } catch (e) {
          console.log('Error parsing stream data:', e.message);
        }
      }
    }
    // 流正常结束但没收到 message_stop（异常情况），确保关闭
    endStream(res);
  } catch (error) {
    sendStreamError(res, error);
  }
});

app.post('/api/chat', async (req, res) => {
  try {
    const { messages, system, max_tokens, model, tools } = req.body || {};

    console.log('实际读取的API密钥：', process.env.ANTHROPIC_API_KEY ? `${process.env.ANTHROPIC_API_KEY.substring(0, 10)}...${process.env.ANTHROPIC_API_KEY.substring(process.env.ANTHROPIC_API_KEY.length - 4)}` : 'undefined');
    console.log('实际读取的BASE_URL：', process.env.ANTHROPIC_BASE_URL);

    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(500).json({ error: 'ANTHROPIC_API_KEY is not configured on the server.' });
    }

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'messages must be a non-empty array.' });
    }

    const selectedModel = typeof model === 'string' && model.trim() ? model.trim() : 'claude-sonnet-4-6';
    const selectedMaxTokens = Number.isInteger(max_tokens) && max_tokens > 0 ? max_tokens : 4096;
    const endpoint = getMessagesEndpoint();

    const requestBody = {
      model: selectedModel,
      max_tokens: selectedMaxTokens,
      messages: normalizeMessages(messages),
      ...(typeof system === 'string' && system.trim() ? { system } : {}),
      ...(Array.isArray(tools) && tools.length > 0 ? { tools } : {})
    };

    const requestHeaders = {
      'Authorization': 'Bearer ' + process.env.ANTHROPIC_API_KEY,
      'Content-Type': 'application/json'
    };

    console.log('\n=== Upstream Request ===');
    console.log('URL:', endpoint);
    console.log('Headers:', JSON.stringify({ 'Authorization': 'Bearer ****' + process.env.ANTHROPIC_API_KEY?.slice(-4), 'Content-Type': 'application/json' }, null, 2));
    console.log('Body:', JSON.stringify(requestBody, null, 2));
    console.log('========================\n');

    const upstreamResponse = await fetch(endpoint, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify(requestBody)
    });

    const response = await upstreamResponse.json().catch(() => ({}));

    if (!upstreamResponse.ok) {
      const upstreamMessage = response?.error?.message || JSON.stringify(response) || `Upstream error: ${upstreamResponse.status}`;
      return res.status(upstreamResponse.status).json({ error: upstreamMessage });
    }

    const assistantText = extractText(response.content);

    appendConversation({
      id: response.id,
      createdAt: new Date().toISOString(),
      model: response.model,
      system: typeof system === 'string' ? system : '',
      messages: normalizeMessages(messages),
      response: response.content,
      assistantText,
      usage: response.usage
    });

    res.json({
      id: response.id,
      model: response.model,
      content: response.content,
      text: assistantText,
      usage: response.usage,
      stop_reason: response.stop_reason
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown server error';
    res.status(500).json({ error: message });
  }
});

app.get('/api/conversations', (req, res) => {
  const conversations = loadConversations();
  res.json(conversations);
});

app.get('/api/stats', (req, res) => {
  const conversations = loadConversations();
  res.json(buildStats(conversations));
});

app.listen(PORT, HOST, () => {
  console.log(`medical-backend running at http://${HOST}:${PORT}`);
});
