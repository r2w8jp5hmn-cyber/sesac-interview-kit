'use strict';
const db = require('../lib/db');

/**
 * POST /api/event
 * 행동 로그 1건(또는 최대 20건 배열)을 events 테이블에 저장한다.
 * body: { user_key, session_id, event_name, merchant_id?, meta? }
 * navigator.sendBeacon 은 text/plain 문자열로 올 수 있어 문자열 본문도 JSON 으로 파싱한다.
 * 화이트리스트에 없는 event_name 은 거절하고, 저장은 UI를 막지 않도록 가볍게 처리한다.
 */
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return db.err(res, 'POST 요청만 받아요.', 405);

  let body = req.body;
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { body = null; }
  }
  if (body == null || typeof body !== 'object') return db.err(res, '요청 본문이 올바르지 않아요.');

  const isBatch = Array.isArray(body);
  const raw = isBatch ? body.slice(0, db.MAX_EVENTS_BATCH) : [body];
  if (!raw.length) return db.err(res, '저장할 이벤트가 없어요.');

  const rows = [];
  for (const item of raw) {
    const ev = db.cleanEvent(item);
    if (ev) rows.push(ev);
  }
  if (!rows.length) {
    // 배열 batch 중 잘못된 항목이 섞였을 때는 유효한 것만 저장, 전부 무효면 400
    return isBatch
      ? db.err(res, '저장할 수 있는 이벤트가 없어요.')
      : db.err(res, '허용되지 않은 event_name 이에요.');
  }

  try {
    await db.insertEvents(rows);
    return db.send(res, 200, { ok: true });
  } catch (e) {
    return db.serverError(res, e);
  }
};
