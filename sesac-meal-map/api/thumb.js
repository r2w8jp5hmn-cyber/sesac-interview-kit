'use strict';
const db = require('../lib/db');

/** POST /api/thumb { merchant_id, nickname } — 👍 토글 (user_key 당 매장 1개) */
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return db.err(res, 'POST 요청만 받아요.', 405);
  const d = db.payload(req);
  const nickname = db.cleanText(d.nickname, db.MAX_NICK);
  const mid = db.parseMid(d.merchant_id);
  if (!nickname) return db.err(res, '닉네임을 먼저 입력해 주세요.');
  if (mid === null) return db.err(res, '매장을 찾을 수 없어요.', 404);
  try {
    const out = await db.withWrite(async function (client) {
      if (!(await db.merchantExists(client, mid))) return { error: '매장을 찾을 수 없어요.', code: 404 };
      const uk = db.userKey(req, nickname);
      const cur = await client.query('SELECT 1 FROM reactions WHERE merchant_id=$1 AND user_key=$2', [mid, uk]);
      let reacted;
      if (cur.rowCount > 0) {
        await client.query('DELETE FROM reactions WHERE merchant_id=$1 AND user_key=$2', [mid, uk]);
        reacted = false;
      } else {
        await client.query(
          'INSERT INTO reactions(merchant_id,user_key,nickname,created_at) VALUES ($1,$2,$3,$4) ON CONFLICT (merchant_id,user_key) DO NOTHING',
          [mid, uk, nickname, db.nowIso()]
        );
        reacted = true;
      }
      const outObj = { ok: true, reacted: reacted };
      await db.attachLoad(client, outObj);
      return outObj;
    });
    if (out.error) return db.err(res, out.error, out.code);
    return db.send(res, 200, out);
  } catch (e) {
    return db.serverError(res, e);
  }
};
