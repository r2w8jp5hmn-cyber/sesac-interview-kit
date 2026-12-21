'use strict';
const db = require('../lib/db');

/** POST /api/review { merchant_id, nickname, text } — 한줄 메모 추가 */
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return db.err(res, 'POST 요청만 받아요.', 405);
  const d = db.payload(req);
  const nickname = db.cleanText(d.nickname, db.MAX_NICK);
  const text = db.cleanText(d.text, db.MAX_REVIEW);
  const mid = db.parseMid(d.merchant_id);
  if (!nickname) return db.err(res, '닉네임을 먼저 입력해 주세요.');
  if (!text) return db.err(res, '리뷰 내용을 입력해 주세요.');
  if (mid === null) return db.err(res, '매장을 찾을 수 없어요.', 404);
  try {
    const out = await db.withWrite(async function (client) {
      if (!(await db.merchantExists(client, mid))) return { error: '매장을 찾을 수 없어요.', code: 404 };
      await client.query(
        'INSERT INTO reviews(merchant_id,nickname,text,user_key,created_at) VALUES ($1,$2,$3,$4,$5)',
        [mid, nickname, text, db.userKey(req, nickname), db.nowIso()]
      );
      const outObj = { ok: true };
      await db.attachLoad(client, outObj);
      return outObj;
    });
    if (out.error) return db.err(res, out.error, out.code);
    return db.send(res, 200, out);
  } catch (e) {
    return db.serverError(res, e);
  }
};
