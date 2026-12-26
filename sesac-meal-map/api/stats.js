'use strict';
const db = require('../lib/db');

/**
 * GET /api/stats?key=<STATS_KEY>[&format=json|html]
 * 관리자 전용 행동 로그 통계 리포트. 키가 없거나 틀리면 401.
 * 기본 응답은 모바일·PC 호환 HTML, ?format=json 이면 JSON.
 * 모든 시간대 지표는 Asia/Seoul (KST) 기준.
 */
function firstQuery(req, name) {
  const v = req.query ? req.query[name] : '';
  if (Array.isArray(v)) return String(v[0] || '');
  return String(v == null ? '' : v);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return db.err(res, 'GET 요청만 받아요.', 405);

  const expected = process.env.STATS_KEY || 'jisu-sesac-2026';
  const given = firstQuery(req, 'key');
  if (!given || given !== expected) {
    res.statusCode = 401;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return res.end(JSON.stringify({ ok: false, error: '인증이 필요해요. 올바른 key가 필요합니다.' }));
  }

  try {
    const stats = await db.readStats();
    const format = firstQuery(req, 'format').toLowerCase();
    if (format === 'json') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      return res.end(JSON.stringify(Object.assign({ ok: true }, stats)));
    }
    const html = renderHtml(stats);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return res.end(html);
  } catch (e) {
    return db.serverError(res, e);
  }
};

