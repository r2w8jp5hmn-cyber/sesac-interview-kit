'use strict';
/**
 * 새싹 금천 식권 맛집 지도 — 공유 DB 레이어 (Neon Postgres).
 *
 * - 모든 상태는 Postgres 테이블(merchants / logs / reviews / reactions / meta)에 저장된다.
 * - 쓰기는 트랜잭션 안에서 처리하고, 같은 트랜잭션에서 meta.version 을 1 올린 뒤 최신 스냅샷을 돌려준다.
 *   → 40명이 동시에 수정해도 행 단위 잠금으로 차례대로 반영되고, 유실이 생기지 않는다.
 * - GET /api/load?v=<version> 은 버전이 그대로면 {v, same:true} 만 돌려준다 (15초 폴링 트래픽 절약).
 */
const { Pool } = require('pg');
const seed = require('./seed.json');

const CAMPUS = {
  name: '새싹 금천캠퍼스',
  address: '서울 금천구 가산로 70',
  lat: 37.4724361540472,
  lon: 126.896108716743,
};
const CATS = ['한식', '중식', '일식', '양식', '분식·간편식', '치킨·피자', '주점', '카페·제과'];
const STATUS_CHARS = ['g', 'b', 'y', 'r'];
const MAX_LOGS_IN_LOAD = 20;
const MAX_REVIEWS_IN_LOAD = 20;
const MAX_NICK = 20;
const MAX_NOTE = 80;
const MAX_REVIEW = 120;
const MAX_NAME = 40;
const MAX_ADDR = 80;
const MAX_MEMO = 80;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS merchants(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  cat INTEGER NOT NULL DEFAULT -1,
  distance_m INTEGER,
  base_status TEXT NOT NULL DEFAULT 'b',
  phone TEXT NOT NULL DEFAULT '',
  memo TEXT NOT NULL DEFAULT '',
  added_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  custom_map_url TEXT NOT NULL DEFAULT '',
  edited_by TEXT NOT NULL DEFAULT '',
  edited_at TEXT NOT NULL DEFAULT '',
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION
);
CREATE TABLE IF NOT EXISTS logs(
  id BIGSERIAL PRIMARY KEY,
  merchant_id INTEGER NOT NULL,
  nickname TEXT NOT NULL,
  status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  user_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_logs_mid ON logs(merchant_id, id);
CREATE TABLE IF NOT EXISTS reviews(
  id BIGSERIAL PRIMARY KEY,
  merchant_id INTEGER NOT NULL,
  nickname TEXT NOT NULL,
  text TEXT NOT NULL,
  user_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reviews_mid ON reviews(merchant_id, id);
CREATE TABLE IF NOT EXISTS reactions(
  merchant_id INTEGER NOT NULL,
  user_key TEXT NOT NULL,
  nickname TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (merchant_id, user_key)
);
`;

let pool = null;

function connectionString() {
  return (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL_NON_POOLING ||
    ''
  );
}

function getPool() {
  if (pool) return pool;
  const cs = connectionString();
  if (!cs) throw new Error('DATABASE_URL 이 설정되지 않았어요.');
  const isLocal = /localhost|127\.0\.0\.1/.test(cs);
  pool = new Pool({
    connectionString: cs,
    max: 2,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
  });
  pool.on('error', function (e) {
    console.error('pg pool error', e && e.message);
  });
  return pool;
}

let readyPromise = null;

/** 최초 요청 시 스키마 생성 + 765곳 시드 (동시 콜드스타트에도 한 번만) */
function ensureReady() {
  if (!readyPromise) {
    readyPromise = initSchema().catch(function (e) {
      readyPromise = null;
      throw e;
    });
  }
  return readyPromise;
}

async function initSchema() {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(82341001)');
    await client.query(SCHEMA);
    const s = await client.query("SELECT value FROM meta WHERE key='seeded'");
    if (s.rowCount === 0) {
      const rows = seed.rows;
      const coords = seed.coords;
      const ids = [], names = [], addrs = [], cats = [], dists = [], bases = [], phones = [], lats = [], lons = [], empties = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const c = coords[String(r[0])];
        ids.push(r[0]); names.push(r[1]); addrs.push(r[2] || ''); cats.push(r[3]);
        dists.push(r[4]); bases.push(r[5]); phones.push(r[6] || '');
        lats.push(c ? c[0] : null); lons.push(c ? c[1] : null);
        empties.push('');
      }
      await client.query(
        'INSERT INTO merchants(id,name,address,cat,distance_m,base_status,phone,memo,added_by,created_at,custom_map_url,edited_by,edited_at,latitude,longitude)' +
        ' SELECT * FROM unnest($1::int[], $2::text[], $3::text[], $4::int[], $5::int[], $6::text[], $7::text[],' +
        ' $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[],' +
        ' $14::double precision[], $15::double precision[])' +
        ' ON CONFLICT (id) DO NOTHING',
        [ids, names, addrs, cats, dists, bases, phones, empties, empties, empties, empties, empties, empties, lats, lons]
      );
      await client.query("INSERT INTO meta(key,value) VALUES('seeded','1') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value");
      await client.query("INSERT INTO meta(key,value) VALUES('seeded_at',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [nowIso()]);
    }
    await client.query("INSERT INTO meta(key,value) VALUES('version','1') ON CONFLICT (key) DO NOTHING");
    await client.query('COMMIT');
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const VERSION_SQL = "UPDATE meta SET value = (value::bigint + 1)::text WHERE key='version' RETURNING value";

async function bumpVersion(client) {
  const r = await client.query(VERSION_SQL);
  return r.rows[0] ? r.rows[0].value : '1';
}

async function currentVersion(client) {
  const r = await client.query("SELECT value FROM meta WHERE key='version'");
  return r.rows[0] ? r.rows[0].value : '1';
}

/** 전체 스냅샷. Flask build_load /api/load 와 같은 JSON + v(버전) */
async function buildLoad(client) {
  const rows = (await client.query(
    'SELECT id,name,address,cat,distance_m,base_status,phone,memo,custom_map_url,latitude,longitude FROM merchants' +
    ' ORDER BY (distance_m IS NULL), distance_m, id'
  )).rows;

  const latest = {};
  for (const r of (await client.query(
    'SELECT DISTINCT ON (merchant_id) merchant_id, status FROM logs ORDER BY merchant_id, id DESC'
  )).rows) {
    latest[r.merchant_id] = r.status;
  }

  const thumbs = {};
  for (const r of (await client.query('SELECT merchant_id, COUNT(*)::int AS c FROM reactions GROUP BY merchant_id')).rows) {
    thumbs[r.merchant_id] = r.c;
  }

  const reviews = {};
  for (const r of (await client.query('SELECT merchant_id, nickname, text, created_at FROM reviews ORDER BY id DESC')).rows) {
    const arr = (reviews[r.merchant_id] = reviews[r.merchant_id] || []);
    if (arr.length < MAX_REVIEWS_IN_LOAD) arr.push([r.nickname, r.text, r.created_at]);
  }

  const logs = {};
  for (const r of (await client.query('SELECT id, merchant_id, status, nickname, note, created_at FROM logs ORDER BY id DESC')).rows) {
    const arr = (logs[r.merchant_id] = logs[r.merchant_id] || []);
    if (arr.length < MAX_LOGS_IN_LOAD) arr.push([r.status, r.nickname, r.note, r.created_at, Number(r.id)]);
  }

  const m = [];
  const dyn = {};
  for (const r of rows) {
    const mid = r.id;
    const cur = latest[mid] !== undefined ? latest[mid] : r.base_status;
    m.push([mid, r.name, r.address, r.cat, r.distance_m, cur, r.phone, r.base_status, r.latitude, r.longitude]);
    const d = {};
    if (thumbs[mid]) d.k = thumbs[mid];
    if (reviews[mid]) d.rv = reviews[mid];
    if (logs[mid]) d.lg = logs[mid];
    if (r.memo) d.memo = r.memo;
    if (r.custom_map_url) d.mu = r.custom_map_url;
    if (Object.keys(d).length) dyn[String(mid)] = d;
  }
  const v = await currentVersion(client);
  return { campus: CAMPUS, cats: CATS, m: m, dyn: dyn, v: v };
}

/**
 * 최신 스냅샷 조회. since(문자열)가 현재 버전과 같으면 { v, same: true } 만 돌려준다.
 * REPEATABLE READ 읽기 전용 트랜잭션으로 데이터와 버전을 같은 시점 기준으로 읽는다.
 */
async function readLoad(since) {
  await ensureReady();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const v = await currentVersion(client);
    if (since && String(since) === String(v)) {
      await client.query('COMMIT');
      return { v: v, same: true };
    }
    const load = await buildLoad(client);
    await client.query('COMMIT');
    return load;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
}

/** 쓰기 트랜잭션 헬퍼: fn(client) → 결과값. fn 안에서 attachLoad(client, out) 로 최신 스냅샷을 붙인다.
 *  fn 이 { error, code } 를 돌려주면 트랜잭션을 롤백한다. */
async function withWrite(fn) {
  await ensureReady();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    if (out && (out.rollback || out.error)) {
      await client.query('ROLLBACK');
      return out;
    }
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
}

/** 매장 존재 확인 */
async function merchantExists(client, mid) {
  const r = await client.query('SELECT 1 FROM merchants WHERE id=$1', [mid]);
  return r.rowCount > 0;
}

/** 이 user_key 가 👍 누른 매장 id 목록 */
async function readThumbs(uk) {
  const r = await getPool().query('SELECT merchant_id FROM reactions WHERE user_key=$1', [uk]);
  return r.rows.map(function (x) { return x.merchant_id; });
}

/** 수정 화면용 현재 매장 행 */
async function getMerchantForEdit(mid) {
  const r = await getPool().query(
    'SELECT id,address,distance_m,custom_map_url,latitude,longitude FROM merchants WHERE id=$1',
    [mid]
  );
  return r.rows[0] || null;
}

/** 쓰기 직후: 버전 올리고 최신 스냅샷을 만들어 out.load 에 붙인다 */
async function attachLoad(client, out) {
  const v = await bumpVersion(client);
  const load = await buildLoad(client);
  load.v = v;
  out.load = load;
  return out;
}

// ------------------------------------------------------------ helpers

function cleanText(v, maxlen) {
  if (v === null || v === undefined) return '';
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s.slice(0, maxlen);
}

function userKey(req, nickname) {
  const u = String((req.headers && req.headers['x-user']) || '').trim();
  if (u && /^[A-Za-z0-9_-]{8,64}$/.test(u)) return 'u:' + u;
  return 'n:' + String(nickname || '').trim().toLowerCase();
}

/** 요청 본문 (Vercel Node 함수는 JSON 본문을 파싱해 주지만 문자열로 올 때도 대비) */
function payload(req) {
  let d = req.body;
  if (typeof d === 'string') {
    try { d = JSON.parse(d); } catch (_) { d = {}; }
  }
  return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
}

function parseMid(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 2147483647) return null;
  return n;
}

function normalizeMapUrl(raw) {
  let s = cleanText(raw, 500);
  if (!s) return '';
  if (s.indexOf('//') === 0) s = 'https:' + s;
  if (!/^https?:\/\//i.test(s)) {
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(s)) s = 'https://' + s;
    else return null;
  }
  let p;
  try { p = new URL(s); } catch (_) { return null; }
  const host = p.hostname.toLowerCase();
  if (p.protocol !== 'http:' && p.protocol !== 'https:') return null;
  if (!(host === 'naver.me' || host === 'naver.com' || host.endsWith('.naver.com'))) return null;
  return s.slice(0, 500);
}

function haversine(a, b) {
  const R = 6371000.0;
  const rad = function (x) { return (x * Math.PI) / 180; };
  const p1 = rad(a[0]), p2 = rad(b[0]);
  const dphi = p2 - p1;
  const dl = rad(b[1] - a[1]);
  const x = Math.sin(dphi / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

async function geocodeInfo(address) {
  const addr = String(address || '').trim();
  if (!addr) return [null, null, null];
  const q = addr.indexOf('금천') >= 0 ? addr : '서울 금천구 ' + addr;
  let lat = null, lon = null;
  // 1) Photon (komoot) — 무료·키 불필요
  try {
    const ctl = new AbortController();
    const tm = setTimeout(function () { ctl.abort(); }, 4500);
    const r = await fetch('https://photon.komoot.io/api/?limit=1&q=' + encodeURIComponent(q), {
      headers: { 'User-Agent': 'sesac-meal-map/1.0' },
      signal: ctl.signal,
    });
    clearTimeout(tm);
    if (r.ok) {
      const j = await r.json();
      const f = j && j.features && j.features[0];
      if (f && f.geometry && Array.isArray(f.geometry.coordinates)) {
        const c = f.geometry.coordinates;
        if (isFinite(c[1]) && isFinite(c[0])) { lat = Number(c[1]); lon = Number(c[0]); }
      }
    }
  } catch (_) {}
  // 2) Nominatim (OSM) — Photon 실패 시
  if (lat === null) {
    try {
      const ctl = new AbortController();
      const tm = setTimeout(function () { ctl.abort(); }, 4500);
      const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&q=' + encodeURIComponent(q), {
        headers: { 'User-Agent': 'sesac-meal-map/1.0 (sesac class project)' },
        signal: ctl.signal,
      });
      clearTimeout(tm);
      if (r.ok) {
        const j = await r.json();
        if (Array.isArray(j) && j[0] && isFinite(j[0].lat) && isFinite(j[0].lon)) {
          lat = Number(j[0].lat); lon = Number(j[0].lon);
        }
      }
    } catch (_) {}
  }
  if (lat === null || lon === null) return [null, null, null];
  lat = Math.round(lat * 1e6) / 1e6;
  lon = Math.round(lon * 1e6) / 1e6;
  const dist = Math.round(haversine([CAMPUS.lat, CAMPUS.lon], [lat, lon]));
  return [dist, lat, lon];
}

function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(JSON.stringify(obj));
}

function err(res, msg, code) {
  return send(res, code || 400, { ok: false, error: msg });
}

async function serverError(res, e) {
  console.error(e);
  return send(res, 500, { ok: false, error: '서버 오류가 났어요. 잠시 후 다시 시도해 주세요.' });
}

module.exports = {
  CAMPUS, CATS, STATUS_CHARS,
  MAX_NICK, MAX_NOTE, MAX_REVIEW, MAX_NAME, MAX_ADDR, MAX_MEMO,
  ensureReady, readLoad, withWrite, attachLoad, buildLoad, bumpVersion, merchantExists, readThumbs, getMerchantForEdit,
  cleanText, userKey, payload, parseMid, normalizeMapUrl, geocodeInfo, nowIso,
  send, err, serverError,
};
