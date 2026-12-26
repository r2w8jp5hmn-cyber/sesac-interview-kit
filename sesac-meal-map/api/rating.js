'use strict';
const db = require('../lib/db');

/** POST /api/rating { merchant_id, score, nickname?, name? } — 1~5 별점 (기기 키당 매장 1개, 다시 누르면 수정)
 *  닉네임은 선택 — 없으면 '익명'. 기기 구분은 X-User 헤더(또는 본문 client_id) → db.clientKey
 *  v15: 이름(명단의 동기 이름)을 고른 상태면 name 을 함께 받아 ratings.person_name 에 기록한다
 *       → 같은 이름을 고르면 다른 기기에서도 '가본 곳'에 이어서 보인다. 이름은 선택 사항(없으면 익명 그대로) */
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return db.err(res, 'POST 요청만 받아요.', 405);
  const d = db.payload(req);
  const rawName = db.cleanText(d.name, 20);
  let person = '';
  if (rawName) {
    person = db.rosterName(rawName);
    if (!person) return db.err(res, '명단에 없는 이름이에요.');
  }
  const nickname = person || db.cleanText(d.nickname, db.MAX_NICK) || '익명';
  const mid = db.parseMid(d.merchant_id);
  const raw = d.score;
  const score = (typeof raw === 'number' || typeof raw === 'string') ? Number(raw) : NaN;
  if (!Number.isInteger(score) || score < 1 || score > 5) return db.err(res, '별점은 1~5점 사이로 남겨 주세요.');
  if (mid === null) return db.err(res, '매장을 찾을 수 없어요.', 404);
  try {
    const out = await db.withWrite(async function (client) {
      if (!(await db.merchantExists(client, mid))) return { error: '매장을 찾을 수 없어요.', code: 404 };
      await client.query(
        'INSERT INTO ratings(merchant_id,user_key,nickname,person_name,score,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$6)' +
        ' ON CONFLICT (merchant_id,user_key) DO UPDATE SET nickname=EXCLUDED.nickname,' +
        " person_name=CASE WHEN EXCLUDED.person_name <> '' THEN EXCLUDED.person_name ELSE ratings.person_name END," +
        ' score=EXCLUDED.score, updated_at=EXCLUDED.updated_at',
        [mid, db.clientKey(req, d, '익명'), nickname, person, score, db.nowIso()]
      );
      const agg = (await client.query(
        'SELECT AVG(score)::float AS a, COUNT(*)::int AS c FROM ratings WHERE merchant_id=$1',
        [mid]
      )).rows[0];
      const outObj = {
        ok: true,
        score: score,
        name: person,
        avg: Math.round((agg && agg.a ? agg.a : 0) * 100) / 100,
        count: agg ? agg.c : 0,
      };
      await db.attachLoad(client, outObj);
      return outObj;
    });
    if (out.error) return db.err(res, out.error, out.code);
    return db.send(res, 200, out);
  } catch (e) {
    return db.serverError(res, e);
  }
};
