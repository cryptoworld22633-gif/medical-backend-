require('dotenv').config();

const API_KEY = process.env.ANTHROPIC_API_KEY;
const BASE_URL = process.env.ANTHROPIC_BASE_URL;

console.log('=== 环境变量检查 ===');
console.log('API密钥:', API_KEY ? `${API_KEY.substring(0, 10)}...${API_KEY.substring(API_KEY.length - 4)}` : 'undefined');
console.log('BASE_URL:', BASE_URL);
console.log('');

const testUrl = `${BASE_URL}/v1/messages`;

console.log('=== 完整请求信息 ===');
console.log('URL:', testUrl);
console.log('Headers:', {
  'Authorization': `Bearer ${API_KEY}`,
  'Content-Type': 'application/json'
});
console.log('');

const testBody = {
  model: 'claude-sonnet-4-6',
  max_tokens: 64,
  messages: [
    { role: 'user', content: '请只回复：测试成功' }
  ]
};

console.log('Body:', JSON.stringify(testBody, null, 2));
console.log('');

async function testDirectRequest() {
  try {
    console.log('=== 开始直接测试中转站 ===');
    const response = await fetch(testUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(testBody)
    });

    const data = await response.json();
    console.log('响应状态:', response.status);
    console.log('响应数据:', JSON.stringify(data, null, 2));
  } catch (error) {
    console.error('请求失败:', error.message);
  }
}

testDirectRequest();