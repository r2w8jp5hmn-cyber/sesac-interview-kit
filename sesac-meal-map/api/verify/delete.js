'use strict';
const db = require('../../lib/db');

/** POST /api/verify/delete { merchant_id, nickname, log_id } — 상세 화면의 '최근 확인 기록'에서 본인 기록 삭제 */
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return db.err(res, 'POST 요청만 받아요.', 405);
  const d = db.payload(req);
  const nickname = db.cleanText(d.nickname, db.MAX_NICK);
  const mid = db.parseMid(d.merchant_id);
  const logId = db.parseMid(d.log_id);
  if (!nickname) return db.err(res, '닉네임을 먼저 입력해 주세요.');
  if (logId === null) return db.err(res, '삭제할 기록이 올바르지 않아요.');
  if (mid === null) return db.err(res, '매장을 찾을 수 없어요.', 404);
  try {
    const out = await db.withWrite(async function (client) {
      if (!(await db.merchantExists(client, mid))) return { error: '매장을 찾을 수 없어요.', code: 404 };
      const row = await client.query(
        'SELECT id FROM logs WHERE id=$1 AND merchant_id=$2 AND user_key=$3',
        [logId, mid, db.userKey(req, nickname)]
      );
      if (row.rowCount === 0) return { error: '삭제할 기록을 찾을 수 없어요. 본인이 남긴 기록만 지울 수 있어요.', code: 404 };
      await client.query('DELETE FROM logs WHERE id=$1', [logId]);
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
