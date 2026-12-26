'use strict';
const db = require('../lib/db');

/**
 * /api/me — 내 것(기기 X-User / 고른 이름) 조회·변경. 로그인·비밀번호 없음.
 *
 *  GET  /api/me                 → 이 기기가 👍 누른 매장 id 목록 (기존)
 *  GET  /api/me?name=김지수     → 그 이름의 프로필 { favorites, ratings, review_ids, visited, thumbs }
 *       (v15: 찜 · 가본 곳[별점이나 후기를 남긴 매장] · 내 별점 · 내 후기 id — 다른 기기에서 같은 이름을 골라도 이어진다)
 *  POST /api/me { action:'favorite', name, merchant_id, on }  → 찜 켜기/끄기 → { favorites }
 *  POST /api/me { action:'link', name }                       → 이 기기가 이름 없이 남긴 별점·후기를 그 이름에 연결
 */
function deviceUk(req) {
  const u = String((req.headers && req.headers['x-user']) || '').trim();
  return /^[A-Za-z0-9_-]{8,64}$/.test(u) ? 'u:' + u : '';
}

module.exports = async function handler(req, res) {
  if (req.method === 'GET') return getMe(req, res);
  if (req.method === 'POST') return postMe(req, res);
  return db.err(res, 'GET·POST 요청만 받아요.', 405);
};

async function getMe(req, res) {
  const uk = deviceUk(req);
  const q = req.query || {};
  const rawName = q.name != null ? db.cleanText(String(q.name), 20) : '';
  try {
    if (rawName) {
      const name = db.rosterName(rawName);
      if (!name) return db.err(res, '명단에 없는 이름이에요.', 404);
      const profile = await db.readProfile(name, uk);
      return db.send(res, 200, Object.assign({ ok: true }, profile));
    }
    if (!uk) return db.send(res, 200, { ok: true, thumbs: [] });
    await db.ensureReady();
    const out = await db.readThumbs(uk);
    return db.send(res, 200, { ok: true, thumbs: out });
  } catch (e) {
    return db.serverError(res, e);
  }
}

async function postMe(req, res) {
  const d = db.payload(req);
  const action = String(d.action || '').trim();
  const name = db.rosterName(d.name);
  if (!name) return db.err(res, '먼저 내 이름을 선택해 주세요.');
  try {
    if (action === 'favorite') {
      const mid = db.parseMid(d.merchant_id);
      if (mid === null) return db.err(res, '매장을 찾을 수 없어요.', 404);
      const on = d.on === true || d.on === 1 || d.on === 'true' || d.on === '1';
      const favs = await db.setFavorite(name, mid, on);
      if (favs === null) return db.err(res, '매장을 찾을 수 없어요.', 404);
      return db.send(res, 200, { ok: true, name: name, on: on, favorites: favs });
    }
    if (action === 'link') {
      const uk = deviceUk(req);
      if (!uk) return db.err(res, '이 기기에서 남긴 기록을 찾을 수 없어요.');
      const out = await db.withWrite(async function (client) {
        const linked = await db.applyDeviceLink(client, name, uk);
        const o = { ok: true, name: name, linked: linked };
        await db.attachLoad(client, o);
        return o;
      });
      out.profile = await db.readProfile(name, uk);
      return db.send(res, 200, out);
    }
    return db.err(res, '알 수 없는 요청이에요.');
  } catch (e) {
    return db.serverError(res, e);
  }
}
