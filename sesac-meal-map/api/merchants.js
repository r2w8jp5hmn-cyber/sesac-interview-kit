'use strict';
const db = require('../lib/db');

/** POST /api/merchants { nickname, name, address?, category, status, note? } — 신규 매장 추가 */
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return db.err(res, 'POST 요청만 받아요.', 405);
  const d = db.payload(req);
  const nickname = db.cleanText(d.nickname, db.MAX_NICK);
  const name = db.cleanText(d.name, db.MAX_NAME);
  const address = db.cleanText(d.address, db.MAX_ADDR);
  let category = db.cleanText(d.category, 20);
  const status = db.cleanText(d.status, 1).toLowerCase();
  const memo = db.cleanText(d.note != null ? d.note : d.memo, db.MAX_MEMO);
  if (!nickname) return db.err(res, '닉네임을 먼저 입력해 주세요.');
  if (!name) return db.err(res, '매장명을 입력해 주세요.');
  if (status !== 'g' && status !== 'r') return db.err(res, '초기 상태는 비플식권 성공 또는 결제 거절 중에 골라 주세요.');
  if (db.CATS.indexOf(category) < 0) category = '한식';
  const catIdx = db.CATS.indexOf(category);
  try {
    // 주소 → 좌표/거리 (실패해도 매장은 등록)
    let geo = [null, null, null];
    if (address) geo = await db.geocodeInfo(address);
    const dist = geo[0], glat = geo[1], glon = geo[2];
    const out = await db.withWrite(async function (client) {
      // 동시 추가 시 id 충돌 방지: 추가 전용 잠금으로 직렬화
      await client.query('SELECT pg_advisory_xact_lock(82341002)');
      const mx = await client.query('SELECT COALESCE(MAX(id),0) AS m FROM merchants');
      const newId = Number(mx.rows[0].m) + 1;
      await client.query(
        'INSERT INTO merchants(id,name,address,cat,distance_m,base_status,phone,memo,added_by,created_at,custom_map_url,edited_by,edited_at,latitude,longitude)' +
        " VALUES ($1,$2,$3,$4,$5,$6,'',$7,$8,$9,'','','',$10,$11)",
        [newId, name, address, catIdx, dist, status, memo, nickname, db.nowIso(), glat, glon]
      );
      const outObj = { ok: true, id: newId, distance_m: dist };
      await db.attachLoad(client, outObj);
      return outObj;
    });
    if (out.error) return db.err(res, out.error, out.code);
    return db.send(res, 200, out);
  } catch (e) {
    return db.serverError(res, e);
  }
};
