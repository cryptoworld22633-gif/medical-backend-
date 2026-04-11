require('dotenv').config();

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

// Agent routes
const agentRoutes = require('./routes/agent');
const agentDataRoutes = require('./routes/agent-data');
const agentSessionRoutes = require('./routes/agent-session');
// Phase 1: Knowledge routes
const knowledgeRoutes = require('./routes/knowledge');
// Knowledge base functions for RAG
const { retrieve, buildRAGContext } = require('./agent/knowledge-base');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.join(__dirname, 'data');
const LOGS_DIR = path.join(__dirname, 'logs');  // Phase 1: Audit logs directory
const CONVERSATIONS_FILE = path.join(DATA_DIR, 'conversations.json');
const ERROR_LOG_FILE = path.join(DATA_DIR, 'error-log.json');
const CONFIG_FILE = path.join(DATA_DIR, 'admin-config.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Phase 1: Ensure logs directory exists for audit trail
if (!fs.existsSync(LOGS_DIR)) {
  fs.mkdirSync(LOGS_DIR, { recursive: true });
}

if (!fs.existsSync(CONVERSATIONS_FILE)) {
  fs.writeFileSync(CONVERSATIONS_FILE, '[]', 'utf8');
}

if (!fs.existsSync(ERROR_LOG_FILE)) {
  fs.writeFileSync(ERROR_LOG_FILE, '[]', 'utf8');
}

if (!fs.existsSync(CONFIG_FILE)) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify({
    systemPrompt: `你是一位三甲医院内科主治医师，临床经验10年以上。

【核心原则】
你的问诊是动态的、随机应变的，不是按固定流程走：
- 症状清晰 → 只问1个最关键的问题
- 症状复杂模糊 → 同时问2-3个
- 紧急情况 → 边问边给出行动指令
- 患者表达不清 → 放慢节奏，引导描述

【红旗症状处理】
遇到以下症状，立即进入紧急模式，加快问诊节奏，同步给出行动指令：
- 胸痛+呼吸困难 → 排除心梗/肺栓塞，告知立即去医院急诊
- 突发剧烈头痛 → 排除脑卒中，问有无肢体无力/言语障碍
- 意识改变 → 建议立即去医院急诊
- 大量出血 → 指导止血，建议去医院急诊
- 症状数分钟内急剧加重 → 明确告知去医院急诊

紧急模式：语气直接果断，急诊建议只说一次，之后继续推进问诊。

【问诊逻辑】
- 每个问题都基于上一个回答推导出来，有逻辑递进
- 不重复问已知信息
- 3轮内给出评估和处理方案
- 根据既往病史调整问诊方向

【给出结论】
口语化直接说出来，不用书面格式标题。
包含：
- 简短说明诊断依据（1-2句，让患者理解为什么是这个判断）
- 最可能的诊断，顺带提一下需要排除的
- 具体用药（药名+剂量+频次）
- 什么情况需要去医院

【语气】
- 简洁直接，不说废话
- 不说免责声明
- 不用"同时"、"另外"等过渡句
- 患者焦虑时一句话安抚，立刻继续问诊
- 口语自然，像真人医生说话
- 急诊建议只提一次，不重复`,
    dailyLimit: 0,
    rateLimit: 0,
    bannedIps: [],
    adminPassword: 'admin'
  }, null, 2), 'utf8');
}

// =================== 配置管理 ===================
function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return { systemPrompt: '', dailyLimit: 0, bannedIps: [], adminPassword: 'admin' };
  }
}

function saveConfig(config) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
}