// ------------------------------------------------------------ HTML 렌더링

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function num(n) {
  const v = Number(n) || 0;
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function pct(x, digits) {
  const v = Number(x) || 0;
  return (v * 100).toFixed(digits == null ? 1 : digits) + '%';
}
function fixed(x, digits) {
  return (Number(x) || 0).toFixed(digits == null ? 2 : digits);
}
function dateShort(iso) {
  const p = String(iso || '').split('-');
  return p.length === 3 ? p[1] + '/' + p[2] : String(iso || '');
}

const SOURCE_LABELS = {
  list: '목록 카드의 지도 링크',
  detail: '상세 시트의 지도 버튼',
  random: '랜덤 뽑기 시트의 지도 버튼',
  top5: 'TOP 5 에서 연 상세의 지도 버튼',
  unknown: '출처 미상',
};
const FILTER_LABELS = {
  status: '상태 칩',
  radius: '반경',
  category: '카테고리',
  sort: '정렬',
  mode: '모아보기(찜/가봄)',
  unknown: '기타',
};
const STATUS_LABELS = {
  g: '비플식권 성공',
  b: '제로페이 결제',
  y: '가맹점 등록(미검증)',
  r: '결제 거절',
  c: '문 닫음',
};

function renderHourly(hourly, lunch) {
  const max = Math.max(1, ...hourly.map(function (x) { return x.events; }));
  const cols = hourly.map(function (h) {
    const pctH = h.events > 0 ? Math.max(3, Math.round((h.events / max) * 100)) : 0;
    const peak = h.hour >= lunch.from_hour && h.hour <= lunch.to_hour;
    const tip = h.hour + '시 · 이벤트 ' + h.events + '건 · 방문(page_view) ' + h.visits + '건 · 사용자 ' + h.users + '명';
    return '<div class="hcol' + (peak ? ' peak' : '') + '" title="' + esc(tip) + '">' +
      (h.events > 0 ? '<span class="hval">' + num(h.events) + '</span>' : '') +
      '<div class="htrack"><div class="hbar" style="height:' + pctH + '%"></div></div>' +
      '<span class="hlab">' + h.hour + '</span>' +
      '</div>';
  }).join('');
  return '<div class="hchartwrap"><div class="hchart">' + cols + '</div></div>' +
    '<div class="legend"><span><i class="sw normal"></i>시간대별 이벤트 건수</span><span><i class="sw peak"></i>점심 피크 11~13시</span></div>' +
    '<p class="note">점심 피크(11~13시): 이벤트 <b>' + num(lunch.events) + '건</b> (' + pct(lunch.share) + ') · 방문(page_view) <b>' + num(lunch.visits) + '건</b> (' + pct(lunch.visit_share) + ')</p>';
}

function renderFeatures(features, stats) {
  const rows = [];
  features.forEach(function (f, i) {
    rows.push('<tr>' +
      '<td class="rank">' + (i + 1) + '</td>' +
      '<td><b>' + esc(f.label) + '</b> <span class="code">' + esc(f.name) + '</span></td>' +
      '<td class="r">' + num(f.count) + '</td>' +
      '<td class="r">' + (f.share == null ? '—' : pct(f.share)) + '</td>' +
      '<td class="r">' + (f.users == null ? '—' : num(f.users)) + '</td>' +
      '</tr>');
    if (f.name === 'map_click' && stats.map_click_sources.length) {
      stats.map_click_sources.forEach(function (s) {
        rows.push('<tr class="sub"><td></td>' +
          '<td>↳ ' + esc(SOURCE_LABELS[s.source] || s.source) + ' <span class="code">source=' + esc(s.source) + '</span></td>' +
          '<td class="r">' + num(s.count) + '</td>' +
          '<td class="r">' + (stats.summary.events_total > 0 ? pct(s.count / stats.summary.events_total) : '—') + '</td>' +
          '<td class="r">—</td></tr>');
      });
    }
  });
  return '<div class="tblwrap"><table class="tbl">' +
    '<thead><tr><th>#</th><th>기능 / 이벤트</th><th class="r">건수</th><th class="r">전체 이벤트 대비</th><th class="r">사용자 수</th></tr></thead>' +
    '<tbody>' + rows.join('') + '</tbody></table></div>' +
    '<p class="note">위쪽은 <code>events</code> 테이블에 쌓인 행동 로그, 아래 3개(logs·reactions·reviews)는 원래 앱 데이터 테이블의 누적 건수입니다. 사용자 수는 이벤트별 고유 <code>user_key</code> 기준입니다.</p>';
}

function renderFilterSearch(stats) {
  const fb = stats.filter_breakdown || [];
  const st = stats.search_top || [];
  if (!fb.length && !st.length) return '';
  let out = '<section class="card"><h2>필터·검색 상세</h2><div class="two">';
  out += '<div><h3>필터 변경 (filter_change)</h3>';
  if (!fb.length) out += '<p class="empty">아직 필터 변경 기록이 없어요.</p>';
  else {
    out += '<div class="tblwrap"><table class="tbl compact"><thead><tr><th>필터</th><th>값</th><th class="r">건수</th></tr></thead><tbody>';
    let total = 0;
    fb.forEach(function (r) { total += r.count; });
    fb.slice(0, 15).forEach(function (r) {
      out += '<tr><td>' + esc(FILTER_LABELS[r.filter] || r.filter) + '</td><td><span class="code">' + esc(r.value || '—') + '</span></td><td class="r">' + num(r.count) + '</td></tr>';
    });
    out += '</tbody></table></div><p class="note">↳ 상단 15개 · 합계 ' + num(total) + '건</p>';
  }
  out += '</div><div><h3>검색어 TOP 10 (search)</h3>';
  if (!st.length) out += '<p class="empty">아직 검색 기록이 없어요.</p>';
  else {
    out += '<div class="tblwrap"><table class="tbl compact"><thead><tr><th>#</th><th>검색어</th><th class="r">건수</th></tr></thead><tbody>';
    st.forEach(function (r, i) {
      out += '<tr><td class="rank">' + (i + 1) + '</td><td>' + esc(r.q) + '</td><td class="r">' + num(r.count) + '</td></tr>';
    });
    out += '</tbody></table></div>';
  }
  out += '</div></div></section>';
  return out;
}

function renderInsights(stats) {
  const c = stats.conversions;
  const m = stats.merchants;
  const totalEvents = stats.summary.events_total || 0;

  const randomCard = '<div class="card insight">' +
    '<h3>🎲 랜덤 뽑기 → 지도 클릭 전환율</h3>' +
    '<p class="big">' + (c.random_sessions > 0 ? pct(c.random_to_map_rate) : '—') + '</p>' +
    '<p class="sub">랜덤 뽑기 세션 <b>' + num(c.random_sessions) + '</b>개 중 <b>' + num(c.random_to_map_sessions) + '</b>개가 랜덤 시트에서 지도 클릭(source=random)</p>' +
    '<p class="sub">사용자 기준 <b>' + num(c.random_to_map_users) + '</b> / ' + num(c.random_users) + (c.random_users > 0 ? ' (' + pct(c.random_to_map_user_rate) + ')' : '') + ' · 랜덤 후 아무 지도 클릭이나 한 세션 <b>' + num(c.random_any_map_sessions) + '</b>개</p>' +
    '</div>';

  const rerollCard = '<div class="card insight">' +
    '<h3>🔁 랜덤 평균 다시 뽑기</h3>' +
    '<p class="big">' + (c.random_opens > 0 ? fixed(c.avg_rerolls_per_open) + '<small>회</small>' : '—') + '</p>' +
    '<p class="sub">랜덤 열기(random_open) <b>' + num(c.random_opens) + '</b>건 · 다시 뽑기(random_reroll) <b>' + num(c.random_rerolls) + '</b>건</p>' +
    '<p class="sub">세션당 평균 <b>' + fixed(c.avg_rerolls_per_session) + '</b>회 · 한 번 열면 평균 ' + fixed(1 + c.avg_rerolls_per_open) + '곳을 봐요</p>' +
    '</div>';

  const verifiedCard = '<div class="card insight">' +
    '<h3>✅ 765곳 중 검증 완료 매장</h3>' +
    '<p class="big">' + num(m.verified) + '<small> / ' + num(m.total) + '곳</small></p>' +
    '<p class="sub">검증 완료 비율 <b>' + pct(m.verified_rate) + '</b> · 🟢 성공 <b>' + num(m.green) + '</b> (' + (m.verified > 0 ? pct(m.green_ratio_of_verified) : '—') + ') / 🔴 거절 <b>' + num(m.red) + '</b> (' + (m.verified > 0 ? pct(m.red_ratio_of_verified) : '—') + ')</p>' +
    '<div class="stack" title="현재 상태 분포">' +
    stackSeg('g', m.green, m.total) + stackSeg('r', m.red, m.total) +
    stackSeg('b', m.blue, m.total) + stackSeg('y', m.yellow, m.total) +
    stackSeg('c', m.closed || 0, m.total) +
    '</div>' +
    '<p class="sublist"><span><i class="dot g"></i>🟢 성공 ' + num(m.green) + '</span><span><i class="dot r"></i>🔴 거절 ' + num(m.red) + '</span><span><i class="dot b"></i>🔵 제로페이 ' + num(m.blue) + '</span><span><i class="dot y"></i>🟡 가맹점 등록 ' + num(m.yellow) + '</span><span><i class="dot c"></i>⚪ 문 닫음 ' + num(m.closed || 0) + '</span></p>' +
    '<p class="sub">확인 기록이 남은 매장 <b>' + num(m.logged_merchants) + '</b>곳 (최신 확인 결과 또는 기본 상태 기준)</p>' +
    '</div>';

  const lunchCard = '<div class="card insight">' +
    '<h3>🕛 점심 피크(11~13시) 비중</h3>' +
    '<p class="big">' + (totalEvents > 0 ? pct(stats.lunch_peak.share) : '—') + '</p>' +
    '<p class="sub">전체 이벤트 <b>' + num(totalEvents) + '</b>건 중 11~13시 <b>' + num(stats.lunch_peak.events) + '</b>건</p>' +
    '<p class="sub">방문(page_view) 기준 <b>' + num(stats.lunch_peak.visits) + '</b>건 · ' + (stats.summary.page_views > 0 ? pct(stats.lunch_peak.visit_share) : '—') + '</p>' +
    '</div>';

  return '<div class="igrid">' + randomCard + rerollCard + verifiedCard + lunchCard + '</div>';
}

function stackSeg(cls, v, total) {
  if (!total || !v) return '';
  const w = (v / total) * 100;
  return '<span class="seg ' + cls + '" style="width:' + w.toFixed(2) + '%"></span>';
}

function renderDaily(daily) {
  const totalEvents = daily.reduce(function (a, d) { return a + d.events; }, 0);
  const totalViews = daily.reduce(function (a, d) { return a + d.page_views; }, 0);
  const maxDau = daily.reduce(function (a, d) { return Math.max(a, d.dau); }, 0);
  const today = daily.length ? daily[daily.length - 1] : { date: '', dau: 0, events: 0, page_views: 0 };
  const activeDays = daily.filter(function (d) { return d.events > 0 || d.page_views > 0; }).length;

  let head = '<p class="note">최근 30일(오늘 포함) · 오늘 <b>' + esc(dateShort(today.date)) + '</b> DAU <b>' + num(today.dau) + '</b>명 · 이벤트 <b>' + num(today.events) + '</b>건 · 방문 <b>' + num(today.page_views) + '</b>건</p>';
  head += '<p class="note">30일 합계: 이벤트 <b>' + num(totalEvents) + '</b>건 · 방문 <b>' + num(totalViews) + '</b>건 · 기록이 있는 날 <b>' + activeDays + '</b>일</p>';

  if (!totalEvents && !totalViews) {
    return head + '<p class="empty">아직 수집된 이벤트가 없어요. 앱을 열면 <code>page_view</code>부터 쌓이기 시작해요.</p>';
  }

  // SVG (viewBox 0 0 720 210) — 막대=이벤트, 선=DAU
  const W = 720, H = 210, padL = 40, padR = 10, padT = 14, padB = 28;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const n = daily.length;
  const yMax = Math.max(1, ...daily.map(function (d) { return Math.max(d.events, d.dau); }));
  function y(v) { return padT + plotH - (v / yMax) * plotH; }
  const slot = plotW / n;
  const barW = Math.max(3, slot * 0.56);

  let svg = '<svg class="dchart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="최근 30일 DAU와 이벤트 추이">';
  // 가로 격자 3개 (0, 절반, 최대)
  [0, 0.5, 1].forEach(function (t) {
    const yy = (padT + plotH - t * plotH).toFixed(1);
    const val = Math.round(yMax * t);
    svg += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + yy + '" y2="' + yy + '" stroke="#e3e6ec" stroke-width="1"/>';
    svg += '<text x="' + (padL - 6) + '" y="' + (Number(yy) + 3).toFixed(1) + '" text-anchor="end" font-size="10" fill="#6b7280">' + val + '</text>';
  });
  // 이벤트 막대
  const pts = [];
  daily.forEach(function (d, i) {
    const cx = padL + slot * i + slot / 2;
    const bh = d.events > 0 ? Math.max(2, (d.events / yMax) * plotH) : 0;
    if (bh > 0) {
      svg += '<rect x="' + (cx - barW / 2).toFixed(1) + '" y="' + (padT + plotH - bh).toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="1.5" fill="#94a3b8"><title>' + esc(d.date) + ' · 이벤트 ' + d.events + ' · 방문 ' + d.page_views + '</title></rect>';
    }
    pts.push(cx.toFixed(1) + ',' + y(d.dau).toFixed(1));
    // x 라벨: 5일 간격 + 처음/마지막
    if (i === 0 || i === n - 1 || i % 5 === 0) {
      svg += '<text x="' + cx.toFixed(1) + '" y="' + (H - 9) + '" text-anchor="middle" font-size="10" fill="#6b7280">' + esc(dateShort(d.date)) + '</text>';
    }
    if (d.dau > 0) {
      svg += '<circle cx="' + cx.toFixed(1) + '" cy="' + y(d.dau).toFixed(1) + '" r="2.4" fill="#2563eb"><title>' + esc(d.date) + ' · DAU ' + d.dau + '명</title></circle>';
    }
  });
  svg += '<polyline fill="none" stroke="#2563eb" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="' + pts.join(' ') + '"/>';
  svg += '</svg>';

  return head + '<div class="svgwrap">' + svg + '</div>' +
    '<div class="legend"><span><i class="sw bar"></i>일별 이벤트 건수(막대)</span><span><i class="sw line"></i>일별 활성 사용자 DAU(선, 고유 user_key)</span></div>' +
    '<p class="note">DAU 최대 ' + num(maxDau) + '명 · KST 날짜 기준</p>';
}

function renderTop(list, kind) {
  if (!list || !list.length) {
    return '<p class="empty">' + (kind === 'like' ? '아직 좋아요(👍)가 없어요.' : '아직 지도 클릭 기록이 없어요.') + '</p>';
  }
  let out = '<div class="tblwrap"><table class="tbl compact"><thead><tr><th>#</th><th>매장</th><th class="r">' + (kind === 'like' ? '👍 좋아요' : '지도 클릭') + '</th></tr></thead><tbody>';
  list.forEach(function (r, i) {
    out += '<tr><td class="rank">' + (i + 1) + '</td><td>' + esc(r.name || ('매장 #' + r.merchant_id)) + ' <span class="code">#' + esc(r.merchant_id) + '</span></td><td class="r">' + num(r.count) + '</td></tr>';
  });
  out += '</tbody></table></div>';
  return out;
}

function renderHtml(s) {
  const sm = s.summary;
  const c = s.conversions;
  const cards = [
    ['고유 사용자', num(sm.unique_users), '누적 user_key 수'],
    ['세션', num(sm.sessions), '누적 session_id 수'],
    ['페이지뷰', num(sm.page_views), 'page_view'],
    ['전체 이벤트', num(sm.events_total), 'events 로그 수'],
    ['랜덤 뽑기', num(sm.random_draws), '열기 ' + num(sm.random_open) + ' + 다시 ' + num(sm.random_reroll)],
    ['지도 클릭', num(sm.map_clicks), 'map_click'],
    ['검증', num(sm.logs), 'logs 테이블'],
    ['리뷰', num(sm.reviews), 'reviews 테이블'],
    ['좋아요', num(sm.reactions), 'reactions 테이블'],
  ].map(function (x) {
    return '<div class="stat"><span class="k">' + esc(x[0]) + '</span><strong>' + x[1] + '</strong><span class="d">' + esc(x[2]) + '</span></div>';
  }).join('');

  return '<!doctype html>\n<html lang="ko">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="robots" content="noindex, nofollow">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n' +
    '<meta name="theme-color" content="#f2f3f5">\n' +
    '<title>식권 맛집 지도 · 사용 통계 리포트</title>\n<style>\n' +
    ':root{color-scheme:light;--bg:#f2f3f5;--card:#fff;--ink:#111;--ink2:#5d6470;--ink3:#8b929d;--line:rgba(17,17,17,.08);--accent:#2563eb;--soft:#eef2f7;--peak:#f59e0b;}\n' +
    '@media (prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#0e1015;--card:#161a20;--ink:#f2f3f5;--ink2:#a2a9b4;--ink3:#7b8390;--line:rgba(255,255,255,.1);--accent:#7aa7ff;--soft:#1c2532;--peak:#fbbf24;}}\n' +
    '*{box-sizing:border-box}html,body{margin:0;padding:0}body{background:var(--bg);color:var(--ink);font-family:Pretendard,-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",system-ui,sans-serif;font-size:14px;line-height:1.5;word-break:keep-all;-webkit-text-size-adjust:100%}\n' +
    '.wrap{max-width:1000px;margin:0 auto;padding:20px 14px 48px}\n' +
    'header.top{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:10px;margin-bottom:16px}\n' +
    '.eyebrow{font-size:12px;color:var(--ink2);font-weight:600;letter-spacing:-.01em}.eyebrow b{color:var(--accent)}\n' +
    'h1{font-size:24px;line-height:1.25;margin:4px 0 0;letter-spacing:-.02em}.meta{margin-top:4px;font-size:12px;color:var(--ink2)}\n' +
    '.refresh{display:inline-block;padding:8px 12px;border-radius:10px;background:var(--card);border:1px solid var(--line);color:var(--ink);font-size:13px;font-weight:600;text-decoration:none;white-space:nowrap}.refresh:hover{border-color:var(--accent)}\n' +
    'section, h2{margin:0}.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;margin-top:14px;box-shadow:0 1px 2px rgba(0,0,0,.03)}\n' +
    'h2{font-size:16px;font-weight:700;letter-spacing:-.01em;margin-bottom:10px}h3{font-size:14px;font-weight:700;margin:0 0 6px}\n' +
    '.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin-top:14px}\n' +
    '.stat{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px 14px;display:flex;flex-direction:column;gap:2px}\n' +
    '.stat .k{font-size:12px;color:var(--ink2);font-weight:600}.stat strong{font-size:24px;line-height:1.2;letter-spacing:-.02em;font-variant-numeric:tabular-nums}.stat .d{font-size:11px;color:var(--ink3)}\n' +
    '.igrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;margin-top:14px}.igrid .card{margin-top:0;display:flex;flex-direction:column}\n' +
    '.insight .big{font-size:28px;font-weight:800;letter-spacing:-.02em;margin:2px 0 4px;font-variant-numeric:tabular-nums}.insight .big small{font-size:13px;font-weight:600;color:var(--ink2);margin-left:3px}\n' +
    '.insight .sub,.insight .sublist{font-size:12px;color:var(--ink2);margin:3px 0}.insight .sub b{color:var(--ink)}\n' +
    '.sublist{display:flex;flex-wrap:wrap;gap:4px 10px}.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px;vertical-align:middle}.dot.g{background:#2f7355}.dot.r{background:#bf4038}.dot.b{background:#2563eb}.dot.y{background:#b3752c}.dot.c{background:#6b7280}\n' +
    '.stack{display:flex;height:10px;border-radius:6px;overflow:hidden;background:var(--soft);margin:8px 0 6px}.stack .seg{display:block;height:100%}.stack .seg.g{background:#2f7355}.stack .seg.r{background:#bf4038}.stack .seg.b{background:#5f8ee8}.stack .seg.y{background:#d9a44f}.stack .seg.c{background:#9aa1ab}\n' +
    '.hchartwrap{overflow-x:auto;-webkit-overflow-scrolling:touch}.hchart{display:flex;align-items:stretch;gap:3px;min-width:520px}\n' +
    '.hcol{flex:1;display:flex;flex-direction:column;align-items:center;min-width:0}.hcol .hval{font-size:9px;color:var(--ink2);line-height:1.2;margin-bottom:2px;font-variant-numeric:tabular-nums}\n' +
    '.hcol .htrack{height:130px;width:100%;display:flex;align-items:flex-end;justify-content:center}.hcol .hbar{width:72%;max-width:22px;min-height:0;border-radius:4px 4px 0 0;background:#64748b}.hcol.peak .hbar{background:var(--peak)}\n' +
    '.hcol .hlab{font-size:9px;color:var(--ink3);margin-top:4px;font-variant-numeric:tabular-nums}.hcol.peak .hlab{color:var(--peak);font-weight:700}\n' +
    '.legend{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;color:var(--ink2);margin-top:10px}.legend span{display:inline-flex;align-items:center;gap:5px}.sw{display:inline-block;width:10px;height:10px;border-radius:3px}.sw.normal{background:#64748b}.sw.peak{background:var(--peak)}.sw.bar{background:#94a3b8}.sw.line{height:3px;border-radius:2px;background:#2563eb;width:16px}\n' +
    '.note{font-size:12px;color:var(--ink2);margin:8px 0 0}.note b{color:var(--ink)}code,.code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:var(--ink3);background:var(--soft);padding:1px 4px;border-radius:4px}\n' +
    '.tblwrap{overflow-x:auto;-webkit-overflow-scrolling:touch}.tbl{width:100%;border-collapse:collapse;font-size:13px;min-width:420px}.tbl.compact{min-width:0}\n' +
    '.tbl th{text-align:left;font-size:11px;color:var(--ink2);font-weight:600;padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap}.tbl td{padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:middle}.tbl tr:last-child td{border-bottom:0}\n' +
    '.tbl .r{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.tbl .rank{color:var(--ink3);width:28px;font-variant-numeric:tabular-nums}.tbl tr.sub td{color:var(--ink2);font-size:12px;padding-top:4px;padding-bottom:4px;background:color-mix(in srgb,var(--soft) 55%,transparent)}\n' +
    '.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}.two h3{font-size:13px;color:var(--ink2)}\n' +
    '.topgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}.topgrid h3{font-size:13px;color:var(--ink2);margin-bottom:4px}\n' +
    '.empty{font-size:13px;color:var(--ink2);background:var(--soft);padding:12px;border-radius:10px;margin:6px 0 0}\n' +
    '.svgwrap{overflow-x:auto}.dchart{width:100%;min-width:520px;height:auto;display:block;margin-top:6px}\n' +
    'footer.foot{margin-top:18px;font-size:11px;color:var(--ink3);line-height:1.6}\n' +
    '@media (max-width:520px){.wrap{padding:16px 12px 40px}h1{font-size:21px}.stat strong{font-size:21px}.insight .big{font-size:25px}.card{padding:14px;border-radius:14px}}\n' +
    '</style>\n</head>\n<body>\n<div class="wrap">\n' +
    '<header class="top"><div><div class="eyebrow"><b>새싹 금천 식권 맛집 지도</b> · 행동 로그 리포트</div><h1>사용 통계</h1>' +
    '<div class="meta">기준 시각 ' + esc(s.generated_at_kst) + ' · 모든 시간대는 Asia/Seoul(KST) · 갱신할 때마다 실시간 집계</div></div>' +
    '<a class="refresh" href="">↻ 새로고침</a></header>\n' +
    '<div class="stats">' + cards + '</div>\n' +
    renderInsights(s) + '\n' +
    '<section class="card"><h2>시간대별 분포 (KST 0~23시)</h2>' + renderHourly(s.hourly, s.lunch_peak) + '</section>\n' +
    '<section class="card"><h2>기능별 사용량 순위</h2>' + renderFeatures(s.features, s) + '</section>\n' +
    renderFilterSearch(s) + '\n' +
    '<section class="card"><h2>일별 DAU · 이벤트 추이 (최근 30일)</h2>' + renderDaily(s.daily) + '</section>\n' +
    '<section class="card"><h2>매장 TOP 10</h2><div class="topgrid">' +
    '<div><h3>👍 좋아요 TOP 10</h3>' + renderTop(s.top_liked, 'like') + '</div>' +
    '<div><h3>🗺️ 지도 클릭 TOP 10</h3>' + renderTop(s.top_map_clicked, 'map') + '</div>' +
    '</div></section>\n' +
    '<footer class="foot">이 페이지는 <code>events</code> 행동 로그와 <code>logs</code>·<code>reviews</code>·<code>reactions</code> 테이블을 KST 기준으로 집계한 관리자 전용 리포트입니다. 주소에 통계 키가 들어 있으니 공유에 주의하세요. · JSON: 같은 주소에 <code>&amp;format=json</code></footer>\n' +
    '</div>\n</body>\n</html>\n';
}
