/**
 * Shared utilities extracted from server.js for use by agent modules
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const CONVERSATIONS_FILE = path.join(DATA_DIR, 'conversations.json');

function loadConversations() {
  try {
    const raw = fs.readFileSync(CONVERSATIONS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendConversation(record) {
  const conversations = loadConversations();
  conversations.push(record);
  fs.writeFileSync(CONVERSATIONS_FILE, JSON.stringify(conversations, null, 2), 'utf8');
}

function getMessagesEndpoint() {
  const baseUrl = (process.env.ANTHROPIC_BASE_URL || '').trim();
  if (!baseUrl) throw new Error('ANTHROPIC_BASE_URL is not configured');
  return `${baseUrl.replace(/\/+$/, '')}/v1/messages`;
}

module.exports = { loadConversations, appendConversation, getMessagesEndpoint };
