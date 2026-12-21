'use strict';
const db = require('../lib/db');

/**
 * GET /api/load            → 전체 스냅샷 { campus, cats, m, dyn, v }
 * GET /api/load?v=<버전>   → 그대로면 { v, same: true } 만 (15초 폴링용, 아주 작음)
 */
module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return db.err(res, 'GET 요청만 받아요.', 405);
  try {
    const since = req.query && req.query.v != null ? String(req.query.v) : '';
    const out = await db.readLoad(since);
    return db.send(res, 200, out);
  } catch (e) {
    return db.serverError(res, e);
  }
};
