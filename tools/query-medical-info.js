/**
 * query_medical_info - 查询疾病/症状/检查项目等医学资料（Wikipedia）
 */

async function fetchWikipediaSummary(term) {
  const candidates = [
    `https://zh.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(term)}`,
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(term)}`
  ];
  for (const url of candidates) {
    try {
      const resp = await fetch(url, { headers: { 'Accept': 'application/json' } });
      if (!resp.ok) continue;
      const data = await resp.json();
      if (data.extract) {
        return {
          title: data.title || term,
          summary: data.extract,
          url: data.content_urls?.desktop?.page || data.content_urls?.mobile?.page || '',
          source: 'Wikipedia'
        };
      }
    } catch {}
  }
  return null;
}

module.exports = {
  name: 'query_medical_info',
  description: '当你需要查询疾病、症状、检查项目等医学资料时，调用此工具获取在线资料摘要。',
  inputSchema: {
    type: 'object',
    properties: {
      topic: { type: 'string', description: '要查询的医学主题（疾病名、症状名、检查项目等）' }
    },
    required: ['topic']
  },

  async execute(input) {
    const topic = input.topic || '';
    const wiki = await fetchWikipediaSummary(topic);
    if (!wiki) {
      return {
        found: false,
        topic,
        message: `未查询到"${topic}"的在线资料。`,
        source: 'online'
      };
    }
    return {
      found: true,
      topic,
      title: wiki.title,
      summary: wiki.summary,
      url: wiki.url,
      source: wiki.source
    };
  }
};
