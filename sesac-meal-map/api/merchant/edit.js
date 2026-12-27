'use strict';
const db = require('../../lib/db');

/** POST /api/merchant/edit { merchant_id, nickname, address?, custom_map_url?, hours?, menu? } — 주소/네이버 지도 링크/영업시간/대표 메뉴 수정 */
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return db.err(res, 'POST 요청만 받아요.', 405);
  const d = db.payload(req);
  const nickname = db.cleanText(d.nickname, db.MAX_NICK);
  const mid = db.parseMid(d.merchant_id);
  if (!nickname) return db.err(res, '닉네임을 먼저 입력해 주세요.');
  if (mid === null) return db.err(res, '매장을 찾을 수 없어요.', 404);

  // 지도 링크 검증은 네트워크 전에
  let newMap;
  if ('custom_map_url' in d) {
    newMap = db.normalizeMapUrl(d.custom_map_url);
    if (newMap === null) return db.err(res, '네이버 지도 링크(map.naver.com 또는 naver.me)만 넣을 수 있어요.');
  }
  // 영업시간(선택) — 빈 문자열이면 사용자 수정값을 지우고 기본(정적) 정보로 되돌린다
  let newHours;
  if ('hours' in d) newHours = db.cleanText(d.hours, db.MAX_HOURS);
  // v16.13: 대표 메뉴(선택) — [[메뉴명, 가격|null], ...] 최대 6개. 빈 목록이면 수정값을 지우고 기본(정적) 메뉴로 되돌린다
  let newMenu;
  if ('menu' in d) {
    const cm = db.cleanMenu(d.menu);
    if (cm.error) return db.err(res, cm.error);
    newMenu = cm.list;
  }

  try {
    await db.ensureReady();
    // 현재 행 읽기 (주소가 바뀔 때만 지오코딩 — 네트워크 대기는 트랜잭션 밖에서)
    const row = await db.getMerchantForEdit(mid);
    if (!row) return db.err(res, '매장을 찾을 수 없어요.', 404);

    let newAddress = row.address;
    let newDist = row.distance_m;
    let newLat = row.latitude;
    let newLon = row.longitude;
    if ('address' in d) {
      const cand = db.cleanText(d.address, db.MAX_ADDR);
      if (cand !== row.address) {
        newAddress = cand;
        if (cand) {
          const geo = await db.geocodeInfo(cand);
          newDist = geo[0]; newLat = geo[1]; newLon = geo[2];
        } else {
          newDist = null; newLat = null; newLon = null;
        }
      }
    }
    let finalMap = row.custom_map_url;
    if (newMap !== undefined) finalMap = newMap;

    let finalHours = row.hours || '';
    let hoursBy = row.hours_by || '';
    let hoursAt = row.hours_at || '';
    if (newHours !== undefined && newHours !== finalHours) {
      finalHours = newHours;
      /* 비우면 수정 기록(누가·언제)도 함께 비운다 → 처음 상태로 완전히 되돌림 */
      hoursBy = finalHours ? nickname : '';
      hoursAt = finalHours ? db.nowIso() : '';
    }

    /* v16.13: 대표 메뉴 — 바뀐 경우에만 저장. 빈 목록이면 수정값을 지우고 기본(정적) 메뉴로 되돌린다 */
    let finalMenuJson = row.menu_json || '';
    let menuBy = row.menu_by || '';
    let menuAt = row.menu_at || '';
    if (newMenu !== undefined) {
      const nextJson = newMenu.length ? JSON.stringify(newMenu) : '';
      if (nextJson !== finalMenuJson) {
        finalMenuJson = nextJson;
        menuBy = finalMenuJson ? nickname : '';
        menuAt = finalMenuJson ? db.nowIso() : '';
      }
    }

    const out = await db.withWrite(async function (client) {
      if (!(await db.merchantExists(client, mid))) return { error: '매장을 찾을 수 없어요.', code: 404 };
      await client.query(
        'UPDATE merchants SET address=$1, distance_m=$2, custom_map_url=$3, edited_by=$4, edited_at=$5, latitude=$6, longitude=$7,' +
        ' hours=$8, hours_by=$9, hours_at=$10, menu_json=$11, menu_by=$12, menu_at=$13 WHERE id=$14',
        [newAddress, newDist, finalMap, nickname, db.nowIso(), newLat, newLon, finalHours, hoursBy, hoursAt, finalMenuJson, menuBy, menuAt, mid]
      );
      const outObj = { ok: true, hours: finalHours, menu: finalMenuJson ? db.parseMenuJson(finalMenuJson) : [] };
      await db.attachLoad(client, outObj);
      return outObj;
    });
    if (out.error) return db.err(res, out.error, out.code);
    return db.send(res, 200, out);
  } catch (e) {
    return db.serverError(res, e);
  }
};
