'use strict';
const db = require('../lib/db');

/**
 * /api/review  (Hobby 함수 한도 12개를 지키기위해 삭제도 같은 파일의 DELETE 로 처리)
 *   POST   { merchant_id, text, nickname?, name? } — 한줄 메모 추가
 *          닉네임은 선택 — 없으면 '익명'. main 처럼 nickname 을 보내면 그 이름 그대로 저장된다.
 *          v15: name(명단의 동기 이름)을 함께 보내면 nickname·person_name 에 그 이름을 기록해
 *               같은 이름을 고르면 다른 기기에서도 '가본 곳'에 이어서 보인다.
 *   DELETE { review_id }                    — 본인이 남긴 후기만 삭제 (X-User/client_id 의 user_key 일치)
 */
module.exports = async function handler(req, res) {
  if (req.method === 'DELETE') return deleteReview(req, res);
  if (req.method !== 'POST') return db.err(res, 'POST·DELETE 요청만 받아요.', 405);
  const d = db.payload(req);
  const rawName = db.cleanText(d.name, 20);
  let person = '';
  if (rawName) {
    person = db.rosterName(rawName);
    if (!person) return db.err(res, '명단에 없는 이름이에요.');
  }
  const nickname = person || db.cleanText(d.nickname, db.MAX_NICK) || '익명';
  const text = db.cleanText(d.text, db.MAX_REVIEW);
  const mid = db.parseMid(d.merchant_id);
  if (!text) return db.err(res, '리뷰 내용을 입력해 주세요.');
  if (mid === null) return db.err(res, '매장을 찾을 수 없어요.', 404);
  try {
    const out = await db.withWrite(async function (client) {
      if (!(await db.merchantExists(client, mid))) return { error: '매장을 찾을 수 없어요.', code: 404 };
      const ins = await client.query(
        'INSERT INTO reviews(merchant_id,nickname,text,user_key,person_name,created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [mid, nickname, text, db.clientKey(req, d, nickname), person, db.nowIso()]
      );
      const outObj = { ok: true, review_id: Number(ins.rows[0].id), name: person };
      await db.attachLoad(client, outObj);
      return outObj;
    });
    if (out.error) return db.err(res, out.error, out.code);
    return db.send(res, 200, out);
  } catch (e) {
    return db.serverError(res, e);
  }
};

async function deleteReview(req, res) {
  const d = db.payload(req);
  const rid = db.parseMid(d.review_id != null ? d.review_id : d.id);
  if (rid === null) return db.err(res, '삭제할 후기를 찾을 수 없어요.', 404);
  const uk = db.clientKey(req, d, '익명');
  try {
    const out = await db.withWrite(async function (client) {
      const row = await client.query('SELECT user_key FROM reviews WHERE id=$1', [rid]);
      if (row.rowCount === 0) return { error: '후기를 찾을 수 없어요.', code: 404 };
      if (row.rows[0].user_key !== uk) return { error: '내가 남긴 후기만 삭제할 수 있어요.', code: 403 };
      await client.query('DELETE FROM reviews WHERE id=$1 AND user_key=$2', [rid, uk]);
      const outObj = { ok: true, deleted: rid };
      await db.attachLoad(client, outObj);
      return outObj;
    });
    if (out.error) return db.err(res, out.error, out.code);
    return db.send(res, 200, out);
  } catch (e) {
    return db.serverError(res, e);
  }
}
