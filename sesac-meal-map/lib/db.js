'use strict';
/**
 * 새싹 금천 식권 맛집 지도 — 공유 DB 레이어 (Neon Postgres).
 *
 * - 모든 상태는 Postgres 테이블(merchants / logs / reviews / reactions / ratings / meta)에 저장된다.
 * - ratings(1~5 별점)는 v2 프리뷰에서 추가한 가산 전용 테이블 — 기존 테이블은 건드리지 않는다.
 *   dyn 의 rt([평균, 인원])·rc(후기 수)도 새로 붙인 선택 키라 기존 앱(main)은 그대로 무시한다.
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
/* g 비플식권 성공 · b 제로페이 결제 · y 가맹점 등록 · r 결제 거절 · c 문 닫음(제보) */
const STATUS_CHARS = ['g', 'b', 'y', 'r', 'c'];
const MAX_LOGS_IN_LOAD = 20;
const MAX_REVIEWS_IN_LOAD = 20;
const MAX_NICK = 20;
const MAX_NOTE = 80;
const MAX_REVIEW = 120;
const MAX_NAME = 40;
const MAX_ADDR = 80;
const MAX_MEMO = 80;
const MAX_HOURS = 60;
/* v16.13: 대표 메뉴 수정 — 메뉴명 30자 · 가격 0~1,000,000원(정수, 0/빈값=가격 없음) · 최대 6개 */
const MAX_MENU_ITEMS = 6;
const MAX_MENU_NAME = 30;
const MAX_MENU_PRICE = 1000000;

/* v15: 새싹 금천 동기 명단(가나다순) — 좌석표 39명.
   마니또 앱(manitto-ping.vercel.app)은 이름+개인 PIN 로그인 뒤에만 명단이 보여 공개 목록을 읽지 못했다.
   이름 선택(찜·가본 곳 이어보기)의 허용 목록이기도 하다. */
const ROSTER = [
  '강신욱', '김남영', '김도현', '김재겸', '김지수', '김진민', '김혜인', '문경수', '박유안', '박현준',
  '백두현', '백원중', '변지원', '서준혁', '신채현', '안강현', '안재연', '엄서윤', '유현서', '윤로운',
  '이규빈', '이상원', '이서윤', '이종명', '이종석', '이진권', '이태현', '이홍길', '임성민', '장은서',
  '전재헌', '정민수', '조영', '최대한', '한정원', '허가림', '홍주영', '황동명', '황세은',
];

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
  longitude DOUBLE PRECISION,
  hours TEXT NOT NULL DEFAULT '',
  hours_by TEXT NOT NULL DEFAULT '',
  hours_at TEXT NOT NULL DEFAULT '',
  menu_json TEXT NOT NULL DEFAULT '',
  menu_by TEXT NOT NULL DEFAULT '',
  menu_at TEXT NOT NULL DEFAULT ''
);
-- 기존 테이블(이미 만들어진 DB)에도 영업시간 컬럼을 가산한다(하위 호환 · 기본값 '')
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS hours TEXT NOT NULL DEFAULT '';
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS hours_by TEXT NOT NULL DEFAULT '';
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS hours_at TEXT NOT NULL DEFAULT '';
-- v16.13: 대표 메뉴 수정값(JSON 배열 [[메뉴명, 가격|null], ...]) · 수정한 사람 · 수정 시각
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS menu_json TEXT NOT NULL DEFAULT '';
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS menu_by TEXT NOT NULL DEFAULT '';
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS menu_at TEXT NOT NULL DEFAULT '';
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
  person_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
