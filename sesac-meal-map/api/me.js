'use strict';
const db = require('../lib/db');

/** GET /api/me (X-User 헤더 = 이 기기의 고유 user_key) → 내가 👍 누른 매장 id 목록 */
module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return db.err(res, 'GET 요청만 받아요.', 405);
  const u = String((req.headers && req.headers['x-user']) || '').trim();
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(u)) return db.send(res, 200, { ok: true, thumbs: [] });
  try {
    await db.ensureReady();
    const out = await db.readThumbs('u:' + u);
    return db.send(res, 200, { ok: true, thumbs: out });
  } catch (e) {
    return db.serverError(res, e);
  }
};
