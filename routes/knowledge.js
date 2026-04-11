/**
 * Knowledge Routes - Phase 1 Architecture
 *
 * Provides API endpoints for knowledge base management:
 * - POST /api/knowledge/ingest - Ingest medical text content
 * - GET /api/knowledge/stats - Get KB statistics
 * - GET /api/knowledge/search - Search KB (admin/testing)
 */

const express = require('express');
const { ingest, retrieve, getStats } = require('../agent/knowledge-base');

const router = express.Router();

/**
 * POST /api/knowledge/ingest
 * Accepts text/plain medical content for ingestion
 *
 * Request body: raw text (Content-Type: text/plain)
 * or JSON: { text: "...", source: "manual|upload|wikipedia" }
 *
 * Response: { success, chunksAdded, totalChunks, keywords }
 */
router.post('/ingest', async (req, res) => {
  try {
    // Accept both text/plain and JSON
    let text;
    let source = 'manual';

    if (req.is('text/plain')) {
      text = req.body;
    } else if (req.is('application/json')) {
      text = req.body.text;
      source = req.body.source || 'manual';
    } else {
      // Try to parse as text anyway
      text = typeof req.body === 'string' ? req.body : req.body?.text;
    }

    if (!text || typeof text !== 'string' || text.trim().length < 50) {
      return res.status(400).json({
        error: '请提供至少50个字符的医学文本内容',
        safe_message: '知识导入失败：内容太短或格式不正确'
      });
    }

    // Ingest the text
    const result = await ingest(text.trim(), source);

    res.json({
      success: true,
      chunksAdded: result.chunksAdded,
      totalChunks: result.totalChunks,
      keywords: result.keywords,
      message: `成功导入 ${result.chunksAdded} 个知识片段`
    });

  } catch (error) {
    console.error('[Knowledge] Ingest error:', error.message);
    res.status(500).json({
      error: '知识导入失败',
      safe_message: '知识导入过程中发生错误，请稍后重试'
    });
  }
});

/**
 * GET /api/knowledge/stats
 * Returns knowledge base statistics
 *
 * Response: { totalChunks, sources, lastUpdate, topKeywords }
 */
router.get('/stats', (req, res) => {
  try {
    const stats = getStats();
    res.json({
      success: true,
      ...stats
    });
  } catch (error) {
    res.status(500).json({
      error: '获取统计信息失败',
      safe_message: '无法获取知识库统计信息'
    });
  }
});

/**
 * GET /api/knowledge/search
 * Search knowledge base (for admin/testing)
 *
 * Query params: q (search query), limit (max results, default 5)
 *
 * Response: { success, results: [{ id, text, keywords, score, source }] }
 */
router.get('/search', (req, res) => {
  try {
    const query = req.query.q;
    const limit = parseInt(req.query.limit, 10) || 5;

    if (!query || query.trim().length < 2) {
      return res.status(400).json({
        error: '请提供搜索关键词',
        safe_message: '搜索失败：关键词太短'
      });
    }

    const results = retrieve(query, limit);

    res.json({
      success: true,
      query,
      count: results.length,
      results: results.map(r => ({
        id: r.id,
        text: r.text.slice(0, 200) + (r.text.length > 200 ? '...' : ''),
        keywords: r.keywords,
        score: r.score,
        matchedKeywords: r.matchedKeywords,
        source: r.source
      }))
    });

  } catch (error) {
    res.status(500).json({
      error: '搜索失败',
      safe_message: '知识库搜索过程中发生错误'
    });
  }
});

/**
 * DELETE /api/knowledge/clear
 * Clear all knowledge base (admin only)
 *
 * Response: { success, message }
 */
router.delete('/clear', (req, res) => {
  try {
    const { saveKB } = require('../agent/knowledge-base');
    saveKB([]);

    res.json({
      success: true,
      message: '知识库已清空'
    });
  } catch (error) {
    res.status(500).json({
      error: '清空失败',
      safe_message: '无法清空知识库'
    });
  }
});

module.exports = router;