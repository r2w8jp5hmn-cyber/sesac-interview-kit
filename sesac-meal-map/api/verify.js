'use strict';
const db = require('../lib/db');

/**
 * POST /api/verify
 *   { merchant_id, nickname, status, note? }          → 확인 기록 추가 (status: g/r/c … STATUS_CHARS)
 *   { merchant_id, nickname, action: 'revert' }       → v15.1: 직전 유효 상태로 1탭 되돌리기
 *
 * revert 동작 (append-only 원칙 유지 · 남의 기록은 지우지 않는다)
 *  1) 맨 위(현재 상태) 기록이 이 기기(user_key)의 것이면, 현재 상태와 같은 내 기록을 연속으로 지워
 *     그 전 상태(없으면 기본 base_status)로 복원한다. — 내가 테스트로 누른 기록의 진짜 되돌리기
 *  2) 그것만으로 상태가 바뀌지 않으면(맨 위가 다른 사람 기록이거나 같은 상태가 더 남아 있으면)
 *     현재 상태와 다른 가장 최근 기록(없으면 base_status)을 note='되돌리기' 기록으로 추가한다.
 *  두 경우 모두 meta.version 이 올라가고 최신 스냅샷(load)을 돌려준다.
 */
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return db.err(res, 'POST 요청만 받아요.', 405);
  const d = db.payload(req);
  const nickname = db.cleanText(d.nickname, db.MAX_NICK);
  const mid = db.parseMid(d.merchant_id);
  const action = db.cleanText(d.action, 20).toLowerCase();
  if (!nickname) return db.err(res, '닉네임을 먼저 입력해 주세요.');

  if (action === 'revert') {
    if (mid === null) return db.err(res, '매장을 찾을 수 없어요.', 404);
    try {
      const out = await db.withWrite(async function (client) {
        const mr = await client.query('SELECT base_status FROM merchants WHERE id=$1', [mid]);
        if (mr.rowCount === 0) return { error: '매장을 찾을 수 없어요.', code: 404 };
        const rawBase = String(mr.rows[0].base_status || '');
        const base = db.STATUS_CHARS.indexOf(rawBase) >= 0 ? rawBase : 'b';
        const uk = db.userKey(req, nickname);
        const rows = (await client.query(
          'SELECT id, status, note, user_key FROM logs WHERE merchant_id=$1 ORDER BY id DESC',
          [mid]
        )).rows;
        const current = rows.length ? rows[0].status : base;
        if (current === base) return { error: '이미 기본 상태예요. 되돌릴 기록이 없어요.', code: 400 };

        /* 1) 맨 위의 내 기록(현재 상태와 같은 것)을 연속으로 제거 */
        let removed = 0;
        let rest = rows;
        while (rest.length && rest[0].status === current && rest[0].user_key === uk) {
          removed++;
          rest = rest.slice(1);
        }
        if (removed > 0) {
          const ids = rows.slice(0, removed).map(function (r) { return r.id; });
          await client.query('DELETE FROM logs WHERE merchant_id=$1 AND id = ANY($2::bigint[])', [mid, ids]);
          const afterUndo = rest.length ? rest[0].status : base;
          if (afterUndo !== current) {
            const outObj = { ok: true, reverted: true, mode: 'undo', removed: removed, from: current, status: afterUndo };
            await db.attachLoad(client, outObj);
            return outObj;
          }
        }

        /* 2) 다른 기록이 남아 상태가 그대로면 → 직전 유효 상태(현재와 다른 최근 기록, 없으면 base)로 복원 기록 추가 */
        let prev = base;
        for (let i = 0; i < rest.length; i++) {
          if (rest[i].status !== current) { prev = rest[i].status; break; }
        }
        if (prev === current) return { error: '되돌릴 이전 상태가 없어요.', code: 400 };
        const ins = await client.query(
          'INSERT INTO logs(merchant_id,nickname,status,note,user_key,created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
          [mid, nickname, prev, '되돌리기', uk, db.nowIso()]
        );
        const outObj = {
          ok: true, reverted: true, mode: removed > 0 ? 'undo+restore' : 'restore',
          removed: removed, log_id: Number(ins.rows[0].id), from: current, status: prev,
        };
        await db.attachLoad(client, outObj);
        return outObj;
      });
      if (out.error) return db.err(res, out.error, out.code);
      return db.send(res, 200, out);
    } catch (e) {
      return db.serverError(res, e);
    }
  }

  const status = db.cleanText(d.status, 1).toLowerCase();
  const note = db.cleanText(d.note, db.MAX_NOTE);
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
