/**
 * Knowledge Base (RAG) - Phase 1 Architecture
 *
 * Provides document ingestion, chunking, keyword-based retrieval, and
 * hallucination guard for medical knowledge augmentation.
 *
 * Architecture decision: Uses keyword-based similarity (Jaccard on keyword sets)
 * instead of vector embeddings. This avoids:
 * 1. External vector DB dependency
 * 2. Embedding API calls per query (cost + latency)
 * 3. Complexity of vector math in JS
 *
 * Keywords are extracted via Claude prompts at ingest time (one-time cost),
 * then stored with chunks for fast retrieval.
 */

const fs = require('fs');
const path = require('path');
const { getMessagesEndpoint } = require('../server-utils');

const DATA_DIR = path.join(__dirname, '..', 'data');
const KB_FILE = path.join(DATA_DIR, 'knowledge-base.json');

// Chunk parameters
const CHUNK_SIZE = 500;      // Max characters per chunk
const CHUNK_OVERLAP = 50;    // Overlap between adjacent chunks

/**
 * Ensure data directory and KB file exist
 */
function ensureKB() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(KB_FILE)) {
    fs.writeFileSync(KB_FILE, '[]', 'utf8');
  }
}

/**
 * Load the knowledge base
 * @returns {array} Array of chunks
 */
function loadKB() {
  ensureKB();
  try {
    const raw = fs.readFileSync(KB_FILE, 'utf8');
    const kb = JSON.parse(raw);
    return Array.isArray(kb) ? kb : [];
  } catch {
    return [];
  }
}

/**
 * Save the knowledge base
 * @param {array} kb - Array of chunks
 */
function saveKB(kb) {
  ensureKB();
  fs.writeFileSync(KB_FILE, JSON.stringify(kb, null, 2), 'utf8');
}

/**
 * Split text into overlapping chunks
 * @param {string} text - Text to chunk
 * @returns {array} Array of { text, start, end }
 */
function chunkText(text) {
  const chunks = [];
  let start = 0;

  while (start < text.length) {
    let end = start + CHUNK_SIZE;

    // Try to end at a sentence boundary if possible
    if (end < text.length) {
      const slice = text.slice(end - 50, end + 50);
      const lastPeriod = slice.lastIndexOf('.');
      const lastNewline = slice.lastIndexOf('\n');
      const boundary = Math.max(lastPeriod, lastNewline);
      if (boundary > 0 && boundary < 100) {
        end = end - 50 + boundary + 1;
      }
    }

    end = Math.min(end, text.length);
    chunks.push({
      text: text.slice(start, end).trim(),
      start,
      end
    });

    // Move start with overlap
    start = end - CHUNK_OVERLAP;
    if (start >= text.length - CHUNK_OVERLAP) break;
  }

  return chunks.filter(c => c.text.length > 20);  // Filter very short chunks
}

/**
 * Extract keywords from text via Claude API
 * Architecture: One-time cost at ingest, results stored with chunk
 * @param {string} text - Text to analyze
 * @returns {Promise<array>} Array of keywords
 */
async function extractKeywords(text) {
  // For short chunks, use simple word extraction (no API call)
  // This reduces cost for many small chunks
  if (text.length < 100) {
    return extractKeywordsSimple(text);
  }

  // For longer chunks, use Claude for better keyword extraction
  const prompt = `分析以下医学文本，提取5-10个最能代表其内容的医学关键词。只返回关键词列表，用逗号分隔，不要其他解释。

文本：
${text}

关键词：`;

  try {
    const response = await fetch(getMessagesEndpoint(), {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + process.env.ANTHROPIC_API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',  // Use fast model for keyword extraction
        max_tokens: 100,
        messages: [{ role: 'user', content: prompt }]
      })
    });

    if (!response.ok) {
      // Fallback to simple extraction on API error
      return extractKeywordsSimple(text);
    }

    const data = await response.json();
    const content = data.content?.[0]?.text || '';

    // Parse keywords from response
    const keywords = content
      .split(/[，,、\n]/)
      .map(k => k.trim())
      .filter(k => k.length > 1 && k.length < 20)
      .slice(0, 10);

    return keywords.length > 0 ? keywords : extractKeywordsSimple(text);
  } catch {
    return extractKeywordsSimple(text);
  }
}

/**
 * Simple keyword extraction (no API call)
 * Used for short chunks or as fallback
 * @param {string} text - Text to analyze
 * @returns {array} Array of keywords
 */