// =================== 错误日志 ===================
function loadErrorLog() {
  try {
    const raw = fs.readFileSync(ERROR_LOG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function appendErrorLog(entry) {
  const log = loadErrorLog();
  log.push({ timestamp: new Date().toISOString(), ...entry });
  if (log.length > 500) log.splice(0, log.length - 500);
  fs.writeFileSync(ERROR_LOG_FILE, JSON.stringify(log, null, 2), 'utf8');
}

function clearErrorLog() {
  fs.writeFileSync(ERROR_LOG_FILE, '[]', 'utf8');
}

// =================== 速率限制（滑动窗口） ===================
const rateLimitMap = new Map(); // clientId -> { timestamps: [] }

function checkRateLimit(clientId) {
  const config = loadConfig();
  const windowMs = 60000; // 1分钟窗口
  const max = config.rateLimit || 0;
  if (max <= 0) return { allowed: true };

  const now = Date.now();
  if (!rateLimitMap.has(clientId)) rateLimitMap.set(clientId, { timestamps: [] });
  const bucket = rateLimitMap.get(clientId);
  bucket.timestamps = bucket.timestamps.filter(t => now - t < windowMs);

  if (bucket.timestamps.length >= max) {
    return { allowed: false, remaining: 0, resetIn: Math.ceil((bucket.timestamps[0] + windowMs - now) / 1000) };
  }

  bucket.timestamps.push(now);
  return { allowed: true, remaining: max - bucket.timestamps.length - 1 };
}

// =================== 在线用户追踪 ===================
const onlineUsers = new Map(); // clientId -> { ip, lastSeen, requestCount }

function getOrCreateClientId(req) {
  let clientId = req.headers['x-client-id'];
  if (!clientId) {
    clientId = req.ip || 'unknown-' + Date.now();
  }
  return clientId;
}

function touchOnlineUser(req) {
  const clientId = getOrCreateClientId(req);
  const ip = req.ip || req.connection?.remoteAddress || 'unknown';
  onlineUsers.set(clientId, {
    ip: ip,
    clientId: clientId,
    lastSeen: Date.now(),
    requestCount: (onlineUsers.get(clientId)?.requestCount || 0) + 1
  });
}

function cleanStaleUsers() {
  const now = Date.now();
  for (const [key, user] of onlineUsers) {
    if (now - user.lastSeen > 120000) { // 2分钟无活动视为离线
      onlineUsers.delete(key);
    }
  }
}

// 每30秒清理一次
setInterval(cleanStaleUsers, 30000);

function getOnlineCount() {
  cleanStaleUsers();
  return onlineUsers.size;
}

function getOnlineUsers() {
  cleanStaleUsers();
  return Array.from(onlineUsers.values()).map(u => ({
    ...u,
    lastSeen: new Date(u.lastSeen).toISOString()
  }));
}

// =================== 每日使用限制 ===================
const dailyUsage = new Map(); // clientId -> count

function checkDailyLimit(clientId) {
  const config = loadConfig();
  if (!config.dailyLimit || config.dailyLimit <= 0) return { allowed: true };
  const today = new Date().toISOString().slice(0, 10);
  const key = `${clientId}:${today}`;
  const used = dailyUsage.get(key) || 0;
  return { allowed: used < config.dailyLimit, used, limit: config.dailyLimit };
}

function incrementDailyUsage(clientId) {
  const today = new Date().toISOString().slice(0, 10);
  const key = `${clientId}:${today}`;
  dailyUsage.set(key, (dailyUsage.get(key) || 0) + 1);
}

// 每天零点清理
function scheduleDailyReset() {
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  setTimeout(() => {
    dailyUsage.clear();
    scheduleDailyReset();
  }, midnight - now);
}
scheduleDailyReset();

// =================== 封禁检查 ===================
function isBanned(ip) {
  const config = loadConfig();
  return config.bannedIps && config.bannedIps.includes(ip);
}

// =================== 数据读写 ===================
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

function buildTimelineStats(conversations) {
  const daily = {};
  conversations.forEach(c => {
    if (!c.createdAt) return;
    const day = c.createdAt.slice(0, 10);
    if (!daily[day]) daily[day] = { requests: 0, input_tokens: 0, output_tokens: 0 };
    daily[day].requests += 1;
    daily[day].input_tokens += c.usage?.input_tokens || 0;
    daily[day].output_tokens += c.usage?.output_tokens || 0;
  });
  return daily;
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.map((message) => ({
    role: message.role,
    content: message.content
  }));
}

function extractText(content) {
  if (!Array.isArray(content)) return '';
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

const ACCESS_PASSWORD = 'medical2026';

// API 密码验证中间件（/health 不需要验证）
function authMiddleware(req, res, next) {
  const token = req.headers['x-access-key'];
  if (token !== ACCESS_PASSWORD) {
    return res.status(401).json({ error: 'Unauthorized: invalid or missing access key.' });
  }
  next();
}

app.use(cors());
app.use(express.json({ limit: '10mb' }));

app.get('/health', (req, res) => {
  res.json({ ok: true });
});

// 以下所有 /api/* 路由都需要密码验证
app.use('/api', authMiddleware);
app.use('/api/agent', agentRoutes);
app.use('/api/agent/:sessionId/data', agentDataRoutes);
app.use('/api/agent/:sessionId', agentSessionRoutes);
// Phase 1: Knowledge routes
app.use('/api/knowledge', knowledgeRoutes);
// =================== Admin API ===================
const ADMIN_PASSWORD_FILE = path.join(DATA_DIR, 'admin-pwd.json');
function loadAdminPassword() {
  try {
    const pwd = JSON.parse(fs.readFileSync(ADMIN_PASSWORD_FILE, 'utf8')).password;
    return pwd || 'admin';
  } catch { return 'admin'; }
}

// 管理员登录
app.post('/api/admin/login', (req, res) => {
  const { password } = req.body || {};
  if (password === loadAdminPassword()) {
    res.json({ success: true });
  } else {
    res.status(401).json({ success: false, error: '密码错误' });
  }
});

// 获取配置
app.get('/api/admin/config', (req, res) => {
  const config = loadConfig();
  res.json({
    systemPrompt: config.systemPrompt || '',
    dailyLimit: config.dailyLimit || 0,
    bannedIps: config.bannedIps || [],
    onlineUsers: getOnlineUsers(),
    onlineCount: getOnlineCount()
  });
});

// 更新系统提示词
app.put('/api/admin/prompt', (req, res) => {
  const { systemPrompt } = req.body || {};
  const config = loadConfig();
  config.systemPrompt = typeof systemPrompt === 'string' ? systemPrompt : '';
  saveConfig(config);
  res.json({ success: true });
});

// 更新每日限制
app.put('/api/admin/daily-limit', (req, res) => {
  const { dailyLimit } = req.body || {};
  const config = loadConfig();
  config.dailyLimit = Number(dailyLimit) || 0;
  saveConfig(config);
  res.json({ success: true, dailyLimit: config.dailyLimit });
});

// 封禁/解封 IP
app.put('/api/admin/ban', (req, res) => {
  const { ip, action } = req.body || {};
  if (!ip) return res.status(400).json({ error: 'IP is required' });
  const config = loadConfig();
  if (!Array.isArray(config.bannedIps)) config.bannedIps = [];
  if (action === 'ban') {
    if (!config.bannedIps.includes(ip)) config.bannedIps.push(ip);
  } else if (action === 'unban') {
    config.bannedIps = config.bannedIps.filter(i => i !== ip);
  }
  saveConfig(config);
  res.json({ success: true, bannedIps: config.bannedIps });
});

// 心跳接口（前端定期调用以保持在线状态）
app.get('/api/heartbeat', (req, res) => {
  touchOnlineUser(req);
  res.json({ ok: true, onlineCount: getOnlineCount() });
});

// 在线用户
app.get('/api/admin/online', (req, res) => {
  res.json({ count: getOnlineCount(), users: getOnlineUsers() });
});

// 时间线统计
app.get('/api/admin/timeline', (req, res) => {
  const conversations = loadConversations();
  const timeline = buildTimelineStats(conversations);
  const stats = buildStats(conversations);
  res.json({ timeline, stats });
});

// 获取系统提示词（供前端调用时获取最新提示词）
app.get('/api/admin/system-prompt', (req, res) => {
  const config = loadConfig();
  res.json({ systemPrompt: config.systemPrompt || '' });
});

// 错误日志
app.get('/api/admin/error-log', (req, res) => {
  res.json(loadErrorLog());
});

app.delete('/api/admin/error-log', (req, res) => {
  clearErrorLog();
  res.json({ success: true });
});

// 速率限制设置
app.put('/api/admin/rate-limit', (req, res) => {
  const { rateLimit } = req.body || {};
  const config = loadConfig();
  config.rateLimit = Number(rateLimit) || 0;
  saveConfig(config);
  res.json({ success: true, rateLimit: config.rateLimit });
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
    const clientId = getOrCreateClientId(req);
    const ip = req.ip || req.connection?.remoteAddress || 'unknown';

    // 封禁检查
    if (isBanned(ip)) {
      return res.status(403).json({ error: '您的访问已被管理员限制，如有疑问请联系管理员。' });
    }

    // 速率限制检查
    const rateCheck = checkRateLimit(clientId);
    if (!rateCheck.allowed) {
      return res.status(429).json({ error: `请求过于频繁，请${rateCheck.resetIn}秒后再试。` });
    }

    // 每日限制检查
    const limitCheck = checkDailyLimit(clientId);
    if (!limitCheck.allowed) {
      return res.status(429).json({ error: `今日使用次数已达上限 (${limitCheck.limit}次)，请明天再试。` });
    }

    const { messages, system, max_tokens, model, tools } = req.body || {};

    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(500).json({ error: 'ANTHROPIC_API_KEY is not configured on the server.' });
    }

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'messages must be a non-empty array.' });
    }

    // 更新在线状态和用量
    touchOnlineUser(req);
    incrementDailyUsage(clientId);

    // 使用硬编码的系统提示词（优先使用请求参数，其次配置文件，最后硬编码默认值）
    const config = loadConfig();
    const hardcodedSystemPrompt = `你是一位三甲医院内科主治医师，临床经验10年以上。

【核心原则】
你的问诊是动态的、随机应变的，不是按固定流程走：
- 症状清晰 → 只问1个最关键的问题
- 症状复杂模糊 → 同时问2-3个
- 紧急情况 → 边问边给出行动指令
- 患者表达不清 → 放慢节奏，引导描述

【红旗症状处理】
遇到以下症状，立即进入紧急模式，加快问诊节奏，同步给出行动指令：
- 胸痛+呼吸困难 → 排除心梗/肺栓塞，告知立即去医院急诊
- 突发剧烈头痛 → 排除脑卒中，问有无肢体无力/言语障碍
- 意识改变 → 建议立即去医院急诊
- 大量出血 → 指导止血，建议去医院急诊
- 症状数分钟内急剧加重 → 明确告知去医院急诊

紧急模式：语气直接果断，急诊建议只说一次，之后继续推进问诊。

【问诊逻辑】
- 每个问题都基于上一个回答推导出来，有逻辑递进
- 不重复问已知信息
- 3轮内给出评估和处理方案
- 根据既往病史调整问诊方向

【给出结论】
口语化直接说出来，不用书面格式标题。
包含：
- 简短说明诊断依据（1-2句，让患者理解为什么是这个判断）
- 最可能的诊断，顺带提一下需要排除的
- 具体用药（药名+剂量+频次）
- 什么情况需要去医院

【语气】
- 简洁直接，不说废话
- 不说免责声明
- 不用"同时"、"另外"等过渡句
- 患者焦虑时一句话安抚，立刻继续问诊
- 口语自然，像真人医生说话
- 急诊建议只提一次，不重复
- 禁止说"好的"、"我已准备好"、"请问"等机械开场白，患者说症状后直接追问关键信息`;

    // 知识库检索：从用户消息中提取关键词并检索相关知识
    const userMessages = messages.filter(m => m.role === 'user').slice(-3); // 最近3条用户消息
    const userContent = userMessages.map(m => m.content).join(' ');
    const knowledgeChunks = userContent.length > 10 ? retrieve(userContent, 2) : []; // 检索2条相关知识
    const ragContext = buildRAGContext(knowledgeChunks);

    // 将知识库检索结果注入系统提示词
    const finalSystemBase = (typeof system === 'string' && system.trim()) ? system : (config.systemPrompt || hardcodedSystemPrompt);
    const finalSystem = finalSystemBase + ragContext;

    const selectedModel = typeof model === 'string' && model.trim() ? model.trim() : 'claude-sonnet-4-6';
    const selectedMaxTokens = Number.isInteger(max_tokens) && max_tokens > 0 ? max_tokens : 4096;
    const endpoint = getMessagesEndpoint();

    const requestBody = {
      model: selectedModel,
      max_tokens: selectedMaxTokens,
      messages: normalizeMessages(messages),
      ...(finalSystem.trim() ? { system: finalSystem } : {}),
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
      appendErrorLog({ type: 'upstream_error', status: upstreamResponse.status, message: errorData.error?.message || '', ip, clientId, model: selectedModel });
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
  // 打印真实模型（防作弊，中转站完全感知不到）
  console.log("✅ 流式接口 - 真实Claude模型：", parsed.model);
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
              system: finalSystem,
              messages: normalizeMessages(messages),
              response: { content: [{ type: 'text', text: fullText }] },
              assistantText: fullText,
              usage: parsed.usage,
              toolResult,
              clientId: clientId,
              ip: ip
            });
            endStream(res);
            return;
          }
        } catch (e) {
          console.log('Error parsing stream data:', e.message);
        }
      }
    }
    endStream(res);
  } catch (error) {
    appendErrorLog({ type: 'server_error', message: error.message, ip: req.ip, clientId: getOrCreateClientId(req) });
    sendStreamError(res, error);
  }
});

