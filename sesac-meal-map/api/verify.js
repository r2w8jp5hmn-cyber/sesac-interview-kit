'use strict';
const db = require('../lib/db');

/** POST /api/verify { merchant_id, nickname, status, note? } → 확인 기록 추가 */
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return db.err(res, 'POST 요청만 받아요.', 405);
  const d = db.payload(req);
  const nickname = db.cleanText(d.nickname, db.MAX_NICK);
  const status = db.cleanText(d.status, 1).toLowerCase();
  const note = db.cleanText(d.note, db.MAX_NOTE);
  const mid = db.parseMid(d.merchant_id);
  if (!nickname) return db.err(res, '닉네임을 먼저 입력해 주세요.');
  if (db.STATUS_CHARS.indexOf(status) < 0) return db.err(res, '상태 값이 올바르지 않아요.');
  if (mid === null) return db.err(res, '매장을 찾을 수 없어요.', 404);
  try {
    const out = await db.withWrite(async function (client) {
      if (!(await db.merchantExists(client, mid))) return { error: '매장을 찾을 수 없어요.', code: 404 };
      const ins = await client.query(
        'INSERT INTO logs(merchant_id,nickname,status,note,user_key,created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [mid, nickname, status, note, db.userKey(req, nickname), db.nowIso()]
      );
      const outObj = { ok: true, log_id: Number(ins.rows[0].id) };
      await db.attachLoad(client, outObj);
      return outObj;
    });
    if (out.error) return db.err(res, out.error, out.code);
    return db.send(res, 200, out);
  } catch (e) {
    return db.serverError(res, e);
  }
};