function extractKeywordsSimple(text) {
  // Medical keyword patterns (common medical terms in Chinese and English)
  const medicalPatterns = [
    // Chinese medical terms
    /高血压|低血压|血压|糖尿病|心脏病|中风|肿瘤|癌症|感染|炎症|过敏|头痛|腹痛|胸痛|发热|咳嗽|腹泻|呕吐|贫血|骨折|抑郁|焦虑|失眠|痛风|哮喘|肺炎|肝炎|肾炎|胃炎|肠炎|感冒|流感|麻疹|水痘|湿疹|牛皮癣|白癜风|阑尾炎|胰腺炎|甲状腺|肾上腺|前列腺|乳腺|卵巢|子宫|宫颈|肺癌|肝癌|胃癌|肠癌|乳腺癌|甲状腺癌|白血病|淋巴瘤|脑梗|心梗|心绞痛|心律失常|心肌病|冠心病|动脉硬化|静脉曲张|血栓|栓塞|出血|贫血|血小板|白细胞|红细胞|血红蛋白|血糖|血脂|胆固醇|尿酸|肌酐|转氨酶|胆红素|蛋白|抗体|抗原|疫苗|抗生素|激素|胰岛素|降压药|降糖药|止痛药|镇静剂|麻醉剂|维生素|矿物质|营养|膳食|运动|睡眠|心理|精神|神经|肌肉|骨骼|关节|韧带|皮肤|毛发|指甲|眼睛|耳朵|鼻子|喉咙|口腔|牙齿|舌头|食管|胃|肠道|肝|胆|脾|肺|心|肾|膀胱|尿道|生殖|泌尿|消化|呼吸|循环|内分泌|免疫|神经系统/g,
    // English medical terms
    /hypertension|hypotension|blood pressure|diabetes|heart disease|stroke|tumor|cancer|infection|inflammation|allergy|headache|abdominal pain|chest pain|fever|cough|diarrhea|vomiting|anemia|fracture|depression|anxiety|insomnia|gout|asthma|pneumonia|hepatitis|nephritis|gastritis|enteritis|cold|flu|measles|chickenpox|eczema|psoriasis|vitiligo|appendicitis|pancreatitis|thyroid|adrenal|prostate|breast|ovary|uterus|cervix|lung cancer|liver cancer|stomach cancer|colon cancer|breast cancer|thyroid cancer|leukemia|lymphoma|brain infarction|myocardial infarction|angina|arrhythmia|cardiomyopathy|coronary disease|arteriosclerosis|varicose|thrombosis|embolism|hemorrhage|platelet|leukocyte|erythrocyte|hemoglobin|blood sugar|blood lipid|cholesterol|uric acid|creatinine|transaminase|bilirubin|protein|antibody|antigen|vaccine|antibiotic|hormone|insulin|antihypertensive|antidiabetic|analgesic|sedative|anesthetic|vitamin|mineral|nutrition|diet|exercise|sleep|psychology|mental|nerve|muscle|bone|joint|ligament|skin|hair|nail|eye|ear|nose|throat|oral|tooth|tongue|esophagus|intestine|liver|gallbladder|spleen|lung|heart|kidney|bladder|urethra|reproductive|urinary|digestive|respiratory|circulatory|endocrine|immune|nervous system/gi
  ];

  const keywords = [];

  // Extract matches from patterns
  for (const pattern of medicalPatterns) {
    const matches = text.match(pattern);
    if (matches) {
      keywords.push(...matches.slice(0, 5));
    }
  }

  // Also extract significant words (length > 3, not common words)
  const commonWords = ['的', '是', '在', '有', '和', '与', '或', '不', '这', '那', 'the', 'is', 'are', 'was', 'were', 'have', 'has', 'had', 'and', 'or', 'not', 'this', 'that', 'with', 'for', 'from', 'to', 'of', 'in', 'on', 'at', 'by'];
  const words = text.split(/\s+/).filter(w =>
    w.length > 3 && !commonWords.includes(w.toLowerCase())
  );

  // Combine and dedupe
  const allKeywords = [...new Set([...keywords, ...words.slice(0, 5)])];
  return allKeywords.slice(0, 10);
}

/**
 * Ingest text into knowledge base
 * @param {string} text - Medical text content
 * @param {string} source - Source identifier (manual, wikipedia, upload)
 * @returns {Promise<object>} { chunksAdded, totalChunks, keywords }
 */
async function ingest(text, source = 'manual') {
  ensureKB();
  const kb = loadKB();

  // Chunk the text
  const rawChunks = chunkText(text);

  // Extract keywords for each chunk and store
  const newChunks = [];
  for (const chunk of rawChunks) {
    const keywords = await extractKeywords(chunk.text);

    newChunks.push({
      id: 'kb_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      text: chunk.text,
      keywords,
      source,
      createdAt: new Date().toISOString()
    });
  }

  // Append to KB
  kb.push(...newChunks);
  saveKB(kb);

  // Collect all keywords
  const allKeywords = newChunks.flatMap(c => c.keywords);

  return {
    chunksAdded: newChunks.length,
    totalChunks: kb.length,
    keywords: [...new Set(allKeywords)].slice(0, 20)
  };
}