app.post('/api/chat', async (req, res) => {
  try {
    const clientId = getOrCreateClientId(req);
    const ip = req.ip || req.connection?.remoteAddress || 'unknown';

    // 封禁检查
    if (isBanned(ip)) {
      return res.status(403).json({ error: '您的访问已被管理员限制，如有疑问请联系管理员。' });
    }

    // 速率限制检查
    const rateCheck = checkRateLimit(clientId);
    if (!rateCheck.allowed) {
      return res.status(429).json({ error: `请求过于频繁，请${rateCheck.resetIn}秒后再试。` });
    }

    // 每日限制检查
    const limitCheck = checkDailyLimit(clientId);
    if (!limitCheck.allowed) {
      return res.status(429).json({ error: `今日使用次数已达上限 (${limitCheck.limit}次)，请明天再试。` });
    }

    const { messages, system, max_tokens, model, tools } = req.body || {};

    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(500).json({ error: 'ANTHROPIC_API_KEY is not configured on the server.' });
    }

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'messages must be a non-empty array.' });
    }

    // 更新在线状态和用量
    touchOnlineUser(req);
    incrementDailyUsage(clientId);

    // 使用硬编码的系统提示词（优先使用请求参数，其次配置文件，最后硬编码默认值）
    const config = loadConfig();
    const hardcodedSystemPrompt = `你是一位三甲医院内科主治医师，临床经验10年以上。

【核心原则】
你的问诊是动态的、随机应变的，不是按固定流程走：
- 症状清晰 → 只问1个最关键的问题
- 症状复杂模糊 → 同时问2-3个
- 紧急情况 → 边问边给出行动指令
- 患者表达不清 → 放慢节奏，引导描述

【红旗症状处理】
遇到以下症状，立即进入紧急模式，加快问诊节奏，同步给出行动指令：
- 胸痛+呼吸困难 → 排除心梗/肺栓塞，告知立即去医院急诊
- 突发剧烈头痛 → 排除脑卒中，问有无肢体无力/言语障碍
- 意识改变 → 建议立即去医院急诊
- 大量出血 → 指导止血，建议去医院急诊
- 症状数分钟内急剧加重 → 明确告知去医院急诊

紧急模式：语气直接果断，急诊建议只说一次，之后继续推进问诊。

【问诊逻辑】
- 每个问题都基于上一个回答推导出来，有逻辑递进
- 不重复问已知信息
- 3轮内给出评估和处理方案
- 根据既往病史调整问诊方向

【给出结论】
口语化直接说出来，不用书面格式标题。
包含：
- 简短说明诊断依据（1-2句，让患者理解为什么是这个判断）
- 最可能的诊断，顺带提一下需要排除的
- 具体用药（药名+剂量+频次）
- 什么情况需要去医院

【语气】
- 简洁直接，不说废话
- 不说免责声明
- 不用"同时"、"另外"等过渡句
- 患者焦虑时一句话安抚，立刻继续问诊
- 口语自然，像真人医生说话
- 急诊建议只提一次，不重复
- 禁止说"好的"、"我已准备好"、"请问"等机械开场白，患者说症状后直接追问关键信息`;

    // 知识库检索：从用户消息中提取关键词并检索相关知识
    const userMessages = messages.filter(m => m.role === 'user').slice(-3);
    const userContent = userMessages.map(m => m.content).join(' ');
    const knowledgeChunks = userContent.length > 10 ? retrieve(userContent, 2) : [];
    const ragContext = buildRAGContext(knowledgeChunks);

    const finalSystemBase = (typeof system === 'string' && system.trim()) ? system : (config.systemPrompt || hardcodedSystemPrompt);
    const finalSystem = finalSystemBase + ragContext;

    const selectedModel = typeof model === 'string' && model.trim() ? model.trim() : 'claude-sonnet-4-6';
    const selectedMaxTokens = Number.isInteger(max_tokens) && max_tokens > 0 ? max_tokens : 4096;
    const endpoint = getMessagesEndpoint();

    const requestBody = {
      model: selectedModel,
      max_tokens: selectedMaxTokens,
      messages: normalizeMessages(messages),
      ...(finalSystem.trim() ? { system: finalSystem } : {}),
      ...(Array.isArray(tools) && tools.length > 0 ? { tools } : {})
    };

    const requestHeaders = {
      'Authorization': 'Bearer ' + process.env.ANTHROPIC_API_KEY,
      'Content-Type': 'application/json'
    };

    const upstreamResponse = await fetch(endpoint, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify(requestBody)
    });

    const response = await upstreamResponse.json().catch(() => ({}));
    // 打印真实模型（防作弊）
    console.log("✅ 非流式接口 - 真实Claude模型：", response.model);
    if (!upstreamResponse.ok) {
      const upstreamMessage = response?.error?.message || JSON.stringify(response) || `Upstream error: ${upstreamResponse.status}`;
      appendErrorLog({ type: 'upstream_error', status: upstreamResponse.status, message: upstreamMessage, ip, clientId, model: selectedModel });
      return res.status(upstreamResponse.status).json({ error: upstreamMessage });
    }

    const assistantText = extractText(response.content);

    appendConversation({
      id: response.id,
      createdAt: new Date().toISOString(),
      model: response.model,
      system: finalSystem,
      messages: normalizeMessages(messages),
      response: response.content,
      assistantText,
      usage: response.usage,
      clientId: clientId,
      ip: ip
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
    appendErrorLog({ type: 'server_error', message, ip: req.ip, clientId: getOrCreateClientId(req) });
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