-- v15 가산 컬럼: 이름을 고른 사람이 남긴 별점·후기에 이름(person_name)을 함께 기록한다(기존 행은 '')
ALTER TABLE reviews ADD COLUMN IF NOT EXISTS person_name TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_reviews_person ON reviews(person_name);
CREATE INDEX IF NOT EXISTS idx_reviews_mid ON reviews(merchant_id, id);
CREATE TABLE IF NOT EXISTS reactions(
  merchant_id INTEGER NOT NULL,
  user_key TEXT NOT NULL,
  nickname TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (merchant_id, user_key)
);
CREATE TABLE IF NOT EXISTS ratings(
  merchant_id INTEGER NOT NULL,
  user_key TEXT NOT NULL,
  nickname TEXT NOT NULL,
  person_name TEXT NOT NULL DEFAULT '',
  score SMALLINT NOT NULL CHECK (score BETWEEN 1 AND 5),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (merchant_id, user_key)
);
ALTER TABLE ratings ADD COLUMN IF NOT EXISTS person_name TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_ratings_person ON ratings(person_name);
-- v15: 찜 — 이름(person_name) × 매장(merchant_id). 기존 테이블은 그대로 두고 가산만 한다.
CREATE TABLE IF NOT EXISTS favorites(
  person_name TEXT NOT NULL,
  merchant_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (person_name, merchant_id)
);
CREATE TABLE IF NOT EXISTS events(
  id BIGSERIAL PRIMARY KEY,
  user_key TEXT NOT NULL DEFAULT '',
  session_id TEXT NOT NULL DEFAULT '',
  event_name TEXT NOT NULL,
  merchant_id INTEGER,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_events_name_time ON events(event_name, created_at);
CREATE INDEX IF NOT EXISTS idx_events_user ON events(user_key, created_at);
`;

// 행동 로그로 받는 이벤트 이름 (화이트리스트) — 여기 없는 이름은 저장하지 않는다.
const EVENT_NAMES = [
  'page_view', 'filter_change', 'search',
  'random_open', 'random_reroll',
  'merchant_open', 'map_click',
  'fav_toggle', 'visited_toggle', 'top5_open',
];
const MAX_EVENTS_BATCH = 20;
const MAX_UK_LEN = 64;
const MAX_META_KEYS = 12;
const MAX_META_VAL = 80;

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
    'SELECT id,name,address,cat,distance_m,base_status,phone,memo,custom_map_url,latitude,longitude,hours,hours_by,hours_at,menu_json,menu_by,menu_at FROM merchants' +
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
  for (const r of (await client.query('SELECT id, merchant_id, nickname, text, created_at FROM reviews ORDER BY id DESC')).rows) {
    const arr = (reviews[r.merchant_id] = reviews[r.merchant_id] || []);
    /* 4번째 값은 리뷰 id — v2에서 '내 후기' 표시용. 기존 앱(main)은 앞의 세 값만 읽는다 */
    if (arr.length < MAX_REVIEWS_IN_LOAD) arr.push([r.nickname, r.text, r.created_at, Number(r.id)]);
  }

  // 후기 총 개수 (dyn.rc) — rv 는 최대 20개만 싣지만 정렬용 개수는 전체를 정확히 센다
  const reviewCounts = {};
  for (const r of (await client.query('SELECT merchant_id, COUNT(*)::int AS c FROM reviews GROUP BY merchant_id')).rows) {
    reviewCounts[r.merchant_id] = r.c;
  }

  // 별점 집계 (dyn.rt = [평균, 인원]) — ratings 테이블은 가산 전용(없으면 0명)
  const ratings = {};
  for (const r of (await client.query('SELECT merchant_id, AVG(score)::float AS a, COUNT(*)::int AS c FROM ratings GROUP BY merchant_id')).rows) {
    ratings[r.merchant_id] = [Math.round(r.a * 100) / 100, r.c];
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
    if (reviewCounts[mid]) d.rc = reviewCounts[mid];
    if (ratings[mid]) d.rt = ratings[mid];
    if (logs[mid]) d.lg = logs[mid];
    if (r.memo) d.memo = r.memo;
    if (r.custom_map_url) d.mu = r.custom_map_url;
    /* 영업시간(Dyn 가산 키) — hr=사용자가 수정한 영업시간, hb=수정한 사람, ha=수정 시각. 없으면 기존 정적 정보(real_info) 사용 */
    if (r.hours) { d.hr = r.hours; if (r.hours_by) d.hb = r.hours_by; if (r.hours_at) d.ha = r.hours_at; }
    /* v16.13: 대표 메뉴(Dyn 가산 키) — mn=사용자가 수정한 메뉴 [[메뉴명, 가격|null]], mb=수정한 사람, ma=수정 시각. 없으면 정적 real_info 메뉴 사용 */
    if (r.menu_json) {
      const mn = parseMenuJson(r.menu_json);
      if (mn && mn.length) { d.mn = mn; if (r.menu_by) d.mb = r.menu_by; if (r.menu_at) d.ma = r.menu_at; }
    }
    if (Object.keys(d).length) dyn[String(mid)] = d;
  }
  const v = await currentVersion(client);
  return { campus: CAMPUS, cats: CATS, m: m, dyn: dyn, v: v, roster: ROSTER };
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
    'SELECT id,address,distance_m,custom_map_url,latitude,longitude,hours,hours_by,hours_at,menu_json,menu_by,menu_at FROM merchants WHERE id=$1',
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

/** 익명 클라이언트 키: X-User 헤더 → 본문 client_id → 닉네임(없으면 '익명') */
function clientKey(req, body, fallbackNick) {
  const cid = String((body && body.client_id) || '').trim();
  if (/^[A-Za-z0-9_-]{8,64}$/.test(cid)) return 'u:' + cid;
  return userKey(req, fallbackNick || '익명');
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

/** DB에 저장된 menu_json([[메뉴명, 가격|null], ...]) 파싱 — 깨졌거나 비면 null */
function parseMenuJson(txt) {
  if (!txt) return null;
  let v = txt;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch (_) { return null; }
  }
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const it of v) {
    if (!Array.isArray(it) || !it.length) continue;
    const name = cleanText(it[0], MAX_MENU_NAME);
    if (!name) continue;
    let price = null;
    if (it[1] !== null && it[1] !== undefined && it[1] !== '' && isFinite(Number(it[1])) && Number(it[1]) > 0) {
      price = Math.round(Number(it[1]));
      if (price > MAX_MENU_PRICE) price = MAX_MENU_PRICE;
    }
    out.push([name, price]);
    if (out.length >= MAX_MENU_ITEMS) break;
  }
  return out;
}

/**
 * 대표 메뉴 입력 정규화 — [[메뉴명, 가격|null], ...] (최대 6개).
 * 빈 줄(이름·가격 모두 빈값)은 건너뛰고, 가격은 숫자만 받아 정수로 바꾼다(빈값·0 → null).
 * 반환: { list } 또는 { error }
 */
function cleanMenu(v) {
  if (v === null || v === undefined) return { list: [] };
  if (!Array.isArray(v)) return { error: '대표 메뉴 형식이 올바르지 않아요.' };
  if (v.length > MAX_MENU_ITEMS) return { error: '대표 메뉴는 최대 ' + MAX_MENU_ITEMS + '개까지 저장할 수 있어요.' };
  const list = [];
  for (const it of v) {
    let rawName, rawPrice;
    if (Array.isArray(it)) { rawName = it[0]; rawPrice = it[1]; }
    else if (it && typeof it === 'object') {
      rawName = it.name !== undefined ? it.name : it.n;
      rawPrice = it.price !== undefined ? it.price : it.p;
    } else return { error: '대표 메뉴 형식이 올바르지 않아요.' };
    const name = cleanText(rawName, MAX_MENU_NAME);
    const priceStr = (rawPrice === null || rawPrice === undefined) ? '' : String(rawPrice).replace(/\s+/g, '');
    if (!name) {
      if (!priceStr) continue;                       /* 편집기에서 비워 둔 빈 줄 */
      return { error: '메뉴 이름을 입력해 주세요.' };
    }
    let price = null;
    if (priceStr) {
      const digits = priceStr.replace(/[,\uC6D0]/g, '');
      if (!/^[0-9]{1,8}$/.test(digits)) return { error: '가격은 숫자로 입력해 주세요. (최대 1,000,000원)' };
      price = Number(digits);
      if (!Number.isInteger(price) || price < 0 || price > MAX_MENU_PRICE) return { error: '가격은 0~1,000,000원 사이 숫자로 입력해 주세요.' };
      if (price === 0) price = null;
    }
    list.push([name, price]);
  }
  if (list.length > MAX_MENU_ITEMS) return { error: '대표 메뉴는 최대 ' + MAX_MENU_ITEMS + '개까지 저장할 수 있어요.' };
  return { list: list };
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

// ------------------------------------------------------------ events (행동 로그)

function eventKeyText(v) {
  return String(v == null ? '' : v).replace(/[^A-Za-z0-9_:-]/g, '').slice(0, MAX_UK_LEN);
}

/** meta 는 얕은 객체만: 키 수·값 길이를 제한해 저장 용량과 악용을 막는다. */
function cleanMeta(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return {};
  const out = {};
  let n = 0;
  for (const k in meta) {
    if (!Object.prototype.hasOwnProperty.call(meta, k)) continue;
    if (n >= MAX_META_KEYS) break;
    const kk = String(k).replace(/[^A-Za-z0-9_:-]/g, '').slice(0, 24);
    if (!kk) continue;
    let v = meta[k];
    if (v === null || v === undefined) continue;
    if (typeof v === 'string') v = v.slice(0, MAX_META_VAL);
    else if (typeof v === 'number') { if (!isFinite(v)) continue; }
    else if (typeof v !== 'boolean') continue;
    out[kk] = v;
    n++;
  }
  return out;
}

/** 행동 로그 1건 정규화. 화이트리스트에 없는 event_name 이면 null. */
function cleanEvent(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const name = String(d.event_name == null ? '' : d.event_name).trim();
  if (EVENT_NAMES.indexOf(name) < 0) return null;
  let mid = null;
  if (d.merchant_id !== null && d.merchant_id !== undefined && d.merchant_id !== '') {
    const n = Number(d.merchant_id);
    if (Number.isInteger(n) && n > 0 && n <= 2147483647) mid = n;
  }
  return {
    user_key: eventKeyText(d.user_key),
    session_id: eventKeyText(d.session_id),
    event_name: name,
    merchant_id: mid,
    meta: cleanMeta(d.meta),
  };
}

/** events 테이블에 batch INSERT (meta.version 은 건드리지 않는다 — 앱 데이터 변경이 아님) */
async function insertEvents(rows) {
  if (!rows || !rows.length) return 0;
  await ensureReady();
  const list = rows.slice(0, MAX_EVENTS_BATCH);
  const vals = [], params = [];
  let k = 1;
  for (const r of list) {
    vals.push('($' + k + ',$' + (k + 1) + ',$' + (k + 2) + ',$' + (k + 3) + ',$' + (k + 4) + '::jsonb)');
    params.push(
      r.user_key || '',
      r.session_id || '',
      r.event_name,
      r.merchant_id == null ? null : r.merchant_id,
      JSON.stringify(r.meta || {})
    );
    k += 5;
  }
  const client = await getPool().connect();
  try {
    await client.query(
      'INSERT INTO events(user_key, session_id, event_name, merchant_id, meta) VALUES ' + vals.join(','),
      params
    );
    return list.length;
  } finally {
    client.release();
  }
}

// 기능별 한국어 라벨 (통계 리포트용)
const EVENT_LABELS = {
  page_view: '페이지뷰',
  filter_change: '필터 변경',
  search: '검색',
  random_open: '랜덤 뽑기 열기',
  random_reroll: '랜덤 다시 뽑기',
  merchant_open: '매장 상세 열기',
  map_click: '네이버 지도 클릭',
  fav_toggle: '찜(♡) 토글',
  visited_toggle: '가봄(✓) 토글',
  top5_open: '👍 TOP 5 클릭',
};

/** 통계 리포트용 집계 (모든 시간대 지표는 Asia/Seoul 기준) */
async function readStats() {
  await ensureReady();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');

    const sum = (await client.query(`
      SELECT
        (SELECT COUNT(*)::int FROM events) AS events_total,
        (SELECT COUNT(DISTINCT user_key)::int FROM events WHERE user_key <> '') AS unique_users,
        (SELECT COUNT(DISTINCT session_id)::int FROM events WHERE session_id <> '') AS sessions,
        (SELECT COUNT(*)::int FROM events WHERE event_name = 'page_view') AS page_views,
        (SELECT COUNT(*)::int FROM events WHERE event_name = 'map_click') AS map_clicks,
        (SELECT COUNT(*)::int FROM events WHERE event_name = 'random_open') AS random_open,
        (SELECT COUNT(*)::int FROM events WHERE event_name = 'random_reroll') AS random_reroll,
        (SELECT COUNT(*)::int FROM logs) AS logs,
        (SELECT COUNT(*)::int FROM reviews) AS reviews,
        (SELECT COUNT(*)::int FROM reactions) AS reactions
    `)).rows[0];

    const hourlyRows = (await client.query(`
      SELECT EXTRACT(HOUR FROM created_at AT TIME ZONE 'Asia/Seoul')::int AS hour,
             COUNT(*)::int AS events,
             COUNT(*) FILTER (WHERE event_name = 'page_view')::int AS visits,
             COUNT(DISTINCT user_key) FILTER (WHERE user_key <> '')::int AS users
      FROM events
      GROUP BY 1 ORDER BY 1
    `)).rows;

    const nameRows = (await client.query(`
      SELECT event_name,
             COUNT(*)::int AS count,
             COUNT(DISTINCT user_key) FILTER (WHERE user_key <> '')::int AS users
      FROM events
      GROUP BY event_name ORDER BY count DESC, event_name ASC
    `)).rows;

    const sourceRows = (await client.query(`
      SELECT COALESCE(NULLIF(meta->>'source', ''), 'unknown') AS source, COUNT(*)::int AS count
      FROM events WHERE event_name = 'map_click'
      GROUP BY 1 ORDER BY count DESC, source ASC
    `)).rows;

    const filterRows = (await client.query(`
      SELECT COALESCE(NULLIF(meta->>'filter', ''), 'unknown') AS filter,
             COALESCE(NULLIF(meta->>'value', ''), '') AS value,
             COUNT(*)::int AS count
      FROM events WHERE event_name = 'filter_change'
      GROUP BY 1, 2 ORDER BY 1 ASC, count DESC, value ASC
    `)).rows;

    const searchRows = (await client.query(`
      SELECT COALESCE(NULLIF(meta->>'q', ''), '') AS q, COUNT(*)::int AS count
      FROM events WHERE event_name = 'search'
      GROUP BY 1 ORDER BY count DESC, q ASC LIMIT 10
    `)).rows;

    const conv = (await client.query(`
      WITH r AS (
        SELECT DISTINCT session_id FROM events
        WHERE session_id <> '' AND event_name IN ('random_open', 'random_reroll')
      ), m AS (
        SELECT DISTINCT session_id FROM events
        WHERE session_id <> '' AND event_name = 'map_click' AND meta->>'source' = 'random'
      ), ma AS (
        SELECT DISTINCT session_id FROM events
        WHERE session_id <> '' AND event_name = 'map_click'
      ), ru AS (
        SELECT DISTINCT user_key FROM events
        WHERE user_key <> '' AND event_name IN ('random_open', 'random_reroll')
      ), mu AS (
        SELECT DISTINCT user_key FROM events
        WHERE user_key <> '' AND event_name = 'map_click' AND meta->>'source' = 'random'
      )
      SELECT
        (SELECT COUNT(*)::int FROM r) AS random_sessions,
        (SELECT COUNT(*)::int FROM r JOIN m USING (session_id)) AS mapped_sessions,
        (SELECT COUNT(*)::int FROM r JOIN ma USING (session_id)) AS mapped_any_sessions,
        (SELECT COUNT(*)::int FROM ru) AS random_users,
        (SELECT COUNT(*)::int FROM ru JOIN mu USING (user_key)) AS mapped_users
    `)).rows[0];

    const statusRows = (await client.query(`
      WITH latest AS (
        SELECT DISTINCT ON (merchant_id) merchant_id, status
        FROM logs ORDER BY merchant_id, id DESC
      )
      SELECT COALESCE(l.status, m.base_status) AS status, COUNT(*)::int AS count
      FROM merchants m LEFT JOIN latest l ON l.merchant_id = m.id
      GROUP BY 1
    `)).rows;

    const loggedRow = (await client.query(
      'SELECT COUNT(DISTINCT merchant_id)::int AS logged_merchants FROM logs'
    )).rows[0];

    const dailyRows = (await client.query(`
      WITH days AS (
        SELECT ((NOW() AT TIME ZONE 'Asia/Seoul')::date - g) AS d
        FROM generate_series(0, 29) AS g
      ), ev AS (
        SELECT (created_at AT TIME ZONE 'Asia/Seoul')::date AS d,
               COUNT(*)::int AS events,
               COUNT(DISTINCT user_key) FILTER (WHERE user_key <> '')::int AS dau,
               COUNT(*) FILTER (WHERE event_name = 'page_view')::int AS page_views
        FROM events
        GROUP BY 1
      )
      SELECT to_char(days.d, 'YYYY-MM-DD') AS date,
             COALESCE(ev.dau, 0)::int AS dau,
             COALESCE(ev.events, 0)::int AS events,
             COALESCE(ev.page_views, 0)::int AS page_views
      FROM days LEFT JOIN ev ON ev.d = days.d
      ORDER BY days.d ASC
    `)).rows;

    const topLiked = (await client.query(`
      SELECT r.merchant_id AS merchant_id, COALESCE(m.name, '') AS name, COUNT(*)::int AS count
      FROM reactions r LEFT JOIN merchants m ON m.id = r.merchant_id
      GROUP BY r.merchant_id, m.name
      ORDER BY count DESC, r.merchant_id ASC LIMIT 10
    `)).rows;

    const topMapped = (await client.query(`
      SELECT e.merchant_id AS merchant_id, COALESCE(m.name, '') AS name, COUNT(*)::int AS count
      FROM events e LEFT JOIN merchants m ON m.id = e.merchant_id
      WHERE e.event_name = 'map_click' AND e.merchant_id IS NOT NULL
      GROUP BY e.merchant_id, m.name
      ORDER BY count DESC, e.merchant_id ASC LIMIT 10
    `)).rows;

    await client.query('COMMIT');

    // -------- JS 에서 모양 맞추기 --------
    const hourly = [];
    const byHour = {};
    for (const r of hourlyRows) byHour[r.hour] = r;
    for (let hh = 0; hh < 24; hh++) {
      const r = byHour[hh] || { events: 0, visits: 0, users: 0 };
      hourly.push({ hour: hh, events: r.events || 0, visits: r.visits || 0, users: r.users || 0 });
    }
    const lunchEvents = hourly[11].events + hourly[12].events + hourly[13].events;
    const lunchVisits = hourly[11].visits + hourly[12].visits + hourly[13].visits;
    const allEvents = sum.events_total || 0;
    const allVisits = sum.page_views || 0;
    const lunch_peak = {
      from_hour: 11, to_hour: 13,
      events: lunchEvents,
      share: allEvents > 0 ? lunchEvents / allEvents : 0,
      visits: lunchVisits,
      visit_share: allVisits > 0 ? lunchVisits / allVisits : 0,
    };

    const counts = {};
    for (const r of nameRows) counts[r.event_name] = r;
    const features = [];
    for (const name of EVENT_NAMES) {
      const r = counts[name];
      features.push({
        name: name,
        label: EVENT_LABELS[name] || name,
        count: r ? r.count : 0,
        users: r ? r.users : 0,
        share: allEvents > 0 ? (r ? r.count : 0) / allEvents : 0,
        kind: 'event',
      });
    }
    features.push({ name: 'logs', label: '검증 기록 (logs)', count: sum.logs, users: null, share: null, kind: 'table' });
    features.push({ name: 'reactions', label: '좋아요 (reactions)', count: sum.reactions, users: null, share: null, kind: 'table' });
    features.push({ name: 'reviews', label: '리뷰 (reviews)', count: sum.reviews, users: null, share: null, kind: 'table' });
    features.sort(function (a, b) { return (b.count - a.count) || (a.name < b.name ? -1 : 1); });

    const random_opens = sum.random_open || 0;
    const random_rerolls = sum.random_reroll || 0;
    const rs = conv.random_sessions || 0;
    const ms = conv.mapped_sessions || 0;
    const ru = conv.random_users || 0;
    const mu = conv.mapped_users || 0;
    const conversions = {
      random_sessions: rs,
      random_to_map_sessions: ms,
      random_to_map_rate: rs > 0 ? ms / rs : 0,
      random_any_map_sessions: conv.mapped_any_sessions || 0,
      random_users: ru,
      random_to_map_users: mu,
      random_to_map_user_rate: ru > 0 ? mu / ru : 0,
      random_opens: random_opens,
      random_rerolls: random_rerolls,
      avg_rerolls_per_open: random_opens > 0 ? random_rerolls / random_opens : 0,
      avg_rerolls_per_session: rs > 0 ? random_rerolls / rs : 0,
    };

    const st = { g: 0, b: 0, y: 0, r: 0, c: 0 };
    let totalMerchants = 0;
    for (const r of statusRows) {
      const c = r.count || 0;
      totalMerchants += c;
      if (r.status in st) st[r.status] += c; else st.b += c;
    }
    const verified = st.g + st.r;
    const merchants = {
      total: totalMerchants,
      green: st.g,
      red: st.r,
      blue: st.b,
      yellow: st.y,
      closed: st.c,
      verified: verified,
      verified_rate: totalMerchants > 0 ? verified / totalMerchants : 0,
      green_ratio_of_verified: verified > 0 ? st.g / verified : 0,
      red_ratio_of_verified: verified > 0 ? st.r / verified : 0,
      logged_merchants: loggedRow ? loggedRow.logged_merchants : 0,
    };

    return {
      generated_at: nowIso(),
      generated_at_kst: kstNowString(),
      summary: {
        unique_users: sum.unique_users,
        sessions: sum.sessions,
        page_views: sum.page_views,
        events_total: sum.events_total,
        logs: sum.logs,
        reviews: sum.reviews,
        reactions: sum.reactions,
        map_clicks: sum.map_clicks,
        random_open: random_opens,
        random_reroll: random_rerolls,
        random_draws: random_opens + random_rerolls,
      },
      hourly: hourly,
      lunch_peak: lunch_peak,
      features: features,
      map_click_sources: sourceRows,
      filter_breakdown: filterRows,
      search_top: searchRows.filter(function (r) { return r.q; }),
      conversions: conversions,
      merchants: merchants,
      daily: dailyRows,
      top_liked: topLiked,
      top_map_clicked: topMapped,
    };
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
}

/** 이 시각의 KST 표기 (예: 2026-12-21 23:55:01 KST) */
function kstNowString() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' KST';
}

// ------------------------------------------------------------ v15: 이름 선택(찜·가본 곳·별점·후기 이어보기)

/** 명단(ROSTER)에 있는 이름이면 그대로, 아니면 '' */
function rosterName(v) {
  const s = cleanText(v, 20);
  return ROSTER.indexOf(s) >= 0 ? s : '';
}

/** 사람 프로필: 찜 목록 · 이 이름으로 남긴 별점/후기 · 가본 곳(합집합) */
async function readProfile(name, uk) {
  await ensureReady();
  const client = await getPool().connect();
  try {
    const favs = (await client.query(
      'SELECT merchant_id FROM favorites WHERE person_name=$1 ORDER BY merchant_id',
      [name]
    )).rows.map(function (r) { return Number(r.merchant_id); });
    const ratings = {};
    for (const r of (await client.query(
      'SELECT DISTINCT ON (merchant_id) merchant_id, score FROM ratings WHERE person_name=$1 ORDER BY merchant_id, updated_at DESC, created_at DESC',
      [name]
    )).rows) {
      ratings[String(r.merchant_id)] = Number(r.score);
    }
    const rv = (await client.query(
      'SELECT id, merchant_id FROM reviews WHERE person_name=$1 ORDER BY id',
      [name]
    )).rows;
    const visitedSet = {};
    Object.keys(ratings).forEach(function (k) { visitedSet[k] = 1; });
    const reviewIds = [];
    for (const r of rv) {
      visitedSet[String(r.merchant_id)] = 1;
      reviewIds.push(Number(r.id));
    }
    let thumbs = [];
    if (uk) {
      thumbs = (await client.query('SELECT merchant_id FROM reactions WHERE user_key=$1', [uk])).rows
        .map(function (r) { return Number(r.merchant_id); });
    }
    return {
      name: name,
      favorites: favs,
      ratings: ratings,
      review_ids: reviewIds,
      visited: Object.keys(visitedSet).map(Number).sort(function (a, b) { return a - b; }),
      thumbs: thumbs,
    };
  } finally {
    client.release();
  }
}

/** 찜 켜기/끄기 → 최신 찜 목록. append-only/개인 데이터라 meta.version 은 올리지 않는다 */
async function setFavorite(name, mid, on) {
  await ensureReady();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const ex = await client.query('SELECT 1 FROM merchants WHERE id=$1', [mid]);
    if (ex.rowCount === 0) {
      await client.query('ROLLBACK');
      return null;
    }
    if (on) {
      await client.query(
        'INSERT INTO favorites(person_name, merchant_id, created_at) VALUES ($1,$2,$3) ON CONFLICT (person_name, merchant_id) DO NOTHING',
        [name, mid, nowIso()]
      );
    } else {
      await client.query('DELETE FROM favorites WHERE person_name=$1 AND merchant_id=$2', [name, mid]);
    }
    const favs = (await client.query(
      'SELECT merchant_id FROM favorites WHERE person_name=$1 ORDER BY merchant_id',
      [name]
    )).rows.map(function (r) { return Number(r.merchant_id); });
    await client.query('COMMIT');
    return favs;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
}

/** 이 기기(user_key)가 이름 없이 남긴 별점·후기를 이름에 연결한다(withWrite 트랜잭션 안에서 호출) */
async function applyDeviceLink(client, name, uk) {
  const r1 = await client.query(
    "UPDATE ratings SET person_name=$1, nickname=$1 WHERE user_key=$2 AND person_name=''",
    [name, uk]
  );
  const r2 = await client.query(
    "UPDATE reviews SET person_name=$1, nickname=$1 WHERE user_key=$2 AND person_name=''",
    [name, uk]
  );
  return { ratings: r1.rowCount || 0, reviews: r2.rowCount || 0 };
}

module.exports = {
  CAMPUS, CATS, STATUS_CHARS, ROSTER, rosterName, readProfile, setFavorite, applyDeviceLink,
  MAX_NICK, MAX_NOTE, MAX_REVIEW, MAX_NAME, MAX_ADDR, MAX_MEMO, MAX_HOURS,
  MAX_MENU_ITEMS, MAX_MENU_NAME, MAX_MENU_PRICE, parseMenuJson, cleanMenu,
  EVENT_NAMES, MAX_EVENTS_BATCH, EVENT_LABELS,
  ensureReady, readLoad, withWrite, attachLoad, buildLoad, bumpVersion, merchantExists, readThumbs, getMerchantForEdit,
  cleanText, userKey, clientKey, payload, parseMid, normalizeMapUrl, geocodeInfo, nowIso,
  cleanEvent, cleanMeta, insertEvents, readStats, kstNowString,
  send, err, serverError,
};