/**
 * Retrieve relevant chunks for a query
 * Architecture: Keyword overlap scoring (Jaccard-like), no API calls
 * @param {string} query - User query
 * @param {number} topK - Number of chunks to return
 * @returns {array} Top K matching chunks with scores
 */
function retrieve(query, topK = 3) {
  const kb = loadKB();
  if (kb.length === 0) return [];

  // Extract keywords from query (simple, no API)
  const queryKeywords = extractKeywordsSimple(query);

  // Score each chunk by keyword overlap
  const scored = kb.map(chunk => {
    const chunkKeywords = chunk.keywords || [];
    const intersection = queryKeywords.filter(k =>
      chunkKeywords.some(ck => ck.toLowerCase().includes(k.toLowerCase()) || k.toLowerCase().includes(ck.toLowerCase()))
    );
    const union = [...new Set([...queryKeywords, ...chunkKeywords])];
    const score = union.length > 0 ? intersection.length / union.length : 0;

    return {
      ...chunk,
      score,
      matchedKeywords: intersection
    };
  });

  // Sort by score, return top K
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).filter(c => c.score > 0);
}

/**
 * Hallucination guard - check response against retrieved chunks
 * @param {string} responseText - Agent's response
 * @param {array} retrievedChunks - Chunks used as context
 * @returns {object} { passed: boolean, contradictions: [], requiresReview: boolean }
 */
function hallucinationCheck(responseText, retrievedChunks) {
  if (!retrievedChunks || retrievedChunks.length === 0) {
    return { passed: true, contradictions: [], requiresReview: false };
  }

  const contradictions = [];
  const responseLower = responseText.toLowerCase();

  // Check for common hallucination patterns:
  // 1. Specific drug dosages that differ from chunks
  // 2. Specific conditions not mentioned in context
  // 3. Absolute statements that contradict uncertainty in chunks

  for (const chunk of retrievedChunks) {
    const chunkLower = chunk.text.toLowerCase();

    // Check for dosage mentions (numbers with units)
    const dosagePattern = /(\d+[-\d]*\s*(mg|ml|g|毫克|毫升|克|片|次|天))/gi;
    const responseDosages = responseLower.match(dosagePattern) || [];
    const chunkDosages = chunkLower.match(dosagePattern) || [];

    // If response mentions specific dosage not in chunk, flag
    for (const dosage of responseDosages) {
      if (!chunkDosages.some(cd => cd.includes(dosage.split(/\s/)[0]))) {
        contradictions.push({
          type: 'dosage_not_in_source',
          detail: dosage,
          sourceChunk: chunk.id
        });
      }
    }
  }

  // Determine if review is needed
  const requiresReview = contradictions.length > 0;

  return {
    passed: contradictions.length === 0,
    contradictions,
    requiresReview
  };
}

/**
 * Build RAG context string for injection into system prompt
 * @param {array} chunks - Retrieved chunks
 * @returns {string} Formatted context block
 */
function buildRAGContext(chunks) {
  if (!chunks || chunks.length === 0) return '';

  let context = '\n\n## 参考资料（仅供参考，请结合患者实际情况判断）\n';
  context += '以下是从医学知识库中检索的相关资料，请参考这些信息进行分析，但不要完全依赖：\n\n';

  for (let i = 0; i < chunks.length; i++) {
    context += `### 参考资料 ${i + 1}\n`;
    context += chunks[i].text + '\n';
    context += `（来源：${chunks[i].source}，关键词：${chunks[i].keywords?.slice(0, 5).join('、') || '未知'}）\n\n`;
  }

  context += '**重要提醒：以上资料仅供参考，请以临床实际情况和医生诊断为准。**\n';

  return context;
}

/**
 * Get knowledge base stats
 * @returns {object} { totalChunks, sources, lastUpdate, topKeywords }
 */
function getStats() {
  const kb = loadKB();

  const sources = {};
  const keywordCounts = {};

  for (const chunk of kb) {
    sources[chunk.source] = (sources[chunk.source] || 0) + 1;
    for (const kw of (chunk.keywords || [])) {
      keywordCounts[kw] = (keywordCounts[kw] || 0) + 1;
    }
  }

  const topKeywords = Object.entries(keywordCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([kw, count]) => ({ keyword: kw, count }));

  return {
    totalChunks: kb.length,
    sources,
    lastUpdate: kb.length > 0 ? kb[kb.length - 1].createdAt : null,
    topKeywords
  };
}

module.exports = {
  ingest,
  retrieve,
  hallucinationCheck,
  buildRAGContext,
  getStats,
  loadKB,
  saveKB,
  KB_FILE,
  CHUNK_SIZE,
  CHUNK_OVERLAP
};