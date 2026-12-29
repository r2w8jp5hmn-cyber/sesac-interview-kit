(function(){
  'use strict';
  /* =====================================================================
     새싹 금천 식권 지도 v2 — 실데이터(/api/load) 연결판
     · 매장·상태·거리·좌표: GET /api/load (Neon 실 DB, 765곳)
     · 판정 저장: POST /api/verify (g 비플식권 성공 / r 결제 거절) · 되돌리기 /api/verify/undo
     · 대표 메뉴·영업시간: assets/real_info.json (반경 500m 기본 노출 매장, 2026.12 공개 정보 확인) — 수정값(DB dyn.mn·dyn.hr) 우선, 없으면 정적 정보, 미확인은 '미등록'
     ===================================================================== */
  var $ = function(s){ return document.querySelector(s); };
  var $$ = function(s){ return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var fmt = function(n){ return Number(n).toLocaleString('ko-KR'); };
  var esc = function(s){ return String(s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); };

  /* 상태 5단계: 🟢 비플식권 성공 · 🔵 제로페이 최근 결제 · 🟡 가맹점 등록 · 🔴 결제 거절 · ⚪ 문 닫음(제보) */
  /* =====================================================================
     행동 로그(/api/event) — 2026-12-24 지도 v2 전환(10ea716) 때 빠진 수집 복구 (v16.14)
     · api/event.js · lib/db.js cleanEvent 스키마 그대로: {user_key, session_id, event_name, merchant_id, meta}
     · 기기 키는 이전 버전(v16.13 이전)과 같은 localStorage 'sesac_meal_uid' 재사용, 세션 키는 탭마다 'sesac_meal_sid'
     · UI를 막지 않는 비동기 fetch(keepalive) · 실패해도 토스트·콘솔 에러 없이 조용히 무시
     ===================================================================== */
  var TRACK_UID = '', TRACK_SID = '';
  try { TRACK_UID = localStorage.getItem('sesac_meal_uid') || ''; } catch (e) { TRACK_UID = ''; }
  if (!TRACK_UID) {
    try { TRACK_UID = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : ('u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12)); }
    catch (e) { TRACK_UID = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12); }
    try { localStorage.setItem('sesac_meal_uid', TRACK_UID); } catch (e) {}
  }
  try { TRACK_SID = sessionStorage.getItem('sesac_meal_sid') || ''; } catch (e) { TRACK_SID = ''; }
  if (!TRACK_SID) {
    try { TRACK_SID = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : ('s' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)); }
    catch (e) { TRACK_SID = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
    try { sessionStorage.setItem('sesac_meal_sid', TRACK_SID); } catch (e) {}
  }
  function trackEvent(name, merchantId, meta){
    try {
      fetch('/api/event', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          user_key: TRACK_UID,
          session_id: TRACK_SID,
          event_name: name,
          merchant_id: (merchantId == null ? null : merchantId),
          meta: meta || {}
        }),
        keepalive: true,
        cache: 'no-store'
      }).catch(function(){});
    } catch (e) {}
  }

  var ST = {
    g: {t:'비플식권 성공', label:'비플식권', short:'성공', cls:'g'},
    b: {t:'제로페이 결제', label:'제로페이', short:'결제', cls:'b'},
    y: {t:'가맹점 등록', label:'가맹점', short:'등록', cls:'y'},
    r: {t:'결제 거절', label:'결제거절', short:'거절', cls:'r'},
    c: {t:'문 닫음', label:'문 닫음', short:'문 닫음', cls:'c'}
  };
  var STATUS_RANK = {g:0, b:1, y:2, r:3, c:4};
  var CATKEY = {'한식':'korean','중식':'chinese','일식':'japanese','양식':'western','분식·간편식':'snack','치킨·피자':'chicken'};
  var CAT_SHORT = {'분식·간편식':'분식','치킨·피자':'치킨','카페·제과':'카페'};

  var POLL_MS = 15000;
  var NICK_KEY = 'sesac_meal_nick';      /* 실서비스(main)와 같은 닉네임 키 — v2는 읽기만 한다 */
  var UID_KEY = 'smm_anon_id';           /* 익명 기기 키 — 첫 저장 때 1회 생성, X-User 로 전송 */
  var MYRATE_KEY = 'smm_my_ratings';     /* 이 기기에서 남긴 내 별점 {매장id: 점수} */
  var MYREV_KEY = 'smm_my_review_ids';   /* 이 기기에서 남긴 내 후기 id 목록 */
  /* v15: 찜·가본 곳·이름 이어보기 */
  var ME_KEY = 'smm_me_name';            /* 고른 동기 이름(없으면 이름 미선택) */
  var REVIEW_MIDS_KEY = 'smm_my_review_mids'; /* 내 후기 id → 매장 id (이 기기 가본 곳 계산용) */
  var UNLINKED_KEY = 'smm_unlinked_visits';   /* 이름 없이 남긴 별점·후기 {매장id: {score?, review?, reviewIds?, at}} */
  var ROSTER = [];                       /* 동기 명단(가나다순) — /api/load.roster */
  var EMPTY_SET = new Set();

  var mapEl = document.getElementById('map');
  var appEl = document.getElementById('app');
  /* 데스크톱(>= 900px)에서는 부팅 전부터 우측 목록 패널을 열린 상태로 그려 둔다(부트 오버레이 아래) */
  if (window.matchMedia && window.matchMedia('(min-width: 900px)').matches) appEl.classList.add('side-open');

  var CAMPUS = null, CATS = [], PLACES = [], BYID = new Map();
  var detailDraw = null;
  var DETAIL_SRC = 'detail';            /* 상세로 들어온 경로 — 상세 시트 지도 버튼 클릭의 map_click source('detail'|'random') */
  var REAL_INFO = null;                  /* assets/real_info.json — 실 DB merchant_id 키, 정적 조회 맵 */
  var gpsMarkerObj = null, gpsEl = null, hotEl = null, hotMarkerObj = null, hotRingId = null;
  var map = null, booted = false, lastZoomBucket = null, dataSeq = 0;
  /* v16.7: 상세를 여닫아도 지도 카메라(center/zoom)를 절대 움직이지 않는다 — v16.6 의 detailCam·fitBounds 제거 */

  var S = {
    /* v16.2: excluded = 제외 카테고리(기본 카페·주점) — 지도·목록·랜덤·카운트 모두에서 제외.
       카테고리 칩 3단계 순환: neutral → selected(S.f.cat) → excluded(S.f.excluded) → neutral ('− 제외' 토글 없음) */
    f: {dist:500, cat:null, excluded:new Set(['카페·제과', '주점']), q:'', qRaw:''},     /* 기본 반경 500m (점심 1시간 기준) */
    show: {g:true, b:true, y:true, r:false, c:true},   /* 기본 노출: 🟢·🔵·🟡·⚪(문 닫음) */
    sort: 'dist',
    sel: null, hot: null, peek: false, side: 'list', searchOpen: true,
    gps: null, v: null, writing: false,
    myRating: {}, myReviewIds: {}, writingRating: false, writingReview: false, deletingReview: false,
    hoursEditing: false,
    menuSheetOpen: false, menuBusy: false,
    /* v15: 이름 선택 + 찜/가본 곳 */
    me: null,                                   /* 고른 이름 (null = 이름 미선택) */
    quick: null,                                /* null | 'fav' | 'visited' */
    nameFavs: new Set(), nameVisited: new Set(), nameRatings: {}, nameReviewIds: {},
    profileFor: null, deviceVisited: new Set(), myReviewMids: {}, unlinked: {},
    favBusy: false, linking: false, nameSheetOpen: false, pendingFav: null
  };
  loadMyRating();
  loadMyReviewIds();
  loadMe();
  loadReviewMids();
  loadUnlinked();
  rebuildDeviceVisited();
  window.__mealState = S;
  window.__mealPlaces = PLACES;

  function hav(lat1, lon1, lat2, lon2){
    var R = 6371000, p = Math.PI / 180;
    var x = Math.sin(p*(lat2-lat1)/2)*Math.sin(p*(lat2-lat1)/2) + Math.cos(p*lat1)*Math.cos(p*lat2)*Math.sin(p*(lon2-lon1)/2)*Math.sin(p*(lon2-lon1)/2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  function distOf(p){ return S.gps ? Math.round(hav(S.gps.lat, S.gps.lon, p.lat, p.lon)) : p.dist; }
  function walkOf(p){ return Math.max(1, Math.ceil(distOf(p) / 70)); }
  /* 별점·후기 (v8) — 새 Dynamo 키 rt=[평균, 인원] · rc=후기 수 · rv=후기 목록 */
  function ratingOf(p){ return (p && p.rt) ? p.rt : null; }
  function ratingCount(p){ return ratingOf(p) ? ratingOf(p)[1] : 0; }
  function ratingAvg(p){ return ratingOf(p) ? ratingOf(p)[0] : 0; }
  function reviewCount(p){ return (p && p.rc) ? p.rc : 0; }
  function reviewsOf(p){ return (p && p.rv) ? p.rv : []; }
  function fmtAvg(a){ return (Math.round(Number(a) * 10) / 10).toFixed(1); }

  /* v14 지도 라벨용 축약명 — DB 원본 이름(p.name)은 절대 건드리지 않는다.
     · 괄호 지점명 (독산점)·(가산점) 등 괄호 내용 제거
     · 뒤쪽 지점 접미사 토큰(서울가산점·독산점·독산직영점·가산디지털점·금천점 등) 제거
     · 앞뒤 수식어 토큰(불맛전문 등)과 매장 카테고리 글자(중복 표시 방지: 자작나무 카페 → 자작나무) 제거 */
  var CAT_PARTS = {'한식':['한식'],'중식':['중식'],'일식':['일식'],'양식':['양식'],'분식·간편식':['분식','간편식','분식·간편식'],'치킨·피자':['치킨','피자','치킨·피자'],'주점':['주점'],'카페·제과':['카페','제과','카페·제과']};
  var NAME_MODS = {'불맛전문':1,'숯불전문':1,'전문':1,'전문점':1,'요리전문점':1,'본점':1,'직영점':1,'지점':1,'24시':1,'24시간':1,'수제':1,'원조':1};
  var NAME_PLACE_RE = /(?:서울|경기|인천|부산|대구|대전|광주|금천|독산|가산|구로|남문|홈플러스|현대|지식산업센터|시티렉스|테라타워|아스크타워|KS타워|KM타워|두산위브|센트럴|푸르지오시티|별빛|디지털단지|디지털|롯데|클래식|사거리|\d+동|\d+호|\d+차|역)/g;
  function shortName(name, cat){
    var orig = String(name || '');
    var s = orig.replace(/\(.*?\)/g, ' ').replace(/（.*?）/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s) s = orig.trim();
    var toks = s.split(' ').filter(function(t){ return !!t; });
    while (toks.length > 1 && (/점$/.test(toks[toks.length - 1]) || NAME_MODS[toks[toks.length - 1]])) toks.pop();
    if (toks.length === 1 && /점$/.test(toks[0])) {
      var t = toks[0], cut = -1, sufs = ['요리전문점', '전문점', '직영점', '지점'];
      for (var si = 0; si < sufs.length; si++) {
        var sf = sufs[si];
        if (t.length - sf.length >= 2 && t.slice(-sf.length) === sf) { cut = t.length - sf.length; break; }
      }
      if (cut < 0) {
        NAME_PLACE_RE.lastIndex = 0;
        var mm;
        while ((mm = NAME_PLACE_RE.exec(t))) {
          if (mm.index >= 2) { cut = mm.index; break; }
        }
      }
      if (cut >= 2) toks[0] = t.slice(0, cut);
    }
    var banned = {};
    (CAT_PARTS[cat] || []).forEach(function(w){ banned[w] = 1; });
    if (cat) banned[cat] = 1;
    Object.keys(NAME_MODS).forEach(function(w){ banned[w] = 1; });
    toks = toks.filter(function(t){ return !banned[t]; });
    s = toks.join(' ').trim() || s;
    if (!s) s = orig;
    return s.length > 12 ? s.slice(0, 11) + '…' : s;
  }
  function campusShort(name){
    var s = String(name || '새싹 금천캠퍼스').replace(/\s*캠퍼스\s*$/, '').trim();
    return s || '캠퍼스';
  }

  /* ---------- projection helpers (MapLibre world = 512 * 2^z) ---------- */
  function worldSize(z){ return 512 * Math.pow(2, z); }
  function lngLatToWorld(lon, lat, z){
    var ws = worldSize(z);
    var x = (lon + 180) / 360 * ws;
    var s = Math.max(-0.9999999, Math.min(0.9999999, Math.sin(lat * Math.PI / 180)));
    var y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * ws;
    return [x, y];
  }
  function worldToLngLat(x, y, z){
    var ws = worldSize(z);
    var lon = x / ws * 360 - 180;
    var n = Math.PI - 2 * Math.PI * y / ws;
    var lat = 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return [lon, lat];
  }
  function appRect(){ return appEl.getBoundingClientRect(); }
  function hdrBottomPx(){ return Math.round($('.hdr').getBoundingClientRect().bottom - appRect().top); }
  function peekTopPx(){ return Math.round($('#peek').getBoundingClientRect().top - appRect().top); }
  function bandTop(){ return appEl.classList.contains('sheet-open') ? 14 : hdrBottomPx() + 8; }
  /* v16.6: 모바일은 하단 목록이 없어 지도가 화면 끝까지 — bandBottom 은 화면 하단 여백만 */
  function bandBottom(){ return isDesktop() ? mapEl.clientHeight - 16 : mapEl.clientHeight - 14; }
  function bandCenterY(){ return (bandTop() + bandBottom()) / 2; }
  function syncChrome(){
    var ar = appRect();
    var hb = $('.hdr').getBoundingClientRect().bottom - ar.top;
    var ph = isDesktop() ? $('#peek').getBoundingClientRect().height : 0;
    document.documentElement.style.setProperty('--hdr-b', Math.round(hb) + 'px');
    document.documentElement.style.setProperty('--peek-h', Math.round(ph) + 'px');
    schedulePinLayout();
  }

  /* =====================================================================
     데스크톱(>= 900px) 우측 분할 패널 — 목록(#peek)/상세(#sheet) + 지도 패딩
     · 지도는 항상 전체 화면(full-bleed) 캔버스 그대로 두고,
       오른쪽 패널이 덮는 만큼 map.easeTo({padding:{right}}) 만 움직인다
       → 캔버스 리사이즈·타일 재렌더 없이 60fps 로 부드럽게 따라온다
     · S.side: 'list'(목록) | 'detail'(상세) | 'hidden'(전체 지도)
     ===================================================================== */
  var DESKTOP_MQ = '(min-width: 900px)';
  function isDesktop(){ return !!(window.matchMedia && window.matchMedia(DESKTOP_MQ).matches); }
  function prefersReducedMotion(){ return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  /* cubic-bezier(0.22, 1, 0.36, 1) — 패널 슬라이드와 같은 곡선으로 지도 패딩을 움직인다 */
  function cubicBezier(x1, y1, x2, y2){
    function A(a, b){ return 1 - 3 * b + 3 * a; }
    function B(a, b){ return 3 * b - 6 * a; }
    function C(a){ return 3 * a; }
    function calc(t, a, b){ return ((A(a, b) * t + B(a, b)) * t + C(a)) * t; }
    function slope(t, a, b){ return 3 * A(a, b) * t * t + 2 * B(a, b) * t + C(a); }
    return function(x){
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      var t = x;
      for (var i = 0; i < 6; i++) {
        var cx = calc(t, x1, x2) - x;
        if (Math.abs(cx) < 1e-4) break;
        var d = slope(t, x1, x2);
        if (Math.abs(d) < 1e-6) break;
        t -= cx / d;
      }
      return calc(t, y1, y2);
    };
  }
  var SIDE_EASE = cubicBezier(0.22, 1, 0.36, 1);
  function panelWidthPx(){
    var w = peekEl ? peekEl.offsetWidth : 0;
    if (!w) w = Math.min(400, Math.max(340, Math.round(window.innerWidth * 0.30)));
    return w;
  }
  function mapPadRight(){
    if (!isDesktop()) return 0;
    return (S.side === 'list' || S.side === 'detail') ? panelWidthPx() : 0;
  }
  function hdrClearPx(){
    if (!isDesktop()) return 0;
    return Math.max(0, Math.round($('.hdr').getBoundingClientRect().bottom - appRect().top) + 10);
  }
  function desktopPad(){ return {top: hdrClearPx(), bottom: 0, left: 0, right: mapPadRight()}; }
  function setMapPadding(animate){
    if (!map || !isDesktop()) return;
    var pad = desktopPad(), cur = map.getPadding();
    if (cur && Math.abs(cur.top - pad.top) < 0.5 && Math.abs(cur.left - pad.left) < 0.5 && Math.abs(cur.bottom - pad.bottom) < 0.5 && Math.abs(cur.right - pad.right) < 0.5) return;
    if (animate && !prefersReducedMotion()) map.easeTo({padding: pad, duration: 320, easing: SIDE_EASE, essential: true});
    else map.setPadding(pad, {duration: 0});
  }
  function setSideClasses(next){
    S.side = next;
    appEl.classList.toggle('side-open', next === 'list' || next === 'detail');
    appEl.classList.toggle('side-detail', next === 'detail');
    appEl.classList.toggle('side-hidden', next === 'hidden');
    schedulePinLayout();
  }
  function setSide(next){
    if (!isDesktop()) return;
    setSideClasses(next);
    setMapPadding(true);
  }
  /* v16.7: 상세 프레이밍 제거 — 상세를 열어도 지도 확대·fitBounds·이동을 하지 않는다(사용자가 직접 확대/축소하며 본다).
     v16.5~16.6 의 fitDetailDesktop(DETAIL_MAX_ZOOM/DETAIL_PAD_EXTRA)은 삭제. */
  function resetDetail(){
    S.sel = null; S.hot = null;
    hideHotRing(); hideToast(); clearRoute(); resetCompose();
    refreshPins(); renderPeek();
  }
  function closeDetailDesktop(){
    if (!isDesktop()) return;
    resetDetail();
    setSide('hidden');
  }
  function backToListDesktop(){
    if (!isDesktop()) return;
    resetDetail();
    setSideClasses('list');
    setMapPadding(false);
  }
  function initSide(){
    if (!isDesktop()) return;
    setSideClasses(S.sel != null ? 'detail' : 'list');
    setMapPadding(false);
  }
  function onDesktopChange(){
    cancelRoulette();
    if (!map) return;
    if (isDesktop()) {
      var inDetail = S.sel != null;
      $('#sheet').classList.remove('open');
      $('#scrim').classList.remove('open');
      appEl.classList.remove('sheet-open', 'peek-open');
      S.peek = false;
      setSideClasses(inDetail ? 'detail' : 'list');
      setMapPadding(false);
      if (inDetail) { var dp = BYID.get(S.sel); if (dp) renderSheet(dp); schedulePinLayout(); }
      else centerOnCampus(16);
      syncSearchPanel();
    } else {
      appEl.classList.remove('side-open', 'side-detail', 'side-hidden');
      S.side = 'list';
      map.setPadding({top: 0, bottom: 0, left: 0, right: 0}, {duration: 0});
      if (S.sel != null) {
        var p = BYID.get(S.sel);
        if (p) {
          renderSheet(p);
          setPeek(false);
          resetMobileSheetState();
          $('#sheet').classList.add('open');
          $('#scrim').classList.add('open');
          appEl.classList.add('sheet-open');
        }
      } else {
        applyPeekState(S.peek, false);
        centerOnCampus(16);
      }
      syncSearchPanel();
    }
  }

  /* ---------- data (/api/load) ---------- */
  function applyLoad(d){
    if (!d || !d.m || !d.campus) return false;
    if (d.v != null) S.v = String(d.v);
    CAMPUS = d.campus;
    if (d.cats && d.cats.length) CATS = d.cats;
    if (Array.isArray(d.roster) && d.roster.length) ROSTER = d.roster.slice();   /* v15: 동기 명단(가나다순) */
    var next = [];
    for (var i = 0; i < d.m.length; i++) {
      var a = d.m[i];
      if (a[8] == null || a[9] == null) continue;
      var lat = Number(a[8]), lon = Number(a[9]);
      if (!isFinite(lat) || !isFinite(lon)) continue;
      var catName = CATS[a[3]] || '기타';
      var st = ST[a[5]] ? String(a[5]) : 'y';
      var dist = (a[4] == null) ? Math.round(hav(CAMPUS.lat, CAMPUS.lon, lat, lon)) : Number(a[4]);
      var pid = Number(a[0]);
      var dy = (d.dyn && d.dyn[String(pid)]) || null;
      var rv = (dy && Array.isArray(dy.rv)) ? dy.rv : [];
      var rt = (dy && Array.isArray(dy.rt) && dy.rt.length === 2 && Number(dy.rt[1]) > 0) ? [Number(dy.rt[0]), Number(dy.rt[1])] : null;
      var rc = (dy && dy.rc != null) ? Number(dy.rc) : rv.length;
      /* v15.1: 최근 확인 기록 [status, nickname, note, created_at, id] — 직전 상태 안내용 */
      var lg = (dy && Array.isArray(dy.lg)) ? dy.lg : [];
      next.push({
        id: pid, name: String(a[1] == null ? '' : a[1]), short: shortName(a[1], catName),
        cat: catName, cshort: CAT_SHORT[catName] || catName, catKey: CATKEY[catName] || 'default',
        addr: a[2] ? String(a[2]) : '', dist: dist, status: st, base: ST[a[7]] ? String(a[7]) : st,
        phone: a[6] ? String(a[6]) : '', lat: lat, lon: lon,
        rt: rt, rc: (isFinite(rc) && rc > 0) ? rc : 0, rv: rv,
        /* 사용자가 수정한 영업시간(dyn.hr) — 없으면 정적 real_info의 영업시간을 쓴다 */
        hrs: (dy && dy.hr) ? String(dy.hr) : '', hb: (dy && dy.hb) ? String(dy.hb) : '', ha: (dy && dy.ha) ? String(dy.ha) : '',
        /* v16.13: 사용자가 수정한 대표 메뉴(dyn.mn [[메뉴명, 가격|null]]) — 없으면 정적 real_info 메뉴 */
        mn: (dy && Array.isArray(dy.mn)) ? dy.mn.map(function(x){ var pr = (x && x[1] != null && x[1] !== '' && isFinite(Number(x[1])) && Number(x[1]) > 0) ? Math.round(Number(x[1])) : null; return [String((x && x[0]) || ''), pr]; }).filter(function(x){ return !!x[0]; }) : null,
        mb: (dy && dy.mb) ? String(dy.mb) : '', ma: (dy && dy.ma) ? String(dy.ma) : '',
        logs: lg
      });
    }
    next.sort(function(x, y){ return x.dist - y.dist || x.id - y.id; });
    PLACES = next;
    BYID = new Map(PLACES.map(function(p){ return [p.id, p]; }));
    window.__mealPlaces = PLACES;
    syncMyReviewMids();
    if (booted) syncAfterLoad();
    return true;
  }
  function refreshFromServer(){
    if (!S.v) return;
    fetch('api/load?v=' + encodeURIComponent(S.v), {cache: 'no-store'}).then(function(r){
      return r.ok ? r.json() : null;
    }).then(function(d){
      if (!d || d.same || !d.m) return;
      applyLoad(d);
    }).catch(function(){});
  }
  setInterval(function(){ if (!document.hidden) refreshFromServer(); }, POLL_MS);
  document.addEventListener('visibilitychange', function(){ if (!document.hidden) refreshFromServer(); });

  /* ---------- map ---------- */
  function initMap(style){
    map = new maplibregl.Map({
      container: 'map',
      style: style,
      center: [CAMPUS.lon, CAMPUS.lat],
      zoom: 16,
      minZoom: 14.2,
      maxZoom: 18,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      scrollZoom: true,   /* v16.5: 마우스 휠·트랙패드 핀치(ctrl+wheel) 확대/축소 */
      fadeDuration: 0,
      renderWorldCopies: false,
      localIdeographFontFamily: "'Apple SD Gothic Neo','Pretendard','Noto Sans KR',sans-serif"
    });
    window.__mealMap = map;
    window.__mapIdle = false;
    window.__mapIdleSeq = 0;
    window.__mealLoaded = false;
    map.touchZoomRotate.disableRotation();

    map.on('movestart', function(){ window.__mapIdle = false; });
    /* v14: 핀·라벨·배지는 HTML 오버레이 — 이동 중에는 좌표만 따라 옮기고, 멈추면(moveend/zoomend/idle) 충돌 재계산 */
    map.on('move', function(){
      if (pinMoveRaf) return;
      pinMoveRaf = requestAnimationFrame(function(){ pinMoveRaf = 0; updatePinPositions(); });
    });
    map.on('moveend', function(){ zoomClass(); schedulePinLayout(); });
    map.on('zoom', function(){ zoomClass(); applyCampusRingScale(); });
    map.on('zoomend', function(){ zoomClass(); applyCampusRingScale(); schedulePinLayout(); syncZoomButtons(); });
    map.on('dragstart', function(){ cancelRoulette(); });   /* v16: 사용자가 지도를 끌면 진행 중 룰렛 정리 */
    /* v16.5: 휠·트랙패드 핀치 확대/축소도 지도 조작 — 진행 중 룰렛 정리(핀 위 wheel도 캔버스 컨테이너로 버블링) */
    var wheelHost = (map.getCanvasContainer && map.getCanvasContainer()) || mapEl;
    wheelHost.addEventListener('wheel', function(){ cancelRoulette(); }, {passive: true});
    /* v16.7: 지도 빈 곳 클릭 → 선택 해제(모바일: 상세 시트 닫기 + 말풍선·경로 해제 / 데스크톱: 상세 패널을 목록으로 되돌리고 말풍선·경로 해제).
       핀·라벨·말풍선 클릭은 onPinLayerClick 이 stopPropagation 하므로 여기로 오지 않는다. */
    map.on('click', function(){
      if (Date.now() - pinMultiTouchEndAt < 400) return;
      if (isDesktop()) {
        if (S.sel != null) { backToListDesktop(); return; }
        if (S.hot != null) { clearHot(); clearRoute(); hideToast(); }
        return;
      }
      if (appEl.classList.contains('sheet-open')) { closeSheet(); return; }
      if (S.f.qRaw && S.searchOpen !== false) dismissMobileSearch();
      if (S.hot != null) { clearHot(); clearRoute(); hideToast(); }
    });
    syncZoomButtons();
    map.on('idle', function(){ window.__mapIdle = true; window.__mapIdleSeq += 1; schedulePinLayout(); });
    map.on('error', function(e){ console.error('map error: ' + (e && e.error ? e.error.message : e)); });
    map.on('load', boot);
  }

  function centerOnCampus(z){
    if (isDesktop()) {
      /* 데스크톱: 지도 패딩(우측 패널 + 상단 플로팅 헤더) 안의 정중앙에 캠퍼스를 놓는다 */
      map.jumpTo({center: [CAMPUS.lon, CAMPUS.lat], zoom: z, padding: desktopPad()});
      return;
    }
    var p = lngLatToWorld(CAMPUS.lon, CAMPUS.lat, z);
    var W = mapEl.clientWidth, H = mapEl.clientHeight;
    var cx = p[0] - 14;                          // 동쪽 핀 여유: 캠퍼스가 중심보다 14px 동쪽
    var cy = p[1] + (H / 2 - bandCenterY());
    var c = worldToLngLat(cx, cy, z);
    map.jumpTo({center: [c[0], c[1]], zoom: z});
  }

  function zoomClass(){
    var out = map.getZoom() <= 15.5;
    appEl.classList.toggle('zoomout', out);
  }

  /* =====================================================================
     v16 ① 실제 반경 300m / 500m 원 (MapLibre GeoJSON 레이어 — 실제 미터 축척)
     · 새싹 금천 중심 128각형 Polygon: 300m 원 + 500m 원(300~500m 도넛 채우기 — 겹침 없음)
     · v16.1: 초록(비플식권)·파랑(제로페이)·빨강 핀색과 겹치지 않게 색 교체
     · v16.2: 더 밝고 산뜻하게 — 300m = 밝은 앰버/골드 #d97706, 500m = 소프트 라벤더 #a78bfa,
       선은 살짝 더 진하게(점선 dash [1.5,2.2] / [1.5,2.4], 1.1~1.3px / 1.05~1.25px 유지)
     · 도로·건물 위, HTML 핀 오버레이 아래. 선택된 반경 쪽 선을 더 선명하게 강조.
     ===================================================================== */
  var RADIUS_GEO_N = 128;
  var RADIUS_PAINT = {
    300: {line:'#d97706', offOp:0.52, onOp:0.72, offW:1.1, onW:1.3, offFill:0.065, onFill:0.09},
    500: {line:'#a78bfa', offOp:0.45, onOp:0.65, offW:1.05, onW:1.25, offFill:0.05, onFill:0.075}
  };
  var radiusBBox = {};
  function destPoint(lat, lon, bearingDeg, distM){
    var R = 6371000.0, br = bearingDeg * Math.PI / 180, p1 = lat * Math.PI / 180, l1 = lon * Math.PI / 180, dr = distM / R;
    var p2 = Math.asin(Math.sin(p1) * Math.cos(dr) + Math.cos(p1) * Math.sin(dr) * Math.cos(br));
    var l2 = l1 + Math.atan2(Math.sin(br) * Math.sin(dr) * Math.cos(p1), Math.cos(dr) - Math.sin(p1) * Math.sin(p2));
    return [l2 * 180 / Math.PI, p2 * 180 / Math.PI];
  }
  function circleRing(lat, lon, radiusM, clockwise){
    var ring = [];
    for (var i = 0; i < RADIUS_GEO_N; i++) {
      var b = clockwise ? (i * 360 / RADIUS_GEO_N) : (360 - i * 360 / RADIUS_GEO_N);
      ring.push(destPoint(lat, lon, b, radiusM));
    }
    ring.push(ring[0].slice());
    return ring;
  }
  function buildRadiusGeoJson(){
    var lat = CAMPUS.lat, lon = CAMPUS.lon;
    var r300 = circleRing(lat, lon, 300, false);     /* exterior: 반시계(RFC 7946) */
    var r300cw = circleRing(lat, lon, 300, true);    /* hole: 시계 */
    var r500 = circleRing(lat, lon, 500, false);
    radiusBBox = {};
    [300, 500].forEach(function(rm){
      var ring = rm === 300 ? r300 : r500, minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
      for (var i = 0; i < ring.length; i++) {
        if (ring[i][0] < minLon) minLon = ring[i][0];
        if (ring[i][0] > maxLon) maxLon = ring[i][0];
        if (ring[i][1] < minLat) minLat = ring[i][1];
        if (ring[i][1] > maxLat) maxLat = ring[i][1];
      }
      radiusBBox[rm] = [[minLon, minLat], [maxLon, maxLat]];
    });
    return {type:'FeatureCollection', features:[
      {type:'Feature', properties:{k:'300'}, geometry:{type:'Polygon', coordinates:[r300]}},
      {type:'Feature', properties:{k:'500'}, geometry:{type:'Polygon', coordinates:[r500]}},
      {type:'Feature', properties:{k:'500ring'}, geometry:{type:'Polygon', coordinates:[r500, r300cw]}}
    ]};
  }
  function addRadiusLayers(){
    if (!map || !CAMPUS || map.getSource('radius-geo')) return;
    map.addSource('radius-geo', {type:'geojson', data: buildRadiusGeoJson()});
    map.addLayer({id:'radius-500-fill', type:'fill', source:'radius-geo', filter:['==', ['get', 'k'], '500ring'], paint:{'fill-color':RADIUS_PAINT[500].line, 'fill-opacity':RADIUS_PAINT[500].onFill}});
    map.addLayer({id:'radius-300-fill', type:'fill', source:'radius-geo', filter:['==', ['get', 'k'], '300'], paint:{'fill-color':RADIUS_PAINT[300].line, 'fill-opacity':RADIUS_PAINT[300].onFill}});
    map.addLayer({id:'radius-500-line', type:'line', source:'radius-geo', filter:['==', ['get', 'k'], '500'], layout:{'line-cap':'butt', 'line-join':'round'}, paint:{'line-color':RADIUS_PAINT[500].line, 'line-opacity':RADIUS_PAINT[500].onOp, 'line-width':RADIUS_PAINT[500].onW, 'line-dasharray':[1.5, 2.4]}});
    map.addLayer({id:'radius-300-line', type:'line', source:'radius-geo', filter:['==', ['get', 'k'], '300'], layout:{'line-cap':'butt', 'line-join':'round'}, paint:{'line-color':RADIUS_PAINT[300].line, 'line-opacity':RADIUS_PAINT[300].onOp, 'line-width':RADIUS_PAINT[300].onW, 'line-dasharray':[1.5, 2.2]}});
    syncRadiusStyle();
  }
  /* 선택된 반경(300m/500m) 쪽 선·채우기를 살짝 더 선명하게, 반대쪽은 은은하게
     · 300m 선택: 500m 점선·채우기 숨김 — 300m 원만
     · 500m 선택: 300m + 500m(300~500m 도넛) 둘 다 */
  function syncRadiusStyle(){
    if (!map || !map.getLayer || !map.getLayer('radius-300-line')) return;
    var on300 = S.f.dist === 300;
    var p3 = RADIUS_PAINT[300], p5 = RADIUS_PAINT[500];
    map.setLayoutProperty('radius-500-line', 'visibility', on300 ? 'none' : 'visible');
    map.setLayoutProperty('radius-500-fill', 'visibility', on300 ? 'none' : 'visible');
    map.setLayoutProperty('radius-300-line', 'visibility', 'visible');
    map.setLayoutProperty('radius-300-fill', 'visibility', 'visible');
    map.setPaintProperty('radius-300-line', 'line-opacity', on300 ? p3.onOp : p3.offOp);
    map.setPaintProperty('radius-300-line', 'line-width', on300 ? p3.onW : p3.offW);
    map.setPaintProperty('radius-300-fill', 'fill-opacity', on300 ? p3.onFill : p3.offFill);
    map.setPaintProperty('radius-500-line', 'line-opacity', on300 ? p5.offOp : p5.onOp);
    map.setPaintProperty('radius-500-line', 'line-width', on300 ? p5.offW : p5.onW);
    map.setPaintProperty('radius-500-fill', 'fill-opacity', on300 ? p5.offFill : p5.onFill);
  }
  /* v16: 새싹 금천 점선 링 — 줌 16 이상은 최대 42px 고정, 그보다 축소하면 지도 축척에 맞춰 함께 축소(줌 14.2에서 ≈12px) */
  function campusRingScale(){
    var z = map ? map.getZoom() : 16;
    return Math.max(0.1, Math.min(1, Math.pow(2, z - 16)));
  }
  function applyCampusRingScale(){
    if (!pinRingEl || !map) return;
    var k = campusRingScale();
    pinRingEl.style.transform = 'scale(' + k.toFixed(4) + ')';
    pinRingEl.setAttribute('data-scale', k.toFixed(3));
    /* 점선 간격·굵기를 화면 픽셀 기준으로 유지(링이 작아져도 단정하게) — v16.1: 더 연하고 자잘하게 2.2/3.4 */
    if (pinRingCircleEl) pinRingCircleEl.setAttribute('stroke-dasharray', (2.2 / k).toFixed(2) + ' ' + (3.4 / k).toFixed(2));
  }

  /* =====================================================================
     v14 지도 마커(A안) — HTML 오버레이
     · 흰 원형 이모지 핀(32px, 테두리 2.5px=식권 상태색, 아래 작은 꼬리) + 박스 없는 헤일로 맨글씨(핀 바로 아래 중앙)
     · 선택된 가게(핀 탭·목록 탭·랜덤 뽑기 동일): 고대비 검정 알약 말풍선 [이모지 짧은가게명 · ★5.0] + 꼬리 + 앵커 점
     · 새싹 금천 출발 기준점: 고대비 검정 배지 [🏫 새싹 금천 | 출발] + 꼬리 + 위치 점 + 은은한 점선 반경 링
     · 핀은 실제 좌표(map.project)에 고정. 겹침은 우선순위(선택 > 별점 > 상태 g/b/c > 거리)대로
       겹치는 하위 라벨만 숨기고 핀은 유지한다(선택·확대 시 다시 표시).
     · v4~v13의 네이티브 circle/symbol 레이어(점·라벨)는 없애고 이 오버레이가 단독으로 그린다.
     ===================================================================== */
  var CAT_EMOJI = {'한식':'🍚','중식':'🍜','일식':'🍣','양식':'🍝','분식·간편식':'🍢','치킨·피자':'🍗','주점':'🍺','카페·제과':'☕'};
  var PIN_CO = {g:'#16a34a', b:'#2563eb', y:'#9ca3af', r:'#dc2626', c:'#9ca3af'};
  var PIN_RANK = {g:0, b:1, c:2, y:3, r:4};
  var pinLayer = null, pinItemsBox = null, pinItems = new Map();
  var pinRingEl = null, pinRingCircleEl = null, pinDotEl = null, pinBadgeEl = null, pinTailEl = null;
  var pinMeasure = {badgeW: 125, badgeH: 32};
  var pinCampus = {vis: false, badge: false, off: null};
  var pinRelayoutRaf = 0, pinMoveRaf = 0;
  var pinInfo = {pins: 0, labels: 0, shown: [], active: null, badge: false};

  function pinActiveId(){ return S.hot != null ? S.hot : S.sel; }
  function pinEmoji(p){ return CAT_EMOJI[p.cat] || '🍽️'; }
  function pinStar(p){ return ratingCount(p) > 0 ? ('★' + fmtAvg(ratingAvg(p))) : ''; }
  function pinOvl(a, b, pad){
    pad = pad || 0;
    return !(a.x2 + pad <= b.x1 || b.x2 + pad <= a.x1 || a.y2 + pad <= b.y1 || b.y2 + pad <= a.y1);
  }

  function ensurePinLayer(){
    if (pinLayer) return;
    pinLayer = document.createElement('div');
    pinLayer.className = 'pin-layer';
    var compactStyle = document.createElement('style');
    compactStyle.textContent = [
      '.pin-item.pin-compact{z-index:3}',
      '.pin-compact .pin-btn{width:20px;height:20px;left:-10px;top:-32px;border-radius:50%}',
      '.pin-compact .pin-body{left:4px;top:4px;width:12px;height:12px;background:var(--pc);border:2px solid white;box-shadow:0 1px 3px #17255440}',
      '.pin-compact .pe,.pin-compact .pin-tail{display:none}',
      '.pin-compact .pin-btn:hover .pin-body,.pin-compact .pin-btn:focus-visible .pin-body{transform:scale(1.3)}'
    ].join('');
    document.head.appendChild(compactStyle);
    pinLayer.innerHTML =
      '<svg class="c-ring" width="92" height="92" viewBox="-46 -46 92 92" aria-hidden="true">' +
        '<circle r="42" fill="rgba(17,24,39,0.035)" stroke="rgba(17,24,39,0.24)" stroke-width="1.3" stroke-dasharray="2.2 3.4" stroke-linecap="round" vector-effect="non-scaling-stroke"/>' +
      '</svg>' +
      '<div class="c-dot" aria-hidden="true"></div>' +
      '<div class="c-badge" aria-hidden="true"><span class="e">🏫</span><span class="t"></span><span class="sub">출발</span></div>' +
      '<div class="c-badge-tail" aria-hidden="true"></div>' +
      '<div class="pin-items"></div>';
    /* v14.1: 핀 오버레이는 MapLibre 캔버스 컨테이너 안에 붙인다.
       MapLibre 핸들러 매니저는 '캔버스 컨테이너에 포함된 터치'만 지도 제스처로 세므로(_getMapTouches),
       핀·라벨·말풍선 위에서 시작한 두 손가락 핀치·한 손가락 드래그도 지도가 그대로 처리한다.
       (#map 바로 밑에 두면 핀 위 터치가 지도에서 빠져 핀치가 죽고, iOS에선 페이지 확대로 샌다.) */
    var pinHost = (map && map.getCanvasContainer) ? map.getCanvasContainer() : mapEl;
    pinHost.appendChild(pinLayer);
    pinItemsBox = pinLayer.querySelector('.pin-items');
    pinRingEl = pinLayer.querySelector('.c-ring');
    pinRingCircleEl = pinRingEl.querySelector('circle');
    pinDotEl = pinLayer.querySelector('.c-dot');
    pinBadgeEl = pinLayer.querySelector('.c-badge');
    pinTailEl = pinLayer.querySelector('.c-badge-tail');
    pinBadgeEl.querySelector('.t').textContent = campusShort(CAMPUS ? CAMPUS.name : '새싹 금천캠퍼스');
    pinBadgeEl.style.display = 'none'; pinTailEl.style.display = 'none';
    pinDotEl.style.display = 'none'; pinRingEl.style.display = 'none';
    pinLayer.addEventListener('click', onPinLayerClick);
  }
  function measurePinChrome(){
    if (!pinBadgeEl) return;
    var prev = pinBadgeEl.style.display;
    pinBadgeEl.style.display = 'inline-flex';
    pinMeasure.badgeW = Math.ceil(pinBadgeEl.getBoundingClientRect().width) || 125;
    pinMeasure.badgeH = Math.ceil(pinBadgeEl.getBoundingClientRect().height) || 32;
    if (prev === 'none') pinBadgeEl.style.display = 'none';
  }
  function onPinLayerClick(e){
    var t = e.target && e.target.closest ? e.target.closest('[data-pin-id]') : null;
    if (!t) return;
    if (Date.now() - pinMultiTouchEndAt < 400) return;      /* 핀치(두 손가락) 직후 올라오는 합성 클릭은 무시 */
    e.stopPropagation();
    var id = Number(t.getAttribute('data-pin-id'));
    if (!id) return;
    if (S.sel === id && S.hot == null) return;      /* 같은 매장 재탭: 시트 유지 */
    openSheet(id, 'pin');
  }

  function pinItemHtml(p, active){
    var em = pinEmoji(p), star = pinStar(p), nm = esc(p.short), label = esc(p.name);
    if (active) {
      /* v15.1: 선택 말풍선(랜덤·핀 탭·목록 탭 공통) — 이름 옆 같은 줄에 연한 거리·도보 시간 */
      return '<button class="pin-anchor" type="button" data-pin-id="' + p.id + '" aria-label="' + label + ' 상세 보기"><i></i></button>' +
        '<div class="pin-bub" data-pin-id="' + p.id + '"><span class="be">' + em + '</span><span class="bn">' + nm + '</span>' +
        (star ? '<span class="br">· ' + star + '</span>' : '') +
        '<span class="bd">' + distOf(p) + 'm · 도보 ' + walkOf(p) + '분</span></div>' +
        '<div class="pin-bub-tail" aria-hidden="true"></div>';
    }
    var inner = '<span class="nm">' + nm + '</span>' + (star ? '<span class="rt">' + star + '</span>' : '');
    return '<button class="pin-btn" type="button" data-pin-id="' + p.id + '" aria-label="' + label + ' 상세 보기" style="--pc:' + (PIN_CO[p.status] || '#2563eb') + '">' +
        '<span class="pin-body"><span class="pe">' + em + '</span></span><span class="pin-tail"></span></button>' +
      '<div class="pin-lb" data-pin-id="' + p.id + '"><div class="hl-back" aria-hidden="true">' + inner + '</div><div class="hl-front">' + inner + '</div></div>';
  }

  function measurePinItem(it){
    if (it.bub) {
      var br = it.bub.getBoundingClientRect();
      if (br.width > 0) { it.bw = Math.ceil(br.width); it.bh = Math.ceil(br.height) || 36; }
    } else if (it.lb) {
      var lr = it.lb.getBoundingClientRect();
      if (lr.width > 0) { it.w = Math.ceil(lr.width); it.h = Math.ceil(lr.height) || 19; }
    }
  }
  function remeasurePins(){
    measurePinChrome();
    pinItems.forEach(measurePinItem);
    schedulePinLayout();
  }

  function syncPins(){
    if (!map) return;
    ensurePinLayer();
    var active = pinActiveId();
    var list = PLACES.filter(pass);
    pinItems = new Map();
    pinItemsBox.innerHTML = '';
    var frag = document.createDocumentFragment();
    var ids = [], names = [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      var el = document.createElement('div');
      el.className = 'pin-item' + (p.id === active ? ' sel' : '');
      el.setAttribute('data-id', String(p.id));
      el.innerHTML = pinItemHtml(p, p.id === active);
      frag.appendChild(el);
      pinItems.set(p.id, {p: p, id: p.id, el: el, lb: el.querySelector('.pin-lb'), bub: el.querySelector('.pin-bub'),
        bubTail: el.querySelector('.pin-bub-tail'), w: 0, h: 0, bw: 0, bh: 0, x: 0, y: 0,
        active: p.id === active, pinShown: false, lbShown: false, star: pinStar(p)});
      ids.push(p.id); names.push(p.short);
    }
    pinItemsBox.appendChild(frag);
    if(dishes && dishes.length){
      dishes.forEach(function(d){
        var item=pinItems.get(d.p.id);
        if(item)item.el.classList.add('meal-source');
      });
      dishPosition();
    }
    pinItems.forEach(measurePinItem);       /* 라벨·말풍선 크기 1회 실측(한 번의 reflow) */
    dataSeq += 1;
    window.__layoutCount = dataSeq;
    window.__layoutZoom = map.getZoom();
    window.__layoutCenter = map.getCenter().toArray();
    window.__mealLayout = {zoom: map.getZoom(), active: list.length, ids: ids, names: names, sel: S.sel, hot: S.hot};
    relayoutPins();
  }

  function schedulePinLayout(){
    if (pinRelayoutRaf) return;
    pinRelayoutRaf = requestAnimationFrame(function(){ pinRelayoutRaf = 0; relayoutPins(); });
  }

  /* 지도 위 고정 UI(헤더·목록·상세 시트·FAB·저작권 표기)의 현재 사각형 — 핀·라벨이 가리지 않게 한다.
     v16.12: 패널 사각형에 여유(pad)를 더하지 않는다 — 핀은 '핀 원 중심'이 패널 안에 실제로 들어갈 때만 숨기고,
     라벨은 패널 경계와 1px만 띄운다(예전엔 핀 박스 36×42 + 2px 여유가 걸치기만 해도 가장자리 핀·라벨이 통째로 사라졌다). */
  function pinChromeRects(){
    var mr = mapEl.getBoundingClientRect();
    var W = mapEl.clientWidth, H = mapEl.clientHeight;
    var panels = [], labels = [], fabs = [], fabRects = [];
    function vis(el){
      if (!el) return false;
      var cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.5) return false;
      var r = el.getBoundingClientRect();
      return r.width >= 2 && r.height >= 2 && r.right > mr.left && r.left < mr.right && r.bottom > mr.top && r.top < mr.bottom;
    }
    function rectOf(el){
      var r = el.getBoundingClientRect();
      return {x1: r.left - mr.left, y1: r.top - mr.top, x2: r.right - mr.left, y2: r.bottom - mr.top};
    }
    function addPanel(sel, pad){
      var el = typeof sel === 'string' ? document.querySelector(sel) : sel;
      if (!vis(el)) return;
      var r = rectOf(el);
      panels.push({x1: r.x1 - pad, y1: r.y1 - pad, x2: r.x2 + pad, y2: r.y2 + pad});
    }
    addPanel('.hdr', 0);
    addPanel('#peek', 0);
    addPanel('#sheet', 0);
    addPanel('.osm', 0);
    addPanel('#mealActions', 3);
    addPanel('#btnShowList', 0);
    ['#mapctl', '#zoomCtl'].forEach(function(csel){
      var mc = document.querySelector(csel);
      if (!vis(mc)) return;
      Array.prototype.forEach.call(mc.querySelectorAll('button'), function(btn){
        if (!vis(btn)) return;
        var r = rectOf(btn);
        labels.push({x1: r.x1 - 2, y1: r.y1 - 2, x2: r.x2 + 2, y2: r.y2 + 2});
        fabs.push({cx: (r.x1 + r.x2) / 2, cy: (r.y1 + r.y2) / 2});
        fabRects.push({x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2});
      });
    });
    return {W: W, H: H, panels: panels, labels: labels, fabs: fabs, fabRects: fabRects};
  }

  function pinPriority(a, b){
      var ra = ratingCount(a.p) > 0 ? 0 : 1, rb = ratingCount(b.p) > 0 ? 0 : 1;
      if (ra !== rb) return ra - rb;
      var sa = PIN_RANK[a.p.status] == null ? 9 : PIN_RANK[a.p.status];
      var sb = PIN_RANK[b.p.status] == null ? 9 : PIN_RANK[b.p.status];
      if (sa !== sb) return sa - sb;
      var da = distOf(a.p), db = distOf(b.p);
      if (da !== db) return da - db;
      return a.id - b.id;
  }

  // 같은 좌표만 엇갈린 줄에 배치한다. 줌과 선택이 바뀌어도 가게 순서는 유지한다.
  function spreadOffsetsFor(list){
    var n = list.length, z = map ? map.getZoom() : 16;
    if (n < 2) return n ? [[0,0]] : [];
    var step = Math.max(19, Math.min(44, 27 + (z - 16) * 6));
    var rows = Math.round(Math.sqrt(n * 0.86));
    var out = [];
    for (var row = 0; row < rows; row++){
      var count = Math.floor(n / rows) + (row < n % rows ? 1 : 0);
      var shift = rows === 1 || n % rows ? 0 : (row % 2 ? 0.2 : -0.2);
      for (var col = 0; col < count; col++){
        var x = col - (count - 1) / 2 + shift;
        var y = row - (rows - 1) / 2;
        out.push([Math.round(step * (x - 0.10 * y)), Math.round(step * (y + 0.10 * x))]);
      }
    }
    return out;
  }

  function compactPins(items){
    var z = map.getZoom(), gap = z <= 15.5 ? 48 : z < 16.5 ? 25 : 0;
    var main = [];
    items.slice().sort(function(a,b){
      return Number(b.active) - Number(a.active) || pinPriority(a,b);
    }).forEach(function(it){
      var dot = !it.active && gap > 0 && main.some(function(other){
        var dx = it.x - other.x, dy = it.y - other.y;
        return dx * dx + dy * dy < gap * gap;
      });
      it.compact = dot;
      it.el.classList.toggle('pin-compact', dot);
      if (!dot) { main.push(it); return; }
      it.pinBox = {x1:it.x-6, x2:it.x+6, y1:it.y-28, y2:it.y-16};
      if (it.lb) it.lb.style.display = 'none';
    });
  }

  function pinSpreadOffsets(){
    var groups = {};
    pinItems.forEach(function(it){
      var k = it.p.lat.toFixed(6) + ',' + it.p.lon.toFixed(6);
      (groups[k] = groups[k] || []).push(it);
    });
    Object.keys(groups).forEach(function(k){
      var g = groups[k], offs = spreadOffsetsFor(g);
      for (var i = 0; i < g.length; i++) { g[i].ox = offs[i][0]; g[i].oy = offs[i][1]; }
    });
  }
  /* 한 가게의 펼침 오프셋 [ox, oy] — pinSpreadOffsets 와 같은 규칙·같은 순서(pass 목록 순)로 계산 */
  function pinSpreadOffsetOf(p){
    if (!p) return [0, 0];
    var key = p.lat.toFixed(6) + ',' + p.lon.toFixed(6), g = [];
    for (var i = 0; i < PLACES.length; i++) {
      var q = PLACES[i];
      if (pass(q) && q.lat.toFixed(6) + ',' + q.lon.toFixed(6) === key) g.push(q);
    }
    var idx = g.indexOf(p);
    if (idx < 0) return [0, 0];
    return spreadOffsetsFor(g)[idx];
  }

  function applyCampusPos(cp){
    if (!pinCampus.vis) return;
    var off = pinCampus.off;
    pinRingEl.style.left = Math.round(cp.x + off.ring[0]) + 'px';
    pinRingEl.style.top = Math.round(cp.y + off.ring[1]) + 'px';
    applyCampusRingScale();
    pinDotEl.style.left = Math.round(cp.x + off.dot[0]) + 'px';
    pinDotEl.style.top = Math.round(cp.y + off.dot[1]) + 'px';
    if (pinCampus.badge) {
      pinBadgeEl.style.left = Math.round(cp.x + off.badge[0]) + 'px';
      pinBadgeEl.style.top = Math.round(cp.y + off.badge[1]) + 'px';
      pinTailEl.style.left = Math.round(cp.x + off.tail[0]) + 'px';
      pinTailEl.style.top = Math.round(cp.y + off.tail[1]) + 'px';
    }
  }

  function relayoutPins(){
    if (!pinLayer || !map || !CAMPUS) return;
    var geo = pinChromeRects();
    var W = geo.W, H = geo.H;
    var labelForb = geo.panels.concat(geo.labels);
    var pinForb = geo.panels;

    pinSpreadOffsets();     /* v16.12: 같은 좌표 무리 펼침 오프셋 */

    /* ----- 1) 핀 표시 판정: 핀은 유지(겹침으로 숨기지 않음).
       v16.12: 화면 밖이거나 '핀 원(32px) 중심'이 고정 UI(헤더·패널·FAB 버튼) 안에 실제로 들어간 경우에만 숨김.
       핀 몸통이 UI 경계에 살짝 걸친 정도(가장자리·헤더 바로 아래)는 그대로 보여준다. ----- */
    var visPins = [];
    pinItems.forEach(function(it){
      var pt = map.project([it.p.lon, it.p.lat]);
      it.x = pt.x + (it.ox || 0); it.y = pt.y + (it.oy || 0);
      var show = false;
      if (it.x >= 4 && it.x <= W - 4 && it.y >= 4 && it.y <= H - 4) {
        show = true;
        var pcx = it.x, pcy = it.active ? it.y : it.y - 22;
        for (var pi = 0; pi < pinForb.length && show; pi++) {
          var pf = pinForb[pi];
          if (pcx > pf.x1 && pcx < pf.x2 && pcy > pf.y1 && pcy < pf.y2) show = false;
        }
        for (var fi = 0; fi < geo.fabRects.length && show; fi++) {
          var fr = geo.fabRects[fi];
          if (pcx > fr.x1 - 2 && pcx < fr.x2 + 2 && pcy > fr.y1 - 2 && pcy < fr.y2 + 2) show = false;
        }
      }
      it.pinBox = it.active ? {x1: it.x - 9, y1: it.y - 9, x2: it.x + 9, y2: it.y + 9}
                            : {x1: it.x - 16, y1: it.y - 38, x2: it.x + 16, y2: it.y + 2};
      it.pinShown = show;
      it.lbShown = false;
      it.el.style.display = show ? '' : 'none';
      if (show) {
        it.el.style.transform = 'translate3d(' + Math.round(it.x) + 'px,' + Math.round(it.y) + 'px,0)';
        visPins.push(it);
      }
    });

    compactPins(visPins);

    /* ----- 2) 새싹 금천 출발 기준점(배지·꼬리·위치 점·점선 반경 링) ----- */
    var cp = map.project([CAMPUS.lon, CAMPUS.lat]);
    var campusVis = cp.x >= 0 && cp.x <= W && cp.y >= 0 && cp.y <= H;
    for (var ci = 0; ci < geo.panels.length && campusVis; ci++) {
      var pf = geo.panels[ci];
      if (cp.x > pf.x1 && cp.x < pf.x2 && cp.y > pf.y1 && cp.y < pf.y2) campusVis = false;
    }
    pinCampus = {vis: campusVis, badge: false, off: null, cp: campusVis ? {x: cp.x, y: cp.y} : null, badgeBox: null};
    if (campusVis) {
      var bw = pinMeasure.badgeW, bh = pinMeasure.badgeH;
      var by = Math.round(cp.y - 15 - bh);
      var centeredBx = Math.round(cp.x - bw / 2);
      var bx = Math.max(4, Math.min(W - 4 - bw, centeredBx));
      function badgeBoxAt(x){
        return {x1: x - 1, y1: by - 1, x2: x + bw + 1, y2: by + bh + 1};
      }
      function badgeBlocked(box){
        if (by < 2 || box.x1 < 0 || box.x2 > W) return true;
        for (var bi = 0; bi < geo.panels.length; bi++) if (pinOvl(box, geo.panels[bi], 0)) return true;
        for (var vi2 = 0; vi2 < visPins.length; vi2++) {
          var op = visPins[vi2];
          if (op.active) continue;
          if (pinOvl(box, op.pinBox, 0)) return true;
        }
        return false;
      }
      var badgeOk = !badgeBlocked(badgeBoxAt(bx));
      if (!badgeOk) {
        /* 핀이 배지 밑에 깔리지 않도록(핀은 유지) 배지를 좌우로만 살짝 비켜 놓는다 — 꼬리는 위치 점을 계속 가리킨다 */
        for (var step = 10; step <= 70 && !badgeOk; step += 10) {
          var cands = [bx + step, bx - step];
          for (var csi = 0; csi < cands.length && !badgeOk; csi++) {
            var cx2 = cands[csi];
            if (cx2 < 4 || cx2 + bw > W - 4) continue;
            if (!badgeBlocked(badgeBoxAt(cx2))) { bx = cx2; badgeOk = true; }
          }
        }
      }
      var bbx = badgeBoxAt(bx);
      pinCampus.badge = badgeOk;
      if (badgeOk) pinCampus.badgeBox = bbx;
      if (badgeOk) labelForb.push(bbx);
      labelForb.push({x1: cp.x - 9, y1: cp.y - 9, x2: cp.x + 9, y2: cp.y + 9});
      var tailX = Math.round(Math.max(bx + 12, Math.min(bx + bw - 12, cp.x)) - 5), tailY = by + bh - 5;
      pinCampus.off = {
        ring: [-46, -46], dot: [0, 0],
        badge: [bx - cp.x, by - cp.y], tail: [tailX - cp.x, tailY - cp.y]
      };
      pinRingEl.style.display = '';
      pinDotEl.style.display = '';
      if (badgeOk) { pinBadgeEl.style.display = 'inline-flex'; pinTailEl.style.display = ''; }
      else { pinBadgeEl.style.display = 'none'; pinTailEl.style.display = 'none'; }
      applyCampusPos(cp);
    } else {
      pinRingEl.style.display = 'none'; pinDotEl.style.display = 'none';
      pinBadgeEl.style.display = 'none'; pinTailEl.style.display = 'none';
    }

    /* ----- 3) 선택 말풍선(최우선): 앵커 점 위 고대비 검정 알약 [이모지 짧은가게명 · ★5.0] + 꼬리 ----- */
    var placed = [];
    var activeIt = (pinActiveId() != null) ? pinItems.get(pinActiveId()) : null;
    if (activeIt && activeIt.bub) {
      if (activeIt.pinShown) {
        var aw = activeIt.bw || 80, ah = activeIt.bh || 36;
        var ax = activeIt.x, ay = activeIt.y;
        var acx = Math.max(4 + aw / 2, Math.min(W - 4 - aw / 2, ax));
        var bLeft = Math.round(acx - aw / 2);
        var above = (ay - 14 - ah) >= 2;
        /* v16.5: 가까운 매장(최대 줌 16)에서는 선택 말풍선이 새싹 금천 배지·기준점과 겹칠 수 있다.
           배지·기준점을 가리지 않도록 말풍선을 좌우 중 가까운 쪽으로 비켜 놓는다(꼬리는 핀을 계속 가리킨다). */
        if (pinCampus.badge && pinCampus.badgeBox && pinCampus.cp) {
          var bb = pinCampus.badgeBox, cc0 = pinCampus.cp;
          var bTopT = Math.round(ay - 14 - ah);
          var bubBox = {x1: bLeft, y1: bTopT, x2: bLeft + aw, y2: bTopT + ah};
          var campusBlock = {x1: Math.min(bb.x1, cc0.x - 12), y1: Math.min(bb.y1, cc0.y - 12), x2: Math.max(bb.x2, cc0.x + 12), y2: Math.max(bb.y2, cc0.y + 12)};
          if (pinOvl(bubBox, campusBlock, 4)) {
            var cands = [Math.round(campusBlock.x1 - 8 - aw), Math.round(campusBlock.x2 + 8)];
            var best = null;
            for (var cb = 0; cb < cands.length; cb++) {
              var cx3 = cands[cb];
              if (cx3 < 4 || cx3 + aw > W - 4) continue;
              var cbox = {x1: cx3, y1: bTopT, x2: cx3 + aw, y2: bTopT + ah};
              var bad = false;
              for (var lf = 0; lf < labelForb.length && !bad; lf++) { if (labelForb[lf] !== bb && pinOvl(cbox, labelForb[lf], 0)) bad = true; }
              if (bad) continue;
              var cdist = Math.abs(cx3 - bLeft);
              if (!best || cdist < best.dist) best = {x: cx3, dist: cdist};
            }
            /* 모바일처럼 좌우 여유가 짧은 화면: 말풍선을 가까운 화면 끝으로 붙이고(4px), 그래도 배지와 겹치면
               배지를 좌우로 최소한만 밀어 둘이 나란히 보이게 한다(배지 꼬리는 계속 새싹 금천 기준점을 가리킨다). */
            if (!best) { best = {x: (bLeft - 4 <= (W - 4 - aw) - bLeft) ? 4 : (W - 4 - aw), dist: 0}; }
            bLeft = best.x;
            var bubBox2 = {x1: bLeft, y1: bTopT, x2: bLeft + aw, y2: bTopT + ah};
            if (pinOvl(bubBox2, bb, 4)) {
              var bw2 = bb.x2 - bb.x1 - 2, by2 = bb.y1 + 1, bx0 = bb.x1 + 1;
              var dbest = null;
              for (var ds = 2; ds <= 140; ds += 2) {
                var shifts = [ds, -ds];
                for (var si = 0; si < shifts.length; si++) {
                  var nbx = bx0 + shifts[si];
                  if (nbx < 4 || nbx + bw2 > W - 4) continue;
                  var nbox = {x1: nbx - 1, y1: by2 - 1, x2: nbx + bw2 + 1, y2: by2 + (bb.y2 - bb.y1 - 2) + 1};
                  if (pinOvl(nbox, bubBox2, 4)) continue;
                  var pbad = false;
                  for (var pj = 0; pj < geo.panels.length && !pbad; pj++) if (pinOvl(nbox, geo.panels[pj], 0)) pbad = true;
                  if (pbad) continue;
                  dbest = {bx: nbx, box: nbox}; break;
                }
                if (dbest) break;
              }
              if (dbest) {
                var cp0 = pinCampus.cp;
                bb.x1 = dbest.box.x1; bb.x2 = dbest.box.x2; bb.y1 = dbest.box.y1; bb.y2 = dbest.box.y2;
                var tX2 = Math.round(Math.max(dbest.bx + 12, Math.min(dbest.bx + bw2 - 12, cp0.x)) - 5);
                pinCampus.off.badge = [dbest.bx - cp0.x, by2 - cp0.y];
                pinCampus.off.tail = [tX2 - cp0.x, Math.round(by2 + (bb.y2 - bb.y1 - 2) - 5) - cp0.y];
                applyCampusPos(cp0);
              }
            }
          }
        }
        var bTop = above ? Math.round(ay - 14 - ah) : Math.round(ay + 14);
        var tTop = above ? Math.round(ay - 14) : Math.round(ay + 6);
        var tLeft = Math.round(Math.max(bLeft + 12, Math.min(bLeft + aw - 12, ax)) - 6);
        /* v16: 당첨 바운스 클래스는 재배치 때도 유지 */
        var bouncy = activeIt.bub.classList.contains('bounce') ? ' bounce' : '';
        activeIt.bub.className = (above ? 'pin-bub' : 'pin-bub down') + bouncy;
        activeIt.bubTail.className = above ? 'pin-bub-tail' : 'pin-bub-tail up';
        activeIt.bub.style.display = '';
        activeIt.bub.style.left = (bLeft - ax) + 'px';
        activeIt.bub.style.top = (bTop - ay) + 'px';
        activeIt.bubTail.style.display = '';
        activeIt.bubTail.style.left = (tLeft - ax) + 'px';
        activeIt.bubTail.style.top = (tTop - ay) + 'px';
        placed.push({x1: bLeft, y1: bTop, x2: bLeft + aw, y2: bTop + ah});
        placed.push({x1: ax - 8, y1: ay - 8, x2: ax + 8, y2: ay + 8});
      } else {
        activeIt.bub.style.display = 'none';
        activeIt.bubTail.style.display = 'none';
      }
    }

    /* ----- 4) 라벨(핀 바로 아래 중앙): 우선순위 별점 > 상태 g/b/c > 거리 순으로 자리 배정, 겹치면 그 라벨만 숨김 ----- */
    var cands = visPins.filter(function(it){ return !it.active && !it.compact && it.lb && it.w > 0; });
    cands.sort(pinPriority);
    function pinLabelCands(it){
      /* v16.12: 기본 자리(핀 바로 아래 중앙) → 아래 좌우 ±8~48px → 핀 위 → 핀 좌/우(세로 중앙·±12·±22)까지
         촘촘히 시도해 밀집 구역에서도 이름이 최대한 살아나게 한다. */
      var w = it.w, h = it.h, x = it.x, y = it.y, out = [], i;
      var dx = [0, 8, -8, 16, -16, 24, -24, 32, -32, 40, -40, 48, -48];
      for (i = 0; i < dx.length; i++) out.push([x - w / 2 + dx[i], y + 4]);
      for (i = 0; i < dx.length - 2; i++) out.push([x - w / 2 + dx[i], y - 40 - h - 1]);
      var sy = [y - 22 - h / 2, y - 22 - h / 2 - 12, y - 22 - h / 2 + 12, y - 22 - h / 2 - 22, y - 22 - h / 2 + 22];
      for (i = 0; i < sy.length; i++) { out.push([x + 18, sy[i]]); out.push([x - 18 - w, sy[i]]); }
      return out;
    }
    var shown = [];
    for (var k = 0; k < cands.length; k++) {
      var it = cands[k];
      var lw = it.w, lh = it.h;
      var cl = pinLabelCands(it);
      var ok = false, chosen = null;
      for (var cc = 0; cc < cl.length && !ok; cc++) {
        var lb = {x1: cl[cc][0], y1: cl[cc][1], x2: cl[cc][0] + lw, y2: cl[cc][1] + lh};
        ok = lb.x1 >= 1 && lb.x2 <= W - 1 && lb.y1 >= 1 && lb.y2 <= H - 1;
        if (ok) { for (var li = 0; li < labelForb.length; li++) if (pinOvl(lb, labelForb[li], 1)) { ok = false; break; } }
        if (ok) { for (var vi = 0; vi < visPins.length; vi++) { var o = visPins[vi]; if (o === it) continue; if (pinOvl(lb, o.pinBox, 0)) { ok = false; break; } } }
        /* v16.12: 라벨끼리 여유 2px → 0 — 라벨 박스 자체에 패딩(2·3px)이 있어 글자 간격은 4~6px 유지된다 */
        if (ok) { for (var pj = 0; pj < placed.length; pj++) if (pinOvl(lb, placed[pj], 0)) { ok = false; break; } }
        if (ok) { chosen = lb; placed.push(lb); }
      }
      if (ok && chosen) {
        it.lbShown = true; it.lb.style.display = '';
        it.lb.style.transform = 'none';
        it.lb.style.left = (chosen.x1 - it.x) + 'px';
        it.lb.style.top = (chosen.y1 - it.y) + 'px';
        shown.push(it.p.short + (it.star ? ' ' + it.star : ''));
      } else {
        it.lbShown = false; it.lb.style.display = 'none';
      }
    }
    /* v16.12: 선택한 가게가 펼쳐진 무리(같은 좌표)에 있으면 점선 경로 끝도 핀 자리(오프셋 반영)로 맞춘다 */
    if (activeIt && activeIt.pinShown && (activeIt.ox || activeIt.oy) && S.sel === activeIt.id && window.__mealRoute && map.getSource('route')) {
      var rll = map.unproject([activeIt.x, activeIt.y]);
      if (Math.abs(rll.lat - activeIt.p.lat) > 1e-9 || Math.abs(rll.lng - activeIt.p.lon) > 1e-9) {
        var ro = originLatLng(), rblue = !!S.gps;
        window.__mealRoute.dest = [rll.lat, rll.lng];
        setRouteData([[ro[1], ro[0]], [rll.lng, rll.lat]], rblue ? '#2563EB' : '#111111');
      }
    }
    pinInfo = {pins: visPins.length, labels: shown.length, shown: shown, active: pinActiveId(), badge: pinCampus.badge};
    window.__mealPinInfo = pinInfo;
  }

  /* 지도 이동·줌 애니메이션 중 매 프레임: 좌표만 따라 옮긴다(충돌 재계산은 moveend/idle에서) */
  function updatePinPositions(){
    if (!pinLayer || !map || !CAMPUS) return;
    pinItems.forEach(function(it){
      if (!it.pinShown) return;
      var pt = map.project([it.p.lon, it.p.lat]);
      it.x = pt.x + (it.ox || 0); it.y = pt.y + (it.oy || 0);
      it.el.style.transform = 'translate3d(' + Math.round(it.x) + 'px,' + Math.round(it.y) + 'px,0)';
    });
    if (pinCampus.vis) applyCampusPos(map.project([CAMPUS.lon, CAMPUS.lat]));
  }

  /* 랜덤·목록 강조 1곳: 가벼운 HTML 발광 링(핀·말풍선은 오버레이가 그린다) */
  function showHotRing(p, win){
    hideHotRing();
    if (!p) return;
    hotEl = document.createElement('div');
    hotEl.className = 'hotring ' + p.status + (win ? ' win' : '');
    hotEl.style.width = '0'; hotEl.style.height = '0'; hotEl.style.overflow = 'visible';
    hotEl.innerHTML = (win ? '<span class="wp p1"></span><span class="wp p2"></span>' : '') + '<span class="hg"></span><span class="hp"></span>';
    /* v16.12: 같은 좌표 무리에서 펼쳐진 핀 자리에 링이 오도록 오프셋 반영 */
    var hso = pinSpreadOffsetOf(p);
    hotMarkerObj = new maplibregl.Marker({element: hotEl, anchor: 'center', offset: [hso[0], hso[1]]}).setLngLat([p.lon, p.lat]).addTo(map);
    hotRingId = p.id;
  }
  function hideHotRing(){
    if (hotMarkerObj) { hotMarkerObj.remove(); hotMarkerObj = null; }
    hotEl = null; hotRingId = null;
  }

  /* ---------- filters / counts ---------- */
  function hay(p){
    var items = effectiveMenus(p).items;
    var menuTxt = '';
    for (var i = 0; i < items.length; i++) menuTxt += ' ' + items[i][0];
    return (p.name + ' ' + p.addr + ' ' + p.cat + menuTxt).toLowerCase();
  }
  /* v16.13: 검색어가 메뉴명에 매칭되면 그 메뉴 1개를 돌려준다 (목록·검색 드롭다운 행 보조 1줄) */
  function matchedMenu(p){
    if (!S.f.q) return null;
    var items = effectiveMenus(p).items;
    for (var i = 0; i < items.length; i++) {
      var nm = String(items[i][0] || '');
      if (nm.toLowerCase().indexOf(S.f.q) >= 0) return items[i];
    }
    return null;
  }
  function baseOk(p){
    if (distOf(p) > S.f.dist) return false;                 // 활성 반경(300m/500m) 안의 매장만
    if (S.f.excluded && S.f.excluded.has(p.cat)) return false;  // v16.1: 제외 카테고리(기본 카페·주점)
    if (S.f.cat && p.cat !== S.f.cat) return false;
    if (S.f.q && hay(p).indexOf(S.f.q) < 0) return false;
    if (isLateOpen(p) && !S.f.q) return false;              // v15.1: 13:00 이후 오픈 가게는 검색할 때만 보인다
    return true;
  }
  function pass(p){
    if (!S.show[p.status] || !baseOk(p)) return false;
    if (S.quick === 'fav' && !(S.me && S.nameFavs.has(p.id))) return false;
    if (S.quick === 'visited' && !visitedSet().has(p.id)) return false;
    return true;
  }
  function sortCmp(a, b){
    if (S.sort === 'rating') {
      /* 별점순: 별점 있는 매장 먼저 → 평균 높은 순 → 후기 많은 순 → 별점 인원 많은 순 → 가까운 순 */
      var ra = ratingCount(a) > 0, rb = ratingCount(b) > 0;
      if (ra !== rb) return ra ? -1 : 1;
      if (ra) {
        var av = ratingAvg(b) - ratingAvg(a); if (av) return av;
        var rv = reviewCount(b) - reviewCount(a); if (rv) return rv;
        var ct = ratingCount(b) - ratingCount(a); if (ct) return ct;
      }
    }
    return (distOf(a) - distOf(b)) || (a.id - b.id);
  }
  function exclusionRects(){
    var mr = mapEl.getBoundingClientRect(); var out = [];
    ['.hdr','.osm','.mapctl','#peek'].forEach(function(sel){
      var el = document.querySelector(sel); if (!el) return;
      var cs = window.getComputedStyle(el);
      if (cs.display === 'none' || parseFloat(cs.opacity) === 0) return;
      var r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      out.push({x1: r.left - mr.left, y1: r.top - mr.top, x2: r.right - mr.left, y2: r.bottom - mr.top});
    });
    return out;
  }
  function inView(p, rects){
    // 지도 위 고정 UI(헤더·peek·버튼)에 가리지 않는 영역에 핀 중심이 있는지
    var pt = map.project([p.lon, p.lat]);
    var W = mapEl.clientWidth, H = mapEl.clientHeight;
    if (pt.x < 4 || pt.x > W - 4 || pt.y < 4 || pt.y > H - 4) return false;
    for (var i = 0; i < rects.length; i++) {
      var r = rects[i];
      if (pt.x > r.x1 - 2 && pt.x < r.x2 + 2 && pt.y > r.y1 - 2 && pt.y < r.y2 + 2) return false;
    }
    return true;
  }
  function visiblePlaces(){
    var rects = exclusionRects();
    return PLACES.filter(function(p){ return pass(p) && inView(p, rects); }).sort(sortCmp);
  }
  /* 목록 = 현재 반경(300m/500m)·상태 칩·카테고리·검색어에 맞는 매장 전체 (화면 밖 매장도 탭하면 지도가 그곳으로 이동) */
  function listedPlaces(){
    return PLACES.filter(pass).sort(sortCmp);
  }

  function applyFilters(){
    if(dishes && dishes.length && dishes.some(function(d){
      var p=BYID.get(d.p.id);
      return !p || !pass(p);
    })) clearMeals();
    if (S.hot != null) {
      var hp = BYID.get(S.hot);
      if (!hp || !pass(hp)) { S.hot = null; hideHotRing(); if (S.sel == null) clearRoute(); }
    }
    /* v15.1: 검색어를 지워 13시 이후 오픈 가게가 다시 숨겨지면 열려 있던 상세도 닫는다 */
    if (S.sel != null) {
      var sp = BYID.get(S.sel);
      if (sp && isLateOpen(sp) && !S.f.q) {
        if (isDesktop()) { resetDetail(); setSide('list'); } else closeSheet();
      }
    }
    updateStatCounts();
    updateQuickCounts();
    renderPeek();
    syncPins();                 // GeoJSON 소스 setData 한 번으로 점·라벨 즉시 갱신(GPU)
  }

  function refreshPins(){ syncPins(); }

  /* ---------- peek list ---------- */
  function displayMenu(p,match){
    var items=effectiveMenus(p).items.filter(function(m){return m && String(m[0]||'').trim()});
    var m=match || items.find(function(m){return /\(대표\)/.test(m[0])}) ||
      items.find(function(m){return mealEligible(String(m[0]))}) || items[0];
    if(!m)return null;
    return {name:String(m[0]).replace(/\s*\(대표\)/g,'').trim(),price:Number(m[1]),p:p};
  }
  function displayEmoji(d){
    var hit=[[/피자/,'🍕'],[/초밥|회 |참치회/,'🍣'],[/삼겹|갈비살|곱창구이|왕갈비|족발/,'🥩'],[/빙수/,'🍧'],[/꽈배기|도넛/,'🍩'],[/닭갈비|치킨/,'🍗']].find(function(r){return r[0].test(d.name)});
    return hit?hit[1]:mealEmoji(d);
  }
  function rowHtml(p){
    var distTxt = (S.gps ? '내 위치 ' : '약 ') + distOf(p) + 'm';
    var sep = '<span class="sep">·</span>';
    var meta = '<span>' + esc(p.cat) + '</span>' + sep + '<span>' + esc(distTxt) + '</span>' + sep +
               '<span>도보 ' + walkOf(p) + '분</span>';
    var rcN = ratingCount(p), rvN = reviewCount(p), rate = '';
    if (rcN > 0 && rvN > 0) rate = '★ ' + fmtAvg(ratingAvg(p)) + ' · 후기 ' + rvN;
    else if (rcN > 0) rate = '★ ' + fmtAvg(ratingAvg(p));
    else if (rvN > 0) rate = '후기 ' + rvN;
    var flags = '';
    if (isFavId(p.id)) flags += '<span class="mflag fav" title="찜" aria-label="찜">♥</span>';
    if (isVisitedId(p.id)) flags += '<span class="mflag vis" title="가본 곳" aria-label="가본 곳">✓</span>';
    var lateEl = isLateOpen(p) ? '<span class="mlate" title="점심 불가 · 13시 이후 오픈">13시 이후 오픈</span>' : '';
    var mm = matchedMenu(p);
    var mmHtml = '';
    var desktop=isDesktop();
    var meal=desktop && displayMenu(p,mm);
    var alternate = '', subline = '';
    if (desktop) {
      var price = meal && meal.price > 0 && isFinite(meal.price) ? fmt(meal.price)+'원' : '가격 미확인';
      alternate = '<span class="alternate-title'+(meal?'':' missing')+'" title="'+esc((meal?meal.name+' · '+price:'메뉴 미등록')+' · '+p.name)+'">'+
        '<strong>'+esc(meal?meal.name:'메뉴 미등록')+'</strong>'+
        (meal?'<span class="price">'+esc(price)+'</span>':'')+'</span>';
      subline = '<span class="alternate-meta"><span class="for-store secondary">'+esc(p.cat+(S.gps?'':' · '+distTxt))+'</span>'+
        '<span class="for-menu secondary">'+esc(p.name)+'</span><span class="time">· 도보 '+walkOf(p)+'분</span></span>';
    } else if (mm) {
      var mmPrice = (mm[1] != null && isFinite(Number(mm[1])) && Number(mm[1]) > 0) ? '<span class="mmn-p">' + esc(fmt(mm[1])) + '원</span>' : '';
      mmHtml = '<div class="mmatch"><span class="mmk">메뉴</span><span class="mmn">' + esc(mm[0]) + '</span>' + mmPrice + '</div>';
    }
    return '<div class="row ' + p.status + (p.id === S.hot ? ' hot' : '') + '" data-id="' + p.id + '">' +
      '<div class="mline1">' +
        '<span class="mname rn">' + esc(p.name) + '</span>' + alternate + lateEl +
        (flags ? '<span class="mflags">' + flags + '</span>' : '') +
        (desktop && rate ? '<span class="mrate">'+esc(rate)+'</span>' : '') +
        '<span class="rstat ' + p.status + '">' + ST[p.status].short + '</span>' +
      '</div>' +
      mmHtml +
      '<div class="msub rmeta">' +
        (subline || '<span class="mmeta">' + meta + '</span>') +
        (!desktop && rate ? '<span class="mrate">' + esc(rate) + '</span>' : '') +
        '<button class="maplink rgo" data-map="' + p.id + '" type="button" aria-label="' + esc(p.name) + ' 네이버 지도로 길찾기(새 창)" title="네이버 지도로 길찾기">' +
          '<svg class="glyph" aria-hidden="true"><use href="#glyph-map-pin"></use></svg>지도' +
        '</button>' +
      '</div>' +
    '</div>';
  }
  function capText(n){
    var parts = [];
    if (S.quick === 'fav') parts.push('찜');
    if (S.quick === 'visited') parts.push('가본 곳');
    if (S.f.cat) parts.push(CAT_SHORT[S.f.cat] || S.f.cat);
    if (S.f.qRaw) parts.push("'" + S.f.qRaw + "' 검색");
    if (!parts.length) parts.push('전체');
    if (S.f.excluded && S.f.excluded.size) {
      parts.push(Array.from(S.f.excluded).map(function(c){ return CAT_SHORT[c] || c; }).join('·') + ' 제외');
    }
    parts.push(n + '곳');
    return parts.join(' · ');
  }
  function syncPeekSize(){
    /* v16.6: 모바일 #peek 은 하단 드로어가 아니라 검색 결과 드롭다운 — 높이 계산·고정은 데스크톱 우측 패널만 */
    if (isDesktop()) {
      var first = peekListEl.querySelector('.row') || peekListEl.querySelector('.empty');
      var rh = first ? Math.ceil(first.getBoundingClientRect().height) : 0;
      if (rh) { S.rowH = rh; peekListEl.style.setProperty('--row-h', rh + 'px'); }
      if (!peekDrag.active) {
        var target = Math.round(S.peek ? expandedPeekH() : collapsedPeekH()) + 'px';
        if (peekEl.style.height !== target) peekEl.style.height = target;
      }
    }
    syncChrome();
  }
  function renderPeek(){
    var list = listedPlaces();
    /* v16.6: 모바일은 하단 목록 없음 — 검색어가 있을 때만 실시간 검색 결과 드롭다운을 그린다 */
    if (!isDesktop() && !S.f.qRaw) {
      $('#capText').textContent = '';
      $('#peekList').innerHTML = '';
      syncSearchPanel();
      syncChrome();
      return;
    }
    for (var n = 0; n < 2; n++) {
      $('#capText').textContent = isDesktop() ? capText(list.length) : ('검색 결과 ' + list.length + '곳');
      $('#peekList').innerHTML = list.length
        ? list.map(rowHtml).join('')
        : (isDesktop()
            ? (S.f.qRaw
                ? '<div class="empty">‘' + esc(S.f.qRaw) + '’에 맞는 곳이 없어요.<br>대표 메뉴 기준 · 다른 메뉴명이나 매장명·주소로 검색해 보세요.</div>'
                : '<div class="empty">조건에 맞는 곳이 없어요.<br>상태 칩이나 반경(300m·500m)을 넓혀보세요.</div>')
            : '<div class="empty">‘' + esc(S.f.qRaw) + '’에 맞는 곳이 없어요.<br>대표 메뉴 기준 · 매장명·메뉴·주소를 다른 말로 검색해 보세요.</div>');
      syncPeekSize();
      var again = listedPlaces();
      var same = again.length === list.length && again.every(function(p, i){ return p.id === list[i].id; });
      if (same) break;
      list = again;
    }
    syncSearchPanel();
  }
  /* ---------- peek drawer: iOS식 손끝 드래그 (접힘 ≈102px ↔ 40vh, 위로 고무밴드 후 40vh 스냅) ---------- */
  var peekEl = $('#peek'), peekCapEl = $('#peekCap'), peekListEl = $('#peekList');
  S.rowH = 66;
  var peekDrag = {active: false, id: null, startY: 0, startH: 0};
  var peekSnapTimer = null;

  function peekCapH(){ return Math.round(peekCapEl.getBoundingClientRect().height) || 36; }
  function collapsedPeekH(){ return peekCapH() + (S.rowH || 66); }
  function expandedPeekH(){ return Math.round(window.innerHeight * 0.40); }
  function maxPeekH(){ return Math.round(window.innerHeight * 0.54); }

  function setPeekHeight(px, animate){
    clearTimeout(peekSnapTimer);
    peekEl.classList.remove('dragging');
    if (animate) {
      peekEl.classList.add('snapping');
      peekSnapTimer = setTimeout(function(){
        peekEl.classList.remove('snapping');
        syncChrome();
      }, 430);
    } else {
      peekEl.classList.remove('snapping');
    }
    peekEl.style.height = Math.round(px) + 'px';
    syncChrome();
  }
  function applyPeekState(expanded, animate){
    /* v16.6: 하단 목록 드로어 제거 — 모바일은 검색 결과 드롭다운(.m-open)만, 데스크톱은 우측 패널 고정. 상태·클래스만 정리 */
    S.peek = false;
    peekEl.classList.remove('expanded', 'snapping', 'dragging');
    appEl.classList.remove('peek-open');
  }
  function setPeek(open){ applyPeekState(open, true); }

  /* ---------- v16.6: 모바일 실시간 검색 결과 드롭다운(#peek.m-open) ---------- */
  function mobileSearchActive(){
    return !isDesktop() && !!S.f.qRaw && S.searchOpen !== false && !appEl.classList.contains('sheet-open');
  }
  function syncSearchPanel(){
    if (!peekEl) return;
    peekEl.classList.toggle('m-open', mobileSearchActive());
  }
  function dismissMobileSearch(){
    if (isDesktop()) return;
    S.searchOpen = false;
    syncSearchPanel();
    var qe = $('#q');
    if (qe && document.activeElement === qe) { try { qe.blur(); } catch (e) {} }
  }

  function peekDragStart(e){
    if (isDesktop()) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest && e.target.closest('button, a, input')) return;
    if (appEl.classList.contains('sheet-open')) return;
    peekDrag.active = true;
    peekDrag.id = e.pointerId;
    peekDrag.startY = e.clientY;
    peekDrag.startH = peekEl.getBoundingClientRect().height;
    peekEl.classList.remove('snapping');
    peekEl.classList.add('dragging');
    try { peekCapEl.setPointerCapture(e.pointerId); } catch (err) {}
    if (e.cancelable) e.preventDefault();
  }
  function peekDragMove(e){
    if (!peekDrag.active || e.pointerId !== peekDrag.id) return;
    var H0 = collapsedPeekH(), H40 = expandedPeekH(), Hmax = maxPeekH();
    var raw = peekDrag.startH + (peekDrag.startY - e.clientY);
    var H;
    if (raw > H40) H = Math.min(Hmax, H40 + Math.pow(raw - H40, 0.72) * 1.4);      // 40vh 위: 고무밴드 저항(≈54vh 상한)
    else if (raw < H0) H = Math.max(H0 - 24, H0 - Math.pow(H0 - raw, 0.72));       // 접힘 아래: 살짝만 딸려 내려옴
    else H = raw;
    peekEl.style.height = Math.round(H) + 'px';
    appEl.classList.toggle('peek-open', H >= (H0 + H40) / 2);
    syncChrome();
    if (e.cancelable) e.preventDefault();
  }
  function peekDragEnd(e){
    if (!peekDrag.active) return;
    if (e && e.pointerId != null && e.pointerId !== peekDrag.id) return;
    var pid = peekDrag.id;
    peekDrag.active = false;
    try { peekCapEl.releasePointerCapture(pid); } catch (err) {}
    var H0 = collapsedPeekH(), H40 = expandedPeekH();
    var cur = peekEl.getBoundingClientRect().height;
    applyPeekState(cur >= (H0 + H40) / 2, true);   // 중간점 넘으면 40vh, 아니면 접힘으로 스프링 복귀
    if (e && e.cancelable) e.preventDefault();
  }
  peekCapEl.addEventListener('pointerdown', peekDragStart);
  peekCapEl.addEventListener('pointermove', peekDragMove);
  peekCapEl.addEventListener('pointerup', peekDragEnd);
  peekCapEl.addEventListener('pointercancel', peekDragEnd);
  window.addEventListener('resize', function(){
    if (map) map.resize();
    schedulePinLayout();
    if (isDesktop()) {
      if (S.peek) applyPeekState(false, false);
      syncChrome();
      setMapPadding(false);
      return;
    }
    if (peekDrag.active) return;
    applyPeekState(S.peek, false);
  });
  window.addEventListener('orientationchange', function(){
    setTimeout(function(){ if (map) map.resize(); schedulePinLayout(); }, 60);
  });

  $('#peekList').addEventListener('click', function(e){
    var go = e.target.closest('.rgo');
    var row = e.target.closest('.row');
    /* v16.7: '📍 지도' 버튼 = 길찾기 ↗ 와 같은 네이버 지도 링크(naverUrl)를 새 탭으로 연다.
       내부 지도 이동·상세 패널 열기를 하지 않고 목록 그대로 유지. */
    if (go) {
      e.stopPropagation();
      e.preventDefault();
      var gp = BYID.get(Number(go.dataset.map));
      if (gp) {
        trackEvent('map_click', gp.id, {source: 'list'});
        var url = naverUrl(gp);
        var win = window.open(url, '_blank', 'noopener,noreferrer');
        if (win) { try { win.opener = null; } catch (err) {} }
      }
      return;
    }
    if (!row) return;
    var id = Number(row.dataset.id);
    /* v16.7: 행 클릭 → 상세 패널/시트 열기 + 점선 경로(drawRoute) + 검정 말풍선.
       지도 카메라(center/zoom)는 절대 움직이지 않는다(현재 화면 그대로) */
    dismissMobileSearch();
    openSheet(id, 'list');
  });

  /* ---------- header controls ---------- */
  function renderTabs(){
    $$('#sortSeg .tbtn').forEach(function(b){
      var on = (S.sort === b.dataset.sort);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $$('#radiusSeg .tbtn').forEach(function(b){
      var on = (S.f.dist === Number(b.dataset.dist));
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    /* v16.6: 모바일 원형 반경 토글(🎲 바로 위) — 글자·테두리 색 동기화 */
    var rt = $('#radiusToggle');
    if (rt) {
      rt.textContent = S.f.dist + 'm';
      rt.classList.toggle('r300', S.f.dist === 300);
      rt.classList.toggle('r500', S.f.dist === 500);
      rt.setAttribute('aria-label', '반경 300m/500m 전환 (현재 ' + S.f.dist + 'm)');
      rt.title = '반경 300m/500m 전환 · 현재 ' + S.f.dist + 'm';
    }
    $$('#catRow .tbtn').forEach(function(b){
      var cat = b.dataset.cat || null;
      var isEx = !!cat && S.f.excluded.has(cat);
      var on = cat ? (!isEx && S.f.cat === cat) : !S.f.cat;
      b.classList.toggle('excl', isEx);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      var lb = b.dataset.label || cat || '전체';
      var hint;
      if (!cat) hint = (S.f.cat || S.f.excluded.size) ? (lb + ' — 누르면 선택·제외 모두 해제') : (lb + ' — 선택·제외 없음');
      else if (isEx) hint = lb + ' 제외됨 — 누르면 해제';
      else if (S.f.cat === cat) hint = lb + ' 선택됨 — 누르면 제외';
      else hint = lb + ' — 누르면 선택';
      b.setAttribute('aria-label', hint);
      b.setAttribute('title', hint);
    });
    $$('#statRow .chip').forEach(function(b){
      var on = !!S.show[b.dataset.st];
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function updateStatCounts(){
    var c = {g:0, b:0, y:0, r:0, c:0};
    PLACES.forEach(function(p){ if (baseOk(p)) c[p.status] = (c[p.status] || 0) + 1; });
    $('#cntG').textContent = c.g;
    $('#cntB').textContent = c.b;
    $('#cntY').textContent = c.y;
    $('#cntR').textContent = c.r;
    $('#cntC').textContent = c.c;
    $$('#statRow .chip').forEach(function(b){
      var code = b.dataset.st;
      b.setAttribute('aria-label', ST[code].t + ' ' + (c[code] || 0) + '곳');
    });
  }
  (function(){
    var panel = $('#peek'), control = panel.querySelector('.name-switch');
    function setMode(mode){
    panel.classList.toggle('menu-mode',mode==='menu');
    panel.classList.toggle('store-mode',mode==='store');
    control.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===mode)));
  }
  control.onclick=function(e){
    var b=e.target.closest('button');
    if(!b || b.getAttribute('aria-pressed')==='true')return;
    setMode(b.dataset.mode);
    trackEvent('filter_change',null,{filter:'list_view',value:b.dataset.mode});
  };
  setMode('store');
  })();
  $('#peekCtl').addEventListener('click', function(e){
    var b = e.target.closest('.tbtn');
    if (!b) return;
    if (b.dataset.sort) {
      if (S.sort === b.dataset.sort) return;
      S.sort = b.dataset.sort;
      trackEvent('filter_change', null, {filter: 'sort', value: S.sort});
      renderTabs();
      renderPeek();
      toast(S.sort === 'rating' ? '별점 높은 순으로 정렬했어요' : '가까운 순으로 정렬했어요');
    } else if (b.dataset.dist) {
      setRadiusFromBtn(b);
    }
  });
  function setRadius(dist){
    dist = Number(dist);
    if (dist !== 300 && dist !== 500) return;
    if (S.f.dist === dist) return;
    cancelRoulette();
    S.f.dist = dist;
    trackEvent('filter_change', null, {filter: 'radius', value: String(dist)});
    renderTabs();
    syncRadiusStyle();
    applyFilters();
  }
  function setRadiusFromBtn(b){
    if (!b || !b.dataset.dist) return;
    setRadius(b.dataset.dist);
  }
  /* v16.6: 모바일 원형 반경 토글 — 누를 때마다 300m ↔ 500m */
  var radiusToggleEl = $('#radiusToggle');
  if (radiusToggleEl) radiusToggleEl.addEventListener('click', function(e){
    e.stopPropagation();
    setRadius(S.f.dist === 300 ? 500 : 300);
  });
  $('#catRow').addEventListener('click', function(e){
    var b = e.target.closest('.tbtn');
    if (!b) return;
    cancelRoulette();
    var cat = b.dataset.cat || null;
    if (!cat) {
      /* v16.2: 전체 — 선택(S.f.cat)·제외(S.f.excluded) 모두 비워 모든 칩을 neutral 로 */
      var hadCatFilter = !!S.f.cat || S.f.excluded.size > 0;
      S.f.cat = null;
      S.f.excluded.clear();
      if (hadCatFilter) trackEvent('filter_change', null, {filter: 'category', value: '전체', state: 'all'});
      renderTabs();
      applyFilters();
      return;
    }
    /* v16.2: 카테고리 칩 3단계 순환 — neutral → selected → excluded → neutral */
    if (S.f.excluded.has(cat)) {
      /* 3번째 클릭: excluded → neutral (제외 해제). 선택 중이던 다른 카테고리가 있으면 전체 보기로 돌아가 해제가 바로 보이게 */
      S.f.excluded.delete(cat);
      S.f.cat = null;
    } else if (S.f.cat === cat) {
      /* 2번째 클릭: selected → excluded (그 카테고리만 보기 → 제외) */
      S.f.cat = null;
      S.f.excluded.add(cat);
    } else {
      /* 1번째 클릭: neutral → selected (단일 선택, 제외 집합은 그대로) */
      S.f.cat = cat;
    }
    var catState = S.f.excluded.has(cat) ? 'excluded' : (S.f.cat === cat ? 'selected' : 'neutral');
    trackEvent('filter_change', null, {filter: 'category', value: cat, state: catState});
    renderTabs();
    applyFilters();
  });
  $('#statRow').addEventListener('click', function(e){
    var b = e.target.closest('.chip');
    if (!b) return;
    cancelRoulette();
    S.show[b.dataset.st] = !S.show[b.dataset.st];
    trackEvent('filter_change', null, {filter: 'status', value: b.dataset.st, active: !!S.show[b.dataset.st]});
    renderTabs();
    applyFilters();
  });
  /* v15: 찜 · 가본 곳 모아보기 칩 (하나만 켜짐 — 다시 누르면 해제) */
  var quickRowEl = $('#quickRow');
  if (quickRowEl) quickRowEl.addEventListener('click', function(e){
    var b = e.target.closest('.chip');
    if (!b) return;
    cancelRoulette();
    toggleQuick(b.dataset.quick);
  });
  var meBtnEl = $('#meBtn');
  if (meBtnEl) meBtnEl.addEventListener('click', function(){ S.pendingFav = null; openNameSheet(); });
  var qEl = $('#q'), searchWrapEl = $('#searchWrap'), qClearEl = $('#qClear');
  var searchTrackTimer = null;
  function syncQClear(){
    if (searchWrapEl) searchWrapEl.classList.toggle('q-nonempty', qEl.value.length > 0);
  }
  qEl.addEventListener('input', function(){
    cancelRoulette();
    S.f.qRaw = qEl.value.trim();
    S.f.q = S.f.qRaw.toLowerCase();
    S.searchOpen = true;
    syncQClear();
    applyFilters();
    if (searchTrackTimer) { clearTimeout(searchTrackTimer); searchTrackTimer = null; }
    if (S.f.qRaw) {
      searchTrackTimer = setTimeout(function(){
        searchTrackTimer = null;
        var cur = S.f.qRaw;
        if (!cur) return;
        trackEvent('search', null, {q: cur.slice(0, 40), results: listedPlaces().length});
      }, 500);
    }
  });
  if (qClearEl) qClearEl.addEventListener('click', function(e){
    e.preventDefault(); e.stopPropagation();
    cancelRoulette();
    qEl.value = '';
    S.f.qRaw = ''; S.f.q = ''; S.searchOpen = true;
    syncQClear();
    applyFilters();
    try { qEl.blur(); } catch (err) {}
  });

  /* ---------- origin → destination dashed route ---------- */
  function originLatLng(){ return S.gps ? [S.gps.lat, S.gps.lon] : [CAMPUS.lat, CAMPUS.lon]; }
  function setRouteData(coords, color){
    var src = map.getSource('route');
    if (!src) return;
    src.setData({type:'Feature', properties:{color: color || '#111111'}, geometry:{type:'LineString', coordinates: coords}});
  }
  function setRouteVis(blue){
    if (!map.getLayer('route-dash-dark')) return;
    map.setLayoutProperty('route-dash-dark', 'visibility', blue ? 'none' : 'visible');
    map.setLayoutProperty('route-dash-blue', 'visibility', blue ? 'visible' : 'none');
  }
  function clearRoute(){
    window.__mealRoute = null;
    setRouteData([], '#111111');
  }
  function drawRoute(p){
    clearRoute();
    var o = originLatLng();
    var blue = !!S.gps;
    window.__mealRoute = {origin: o, dest: [p.lat, p.lon], color: blue ? '#2563EB' : '#111111', dash: '1.4 2.2'};
    setRouteVis(blue);
    setRouteData([[o[1], o[0]], [p.lon, p.lat]], blue ? '#2563EB' : '#111111');
  }

  /* ---------- bottom sheet ---------- */
  function naverUrl(p){
    var oLat, oLon, oName;
    if (S.gps) { oLat = S.gps.lat; oLon = S.gps.lon; oName = '내 위치'; }
    else { oLat = CAMPUS.lat; oLon = CAMPUS.lon; oName = CAMPUS.name || '새싹 금천캠퍼스'; }
    var op = oLon.toFixed(7) + ',' + oLat.toFixed(7) + ',' + encodeURIComponent(oName) + ',,' ;
    var dp = p.lon.toFixed(7) + ',' + p.lat.toFixed(7) + ',' + encodeURIComponent(p.name) + ',,' ;
    return 'https://map.naver.com/p/directions/' + op + '/' + dp + '/-/walk';
  }
  function originText(){
    if (S.gps) return '출발: 내 위치(GPS) · 도보';
    return '출발: ' + (CAMPUS.name || '새싹 금천캠퍼스') + ' · 도보';
  }
  /* ---------- v9: 가까운 25곳 실제 대표 메뉴·영업시간 (정적 조회 맵, 없으면 미등록) ----------
     v10: 영업시간은 매장명 아래 한 줄 메타에 컴팩트로 합치고 → v16.3: 영업시간 구역 한 곳에만 표시하고,
          영업시간 문자열과 겹치지 않는 운영 정보(휴무·브레이크·라스트오더·점심 불가)만 보조 1줄로 모은다. ---------- */
  function realInfoOf(p){
    return (REAL_INFO && REAL_INFO.stores) ? REAL_INFO.stores[String(p.id)] : null;
  }
  /* =====================================================================
     v15.1: 점심(13:00) 이후 오픈 가게 자동 숨김 — isAfterLunchStart(hours)
     · 영업시간 문자열에서 '가장 이른 시작(오픈) 시각'이 13:00(=780분) 이상이면 true
     · 브레이크타임·라스트오더·마감 시각은 시작 시각으로 보지 않는다
     · 24시간/연중무휴, 빈 값, 못 읽는 문자열은 false (정보 없음으로 숨기지 않는다)
     ===================================================================== */
  function isAfterLunchStart(hoursStr){
    if (hoursStr == null) return false;
    var s = String(hoursStr).replace(/\s+/g, ' ').trim();
    if (!s) return false;
    if (/24\s*시간|연중\s*무휴|종일/.test(s)) return false;
    /* 괄호 안이 브레이크·휴게·라스트오더 등이면 통째로 빼고, 아니면 내용은 남긴다(예: (토 11:30~21:00)) */
    s = s.replace(/[(\[（【]([^)\]）】]*)[)\]）】]/g, function(m, inner){
      return /브레이크|휴게|라스트|주문\s*마감|준비|break/i.test(inner) ? ' ' : ' ' + inner + ' ';
    });
    var RANGE_SEP = /^(?:~|∼|〜|-|–|—|부터|에서|to\b|→|->)/i;
    var TOKEN_RE = /(?:(오전|오후|아침|점심|저녁|밤|낮|새벽)\s*)?(\d{1,2})\s*(?::\s*(\d{1,2})|시(?:\s*(\d{1,2})\s*분)?)/g;
    var parts = s.split(/[·•\/,;,\n]| 및 /);
    var starts = [];
    parts.forEach(function(part){
      var seg = String(part).trim();
      if (!seg) return;
      if (/브레이크|휴게|라스트|주문\s*마감|break/i.test(seg)) return;
      var toks = [], m;
      TOKEN_RE.lastIndex = 0;
      while ((m = TOKEN_RE.exec(seg)) !== null) {
        var mer = m[1] || '';
        var hh = parseInt(m[2], 10);
        var mm = m[3] != null ? parseInt(m[3], 10) : (m[4] != null ? parseInt(m[4], 10) : 0);
        if (!isFinite(hh) || hh > 24 || !isFinite(mm) || mm > 59) continue;
        if (mer === '오전' || mer === '아침' || mer === '새벽') { if (hh === 12) hh = 0; }
        else if (mer === '오후' || mer === '저녁' || mer === '밤' || mer === '낮') { if (hh < 12) hh += 12; }
        else if (mer === '점심') { if (hh <= 6) hh += 12; }
        toks.push({ start: m.index, end: m.index + m[0].length, min: hh * 60 + mm });
      }
      for (var i = 0; i < toks.length; i++) {
        var t = toks[i];
        var prevEnd = i > 0 ? toks[i - 1].end : 0;
        var nextStart = i + 1 < toks.length ? toks[i + 1].start : seg.length;
        var before = seg.slice(prevEnd, t.start).trim();
        var after = seg.slice(t.end, nextStart).trim();
        var tail = seg.slice(t.end).trim();
        if (RANGE_SEP.test(before) && !RANGE_SEP.test(after)) continue;      /* 범위의 끝(마감) 시각 */
        var isRangeStart = RANGE_SEP.test(after);
        var hasOpenWord = /오픈|시작|open/i.test(after) || /오픈|시작|open|부터/i.test(before) || /오픈|시작|open/i.test(tail);
        var hasCloseWord = /마감|종료|라스트|까지|close/i.test(after) && !isRangeStart && !/오픈|시작|open/i.test(after);
        if (hasCloseWord) continue;
        if (isRangeStart || hasOpenWord) starts.push(t.min);
      }
    });
    if (!starts.length) return false;
    for (var k = 0; k < starts.length; k++) if (starts[k] < 780) return false;
    return true;
  }

  /* =====================================================================
     v16.7: 점심 기준 영업시간 보조 정보 정리(화면 표시용 파싱/필터만 · DB 원본 값은 건드리지 않음)
     · 브레이크타임·라스트오더: 점심시간(11:30~13:30)에 겹치는 것만 표시 — 14:00 이후 시작·저녁 브레이크/라스트오더는 적지 않는다
     · 휴무: 토·일·공휴일·주말만 해당하면 적지 않고, 주중(월~금) 휴무만 표시
     ===================================================================== */
  var LUNCH_WIN_START = 11 * 60 + 30, LUNCH_WIN_END = 13 * 60 + 30;
  function clockTokens(str){
    var out = [], re = /(\d{1,2})\s*[:시]\s*(\d{1,2})?/g, m, s = String(str || '');
    while ((m = re.exec(s)) !== null) {
      var hh = Number(m[1]), mm = (m[2] != null && m[2] !== '') ? Number(m[2]) : 0;
      if (!(hh >= 0 && hh <= 24 && mm >= 0 && mm <= 59)) continue;
      out.push({idx: m.index, end: re.lastIndex, min: hh * 60 + mm});
    }
    return out;
  }
  /* 점심시간(11:30~13:30)과 겹치는 시각·시간대가 하나라도 있으면 true. 시각을 못 읽는 문구는 그대로 둔다(true) */
  function overlapsLunch(str){
    var s = String(str || '');
    if (!s.trim()) return false;
    var toks = clockTokens(s);
    if (!toks.length) return true;
    for (var i = 0; i < toks.length; i++) {
      var a = toks[i];
      if (i + 1 < toks.length) {
        var between = s.slice(a.end, toks[i + 1].idx);
        if (/[~∼〜\-–—]|부터|to/i.test(between)) {
          var b = toks[i + 1];
          var lo = Math.min(a.min, b.min), hi = Math.max(a.min, b.min);
          if (lo < LUNCH_WIN_END && hi > LUNCH_WIN_START) return true;
          i += 1;
          continue;
        }
      }
      if (a.min >= LUNCH_WIN_START && a.min <= LUNCH_WIN_END) return true;
    }
    return false;
  }
  /* 휴무 표시용: 주말(토·일·공휴일·주말)만이면 빈 문자열(숨김). 주중(월~금)이 하나라도 있으면 그대로 표시 */
  function weekdayClosedText(closed){
    var s = String(closed || '').trim();
    if (!s) return '';
    var t = s.replace(/평일|영업일|매일/g, '');
    var hasWeekday = /[월화수목금]/.test(t);
    var hasWeekend = /[토일]|주말|공휴일/.test(t);
    if (hasWeekend && !hasWeekday) return '';
    return s;
  }
  /* v16.7 추가: 새싹 금천은 평일만 운영 — 표시용 영업시간에서 주말(토·일·공휴일) 표기는 빼고 평일 영업시간만 남긴다.
     · '월~금 10:00~22:40 · 토·일 14:10~22:00' → '월~금 10:00~22:40'
     · '월~토 10:00~21:00' → '월~금 10:00~21:00' · '수~일 11:30~21:00' → '수~금 11:30~21:00'
     · '월~토 11:30~21:30 (토 11:30~21:00)' → '월~금 11:30~21:30'
     · 매일/24시간/연중무휴처럼 주말만 따로 적은 게 아닌 문구는 그대로 둔다. 원본 DB·정적 데이터는 수정하지 않는다 */
  function weekdayHoursText(hoursStr){
    if (hoursStr == null) return '';
    var s = String(hoursStr).replace(/\s+/g, ' ').trim();
    if (!s) return '';
    /* 괄호 안이 주말만 말하면(예: (토 11:30~21:00)) 통째로 뺀다 */
    s = s.replace(/[(\[（【]([^)\]）】]*)[)\]）】]/g, function(m, inner){
      var it = String(inner).replace(/매일|평일|영업일|익일/g, '');
      return (/[토일]|주말|공휴일/.test(it) && !/[월화수목금]/.test(it)) ? ' ' : m;
    });
    /* '월·수·금'처럼 요일을 가운뎃점으로 이은 요일 목록의 · 는 구분자로 쓰지 않도록 임시 보호 */
    s = s.replace(/([월화수목금토일])\s*·\s*(?=[월화수목금토일])/g, '$1\u0001');
    var parts = s.split(/\s*·\s*/);
    var out = [];
    parts.forEach(function(part){
      var p = part.replace(/\u0001/g, '·').trim();
      if (!p) return;
      var tt = p.replace(/평일|매일|영업일|익일/g, '');
      var hasWeekday = /[월화수목금]/.test(tt);
      var hasWeekend = /[토일]|주말|공휴일/.test(tt);
      if (hasWeekend && !hasWeekday) return;                 /* 주말만 해당하는 조각은 숨김 */
      if (hasWeekend && hasWeekday) {
        /* 주중~주말 범위(월~토·화~일 등)는 주말 끝을 금요일로 줄인다 */
        p = p.replace(/([월화수목금])\s*[~∼〜\-–—]\s*(?:토요일|일요일|토|일|주말|공휴일)/g, '$1~금');
        /* 남은 주말 토큰(예: '월·토')은 떼어낸다 */
        p = p.replace(/\s*[·,]\s*(?:토요일|일요일|토|일|주말|공휴일)(?=\s|$)/g, '');
      }
      p = p.replace(/\s+/g, ' ').trim();
      if (p) out.push(p);
    });
    return out.join(' · ');
  }

  /* v16.3: 경고문(warn)이 영업시간 텍스트와 같은 시각만 말하면 중복으로 본다.
     예) '주말 14:10 오픈 · 주말 점심 없음' + '토·일 14:10~22:00' → 영업시간 줄이 이미 말하므로 숨김 */
  function warnDuplicatesHours(warn, hours){
    var w = String(warn || '');
    if (!w) return true;
    var times = w.match(/\d{1,2}:\d{2}/g) || [];
    if (!times.length) return false;          /* 시각이 없는 경고는 중복으로 보지 않는다 */
    var h = String(hours || '');
    for (var i = 0; i < times.length; i++) if (h.indexOf(times[i]) < 0) return false;
    return true;
  }
  /* v16.3: 영업시간이 '미등록'이면 같은 말을 반복하는 조각('지도 서비스에 영업시간 미등록')은 빼고 남긴다
     v16.8: 영업시간이 '미등록'일 때 같은 뜻의 '방문 전 확인' 조각도 숨긴다 — 미등록 한 줄만 남김(표시용 필터만, 원본 데이터 무수정) */
  function sheetNoteText(info, hasHours){
    if (!info || !info.note) return '';
    if (hasHours) return String(info.note);
    var parts = String(info.note).split('·').map(function(s){ return s.trim(); }).filter(function(s){
      if (!s) return false;
      if (/영업시간\s*(미등록|없음|미확인)/.test(s)) return false;
      if (/^방문\s*전\s*확인$/.test(s)) return false;
      return true;
    });
    return parts.join(' · ');
  }
  /* 영업시간: 사용자가 수정한 DB 값(p.hrs)이 있으면 그것이 우선, 없으면 정적 정보(real_info) */
  function effectiveHours(p){
    if (p.hrs) return { text: p.hrs, edited: true };
    var info = realInfoOf(p);
    if (info && info.hoursVerified && info.hours) return { text: String(info.hours), edited: false };
    return { text: '', edited: false };
  }
  /* v16.13: 대표 메뉴 — 사용자가 수정한 DB 값(p.mn)이 있으면 그것이 우선, 없으면 정적 정보(real_info) 메뉴 */
  function effectiveMenus(p){
    if (p && Array.isArray(p.mn)) return { items: p.mn, edited: true, by: p.mb || '', at: p.ma || '', note: '', stale: false };
    var info = realInfoOf(p);
    if (info && info.menuVerified && info.menu && info.menu.length) {
      return { items: info.menu, edited: false, by: '', at: '', note: info.menuNote || '', stale: !!info.menuStale };
    }
    return { items: [], edited: false, by: '', at: '', note: '', stale: false };
  }
  /* v15.1: 이 가게의 영업시간(DB 수정값 우선 → 정적 실정보)으로 13시 이후 오픈 판정 */
  function isLateOpen(p){ return !!(p && isAfterLunchStart(effectiveHours(p).text)); }
  function shortDateTime(iso){
    var t = Date.parse(iso);
    if (!t) return '';
    var dt = new Date(t);
    return (dt.getMonth() + 1) + '/' + dt.getDate() + ' ' + ('0' + dt.getHours()).slice(-2) + ':' + ('0' + dt.getMinutes()).slice(-2);
  }
  function renderRealInfo(p){
    var info = realInfoOf(p);
    var hrs = effectiveHours(p);
    var menuEl = $('#shMenu'), menuNoteEl = $('#shMenuNote'), factsEl = $('#shFacts');
    var pillsEl = $('#shHoursPills'), auxEl = $('#shHoursAux'), noteEl = $('#shHoursNote');
    var hrsValEl = $('#shHoursVal'), hrsTagEl = $('#shHoursTag'), hrsEditEl = $('#shHoursEditBtn');
    var hrsFormEl = $('#shHoursForm'), hrsInputEl = $('#shHoursInput');
    /* v16.13: 대표 메뉴 — DB 수정값(p.mn) 우선, 없으면 정적 정보. 메뉴가 없어도 '대표 메뉴 + 연필 + 미등록' 줄을 남겨 누구나 추가할 수 있게 한다 */
    var menu = effectiveMenus(p);
    var menuItems = menu.items;
    var hasMenu = menuItems.length > 0;
    if (hasMenu) {
      menuEl.innerHTML = menuItems.map(function(m){
        var pr = (m[1] != null && isFinite(Number(m[1])) && Number(m[1]) > 0)
          ? '<span class="mpr">' + esc(fmt(m[1])) + '원</span>' : '';
        return '<div class="mrow' + (pr ? '' : ' nopr') + '"><span class="mnm">' + esc(m[0]) + '</span>' + pr + '</div>';
      }).join('');
    } else {
      menuEl.innerHTML = '<div class="unreg">미등록</div>';
    }
    if (factsEl) factsEl.hidden = false;
    var menuTagEl = $('#shMenuTag');
    if (menuTagEl) {
      menuTagEl.hidden = !menu.edited;
      menuTagEl.title = menu.edited ? ((menu.by ? menu.by + ' · ' : '') + (menu.at ? shortDateTime(menu.at) : '') + ' 수정').trim() : '';
    }
    if (hasMenu && !menu.edited && menu.note) {
      menuNoteEl.textContent = menu.note;
      menuNoteEl.classList.toggle('stale', !!menu.stale);
      menuNoteEl.hidden = false;
    } else {
      menuNoteEl.hidden = true; menuNoteEl.textContent = '';
    }
    /* v16.3: 영업시간 보조 1줄 — 영업시간 문자열에 없는 핵심 운영 정보(휴무·브레이크·라스트오더·점심 불가)만 모은다.
       경고문·휴무 등이 영업시간 문자열과 겹치면 중복이라 넣지 않는다. 정적 조사(real_info) 값은 사용자가 영업시간을 고쳤으면 숨긴다 */
    var ht = hrs.text || '';
    var aux = [];
    if (info && !hrs.edited) {
      var closedTxt = weekdayClosedText(info.closed);
      if (closedTxt && ht.indexOf(closedTxt + ' 휴무') < 0 && ht.indexOf(closedTxt + '휴무') < 0) aux.push(closedTxt + ' 휴무');
      if (info.breakTime && ht.indexOf(info.breakTime) < 0 && overlapsLunch(info.breakTime)) aux.push('브레이크 ' + info.breakTime);
      if (info.lastOrder && ht.indexOf(info.lastOrder) < 0 && overlapsLunch(info.lastOrder)) aux.push('라스트오더 ' + info.lastOrder);
    }
    if (isLateOpen(p)) aux.push('점심 불가');
    if (info && !hrs.edited && info.warn && !warnDuplicatesHours(info.warn, ht)) aux.push(info.warn);
    auxEl.textContent = aux.join(' · ');
    auxEl.hidden = !aux.length;
    /* v15: 별점이나 후기를 남긴 가게 = 가본 곳 — 개인 상태 배지 1개만 남긴다 */
    var visit = isVisitedId(p.id);
    pillsEl.innerHTML = visit ? '<span class="hpill visit">✓ 가본 곳</span>' : '';
    pillsEl.hidden = !visit;
    /* 영업시간 줄 — 영업시간이 보이는 유일한 곳(없으면 미등록) + 수정 버튼.
       v16.7: 표시는 평일 영업시간만(weekdayHoursText) — 주말 표기·주말 전용 조각은 뺌 */
    var displayHt = weekdayHoursText(hrs.text);
    hrsValEl.textContent = displayHt || (hrs.text ? '평일 영업 없음' : '미등록');
    hrsValEl.classList.toggle('none', !displayHt);
    /* v16.10: 모바일 라벨 '영업시간'은 미등록일 때만 보인다(CSS) — 시간이 있으면 시간만 */
    var hrsRowEl = $('#shHoursRow'); if (hrsRowEl) hrsRowEl.classList.toggle('is-none', !displayHt);
    hrsTagEl.hidden = !hrs.edited;
    hrsTagEl.title = hrs.edited ? ((p.hb ? p.hb + ' · ' : '') + (p.ha ? shortDateTime(p.ha) : '') + ' 수정').trim() : '';
    hrsFormEl.hidden = !S.hoursEditing;
    hrsEditEl.hidden = !!S.hoursEditing;
    if (!S.hoursEditing) hrsInputEl.value = '';
    var note = sheetNoteText(info, !!hrs.text);
    if (note) { noteEl.textContent = note; noteEl.hidden = false; }
    else { noteEl.hidden = true; noteEl.textContent = ''; }
  }
  /* ---------- 영업시간 수정 (POST /api/merchant/edit hours) — 비우면 기본 정보로 되돌림 ---------- */
  function openHoursEdit(){
    var p = S.sel != null ? BYID.get(S.sel) : null;
    if (!p) return;
    S.hoursEditing = true;
    var form = $('#shHoursForm'), input = $('#shHoursInput');
    input.value = effectiveHours(p).text;
    form.hidden = false;
    $('#shHoursEditBtn').hidden = true;
    try { input.focus(); } catch (e) {}
    if (input.scrollIntoView) { try { input.scrollIntoView({block: 'nearest'}); } catch (e) {} }
  }
  function closeHoursEdit(){
    S.hoursEditing = false;
    var p = S.sel != null ? BYID.get(S.sel) : null;
    if (p) renderRealInfo(p);
    else { $('#shHoursForm').hidden = true; $('#shHoursEditBtn').hidden = false; }
  }
  function saveHours(){
    var p = S.sel != null ? BYID.get(S.sel) : null;
    if (!p) return;
    var v = String($('#shHoursInput').value || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    S.hoursEditing = false;
    if (v === effectiveHours(p).text) { renderRealInfo(p); toast('바뀐 내용이 없어요'); return; }
    var mid = p.id;
    postJson('api/merchant/edit', {merchant_id: mid, nickname: guestNick(), hours: v}).then(function(j){
      if (j.load) applyLoad(j.load);
      var pp = BYID.get(mid);
      if (pp && S.sel === mid) renderSheet(pp);
      toast(v ? '영업시간을 저장했어요' : '영업시간을 기본 정보로 되돌렸어요');
    }).catch(function(e){
      var pp = BYID.get(mid);
      if (pp && S.sel === mid) renderSheet(pp);
      toast(e.message || '영업시간을 저장하지 못했어요');
    });
  }
  $('#shHoursEditBtn').addEventListener('click', openHoursEdit);
  $('#shHoursCancel').addEventListener('click', closeHoursEdit);
  $('#shHoursForm').addEventListener('submit', function(e){ e.preventDefault(); saveHours(); });

  /* ---------- v16.13: 대표 메뉴 수정 (POST /api/merchant/edit menu) — 작은 시트/모달에서 최대 6개 추가·수정·삭제 · 모두 비우면 기본 정보로 되돌림 ---------- */
  var menuSheetEl = $('#menuSheet'), menuScrimEl = $('#menuScrim'), menuRowsEl = $('#menuRows'), menuAddEl = $('#menuAdd');
  var MENU_MAX = 6;
  /* 모바일에선 시트·모달이 화면 밖에서 슬라이드돼 .app(overflow:hidden)이 자동 스크롤될 수 있다 — 포커스 시 스크롤을 막고 되돌린다 */
  function focusNoScroll(el){
    if (!el) return;
    try { el.focus({preventScroll: true}); } catch (e) { try { el.focus(); } catch (e2) {} }
    if (appEl) appEl.scrollTop = 0;
    try { if (document.scrollingElement) document.scrollingElement.scrollTop = 0; } catch (e) {}
  }
  function resetAppScroll(){
    if (appEl) appEl.scrollTop = 0;
    try { if (document.scrollingElement) document.scrollingElement.scrollTop = 0; } catch (e) {}
  }
  function menuDraftFrom(p){
    var items = effectiveMenus(p).items.map(function(m){ return [String(m[0] || ''), (m[1] != null && isFinite(Number(m[1])) && Number(m[1]) > 0) ? Number(m[1]) : null]; });
    if (!items.length) items.push(['', null]);
    return items;
  }
  function syncMenuAdd(){
    if (!menuAddEl || !menuRowsEl) return;
    var n = menuRowsEl.children.length;
    menuAddEl.disabled = n >= MENU_MAX;
    menuAddEl.textContent = n >= MENU_MAX ? '메뉴 최대 6개' : '+ 메뉴 추가';
  }
  function addMenuRow(name, price){
    if (!menuRowsEl || menuRowsEl.children.length >= MENU_MAX) return null;
    var row = document.createElement('div');
    row.className = 'menu-row';
    var ni = document.createElement('input');
    ni.className = 'sh-field menu-name'; ni.type = 'text'; ni.maxLength = 30; ni.placeholder = '메뉴명';
    ni.autocomplete = 'off'; ni.enterKeyHint = 'next'; ni.setAttribute('aria-label', '메뉴명');
    ni.value = name || '';
    var pi = document.createElement('input');
    pi.className = 'sh-field menu-price'; pi.type = 'text'; pi.inputMode = 'numeric'; pi.maxLength = 9; pi.placeholder = '가격(선택)';
    pi.autocomplete = 'off'; pi.enterKeyHint = 'done'; pi.setAttribute('aria-label', '가격(선택)');
    pi.value = (price != null && price !== '') ? String(price) : '';
    var del = document.createElement('button');
    del.className = 'menu-del'; del.type = 'button'; del.setAttribute('aria-label', '메뉴 삭제'); del.title = '메뉴 삭제'; del.textContent = '✕';
    del.addEventListener('click', function(){
      if (row.parentNode) row.parentNode.removeChild(row);
      syncMenuAdd();
      var first = menuRowsEl.querySelector('.menu-name');
      if (first) focusNoScroll(first);
    });
    row.appendChild(ni); row.appendChild(pi); row.appendChild(del);
    menuRowsEl.appendChild(row);
    syncMenuAdd();
    return ni;
  }
  function renderMenuEditor(p){
    if (!menuRowsEl) return;
    menuRowsEl.innerHTML = '';
    menuDraftFrom(p).forEach(function(it){ addMenuRow(it[0], it[1]); });
    syncMenuAdd();
  }
  function openMenuEdit(){
    var p = S.sel != null ? BYID.get(S.sel) : null;
    if (!p || !menuSheetEl) return;
    if (S.hoursEditing) { S.hoursEditing = false; renderRealInfo(p); }
    renderMenuEditor(p);
    S.menuSheetOpen = true;
    menuSheetEl.classList.add('open');
    menuSheetEl.setAttribute('aria-hidden', 'false');
    if (menuScrimEl) menuScrimEl.classList.add('open');
    resetAppScroll();
    var first = menuRowsEl.querySelector('.menu-name');
    if (first) focusNoScroll(first);
  }
  function closeMenuEdit(){
    if (!menuSheetEl) return;
    S.menuSheetOpen = false;
    menuSheetEl.classList.remove('open');
    menuSheetEl.setAttribute('aria-hidden', 'true');
    if (menuScrimEl) menuScrimEl.classList.remove('open');
    var ae = document.activeElement;
    if (ae && ae.closest && ae.closest('#menuSheet')) { try { ae.blur(); } catch (e) {} }
    resetAppScroll();
  }
  function readMenuRows(){
    var rows = menuRowsEl ? Array.prototype.slice.call(menuRowsEl.children) : [];
    var list = [];
    for (var i = 0; i < rows.length; i++) {
      var ni = rows[i].querySelector('.menu-name'), pi = rows[i].querySelector('.menu-price');
      var name = String((ni && ni.value) || '').replace(/\s+/g, ' ').trim();
      var pRaw = String((pi && pi.value) || '').replace(/\s+/g, '');
      if (!name) {
        if (pRaw) return { error: '메뉴 이름을 입력해 주세요.', focus: ni };
        continue;
      }
      var price = null;
      if (pRaw) {
        var digits = pRaw.replace(/[,\uC6D0]/g, '');
        if (!/^[0-9]{1,8}$/.test(digits)) return { error: '가격은 숫자로 입력해 주세요.', focus: pi };
        price = Number(digits);
        if (price > 1000000) return { error: '가격은 1,000,000원 이하로 입력해 주세요.', focus: pi };
        if (price === 0) price = null;
      }
      list.push([name.slice(0, 30), price]);
    }
    if (list.length > MENU_MAX) return { error: '대표 메뉴는 최대 6개까지 저장할 수 있어요.' };
    return { list: list };
  }
  function menusEqual(a, b){
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (String(a[i][0]) !== String(b[i][0])) return false;
      var pa = (a[i][1] != null && Number(a[i][1]) > 0) ? Number(a[i][1]) : null;
      var pb = (b[i][1] != null && Number(b[i][1]) > 0) ? Number(b[i][1]) : null;
      if (pa !== pb) return false;
    }
    return true;
  }
  function saveMenu(){
    var p = S.sel != null ? BYID.get(S.sel) : null;
    if (!p || S.menuBusy) return;
    var rd = readMenuRows();
    if (rd.error) { toast(rd.error); if (rd.focus) focusNoScroll(rd.focus); return; }
    var cur = effectiveMenus(p);
    var curItems = cur.items.map(function(m){ return [String(m[0]), (m[1] != null && Number(m[1]) > 0) ? Number(m[1]) : null]; });
    if (menusEqual(curItems, rd.list)) { closeMenuEdit(); toast('바뀐 내용이 없어요'); return; }
    var mid = p.id, list = rd.list;
    S.menuBusy = true;
    if ($('#menuSave')) $('#menuSave').disabled = true;
    postJson('api/merchant/edit', {merchant_id: mid, nickname: guestNick(), menu: list}).then(function(j){
      S.menuBusy = false;
      if ($('#menuSave')) $('#menuSave').disabled = false;
      if (j.load) applyLoad(j.load);
      var pp = BYID.get(mid);
      if (pp && S.sel === mid) renderSheet(pp);
      closeMenuEdit();
      var info = realInfoOf(pp || p);
      var staticHas = !!(info && info.menuVerified && info.menu && info.menu.length);
      toast(list.length ? '대표 메뉴를 저장했어요' : (staticHas ? '대표 메뉴를 기본 정보로 되돌렸어요' : '대표 메뉴를 비웠어요'));
    }).catch(function(e){
      S.menuBusy = false;
      if ($('#menuSave')) $('#menuSave').disabled = false;
      toast(e.message || '대표 메뉴를 저장하지 못했어요');
    });
  }
  if ($('#shMenuEditBtn')) $('#shMenuEditBtn').addEventListener('click', openMenuEdit);
  if (menuScrimEl) menuScrimEl.addEventListener('click', closeMenuEdit);
  if ($('#menuClose')) $('#menuClose').addEventListener('click', closeMenuEdit);
  if ($('#menuCancel')) $('#menuCancel').addEventListener('click', closeMenuEdit);
  if ($('#menuSave')) $('#menuSave').addEventListener('click', saveMenu);
  if (menuAddEl) menuAddEl.addEventListener('click', function(){
    if (!menuRowsEl || menuRowsEl.children.length >= MENU_MAX) return;
    var ni = addMenuRow('', null);
    if (ni) focusNoScroll(ni);
  });
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && S.menuSheetOpen) closeMenuEdit(); });
  function bannerKey(p,meal){
    var name=meal ? meal.name : '';
    var rules=[
      [/짜장|자장/,'sample'],[/버거/,5],[/짬뽕/,6],[/냉면/,7],[/만두(?!설농탕|국|칼국수)/,22],[/국수|칼제비|소면|수제비|우동|라면|라멘/,2],
      [/국밥|순대국|순댓국|해장국|내장탕|추어탕/,0],[/삼계탕|백숙/,17],[/설[농렁]탕|곰탕|도가니탕|갈비탕/,10],
      [/찌개|순두부|전골|동태탕|매운탕|감자탕|알탕|대구탕|짜글이/,1],[/떡볶이/,8],[/김밥/,9],
      [/비빔밥|덮밥|솥밥|알밥/,3],[/돈[가까]스|카츠/,4],[/고등어|삼치|가자미|생선구이/,11],
      [/피자/,18],[/치킨|파닭|후라이드/,13],[/초밥|참치회|모듬회/,14],[/낙지|쭈꾸미|낙곱새/,20],
      [/제육|두루치기|불고기|닭갈비|주물럭/,15],[/삼겹|갈비|곱창|모듬구이|한마리|목살|우삼겹|차돌박이|족발/,12],
      [/백반|정식|뷔페|부페/,16],[/커피|라떼|아메리카노/,19],[/파스타/,21],[/만두/,22]
    ];
    var hit=rules.find(function(r){return r[0].test(name)});
    if(hit)return hit[1];
    if(/피자/.test(p.name))return 18;
    if(/치킨|BHC|푸라닭|비비큐/.test(p.name))return 13;
    if(/버거|맘스터치/.test(p.name))return 5;
    if(p.cat==='카페·제과')return 19;
    return 23;
  }

  // Row edges measured on a 600-unit square. Show a single illustration at a time.
  var artEdges=[[0,101,208,307,408,500,600],[0,108,204,312,410,507,600]];
  function renderSheet(p){
    var st=ST[p.status], img=$('#shImg'), hero=$('#shHero');
    var selected=isDesktop() && dishes && dishes.find(function(d){return d.p.id===p.id});
    var meal=isDesktop() && (selected || displayMenu(p,matchedMenu(p)));
    if(img){
      hero.classList.remove('fallback');
      img.removeAttribute('style');
      img.classList.remove('atlas');
      if(isDesktop()){
        var key=bannerKey(p,meal),src='meal-sample.png';
        if(key!=='sample'){
          var sheet=Math.floor(key/12), row=Math.floor(key%12/2), edges=artEdges[sheet];
          var cy=(edges[row]+edges[row+1])/2;
          var width=Math.max(202,20000/(edges[row+1]-edges[row]-6));
          img.classList.add('atlas');
          img.style.width=width+'%';
          img.style.transform='translate('+(key%2?-75:-25)+'%,'+(-cy/6)+'%)';
          src='images/menu-'+sheet+'.jpg';
        }
        if(img.getAttribute('src')!==src)img.src=src;
        img.alt=key===23?'식탁 일러스트':'메뉴 일러스트';
        hero.querySelector('.sh-thumbtag').textContent=key===23?'식탁 일러스트':'메뉴 일러스트';
      }else{
        img.removeAttribute('src');
        img.alt='';
      }
    }
    var heroCat = $('#shHeroCat');
    if (heroCat) heroCat.textContent = p.cat;
    var emEl = $('#shEmoji');
    if (emEl) emEl.textContent = meal ? displayEmoji(meal) : pinEmoji(p);
    var catEl = $('#shCatTxt');
    if (catEl) catEl.textContent = p.cat;
    var rcN = ratingCount(p);
    var avgEl = $('#shAvgTxt');
    if (avgEl) {
      if (rcN > 0) { avgEl.textContent = '★ ' + fmtAvg(ratingAvg(p)) + ' (' + rcN + ')'; avgEl.hidden = false; }
      else { avgEl.textContent = ''; avgEl.hidden = true; }
    }
    /* v16.7: 데스크톱 평균 별점은 히어로 별점 한 곳에만(rate 구역의 .sh-avg 는 CSS로 숨김) */
    var heroStar = $('#shHeroStar');
    if (heroStar) {
      if (rcN > 0) { heroStar.textContent = '★ ' + fmtAvg(ratingAvg(p)) + ' (' + rcN + ')'; heroStar.hidden = false; }
      else { heroStar.textContent = ''; heroStar.hidden = true; }
    }
    $('#shName').textContent = p.name;
    /* v15: 찜 버튼 상태 (이름을 고른 사람의 찜 목록) */
    renderFavBtn(p);
    var stEl = $('#shStTxt');
    stEl.className = 'mstat ' + st.cls;
    stEl.textContent = st.label;
    /* v16.7: 상세에서 '약 XXm(도보 N분)' 거리 표시 삭제(지도 말풍선·목록 행에만 유지) */
    /* v16.10~16.11: 길찾기는 2행 오른쪽 끝(#shNaverM) — 모바일·데스크톱 공통(같은 URL·제목을 #shNaver에도 같이 채운다) */
    $$('.sh-walk-link').forEach(function(a){ a.href = naverUrl(p); a.title = originText(); });
    renderRealInfo(p);
    renderRating(p);
    renderReviews(p);
    $$('.vb').forEach(function(b){ b.classList.toggle('on', b.dataset.v === p.status); });
  }
  $('#shImg').addEventListener('error',function(){
    if(this.naturalWidth)return;
    this.removeAttribute('src');
    $('#shHero').classList.add('fallback');
  });

  /* ---------- v15.1: 상태 되돌리기 (g·r·c 어느 것이든 1탭으로 직전 유효 상태로) ---------- */
  function baseStatusOf(p){
    var b = (p && p.base) ? String(p.base) : '';
    return ST[b] ? b : 'b';
  }
  function prevStatusOf(p){
    var cur = p ? p.status : '';
    var lg = (p && Array.isArray(p.logs)) ? p.logs : [];
    for (var i = 0; i < lg.length; i++) {
      var st = lg[i] && lg[i][0];
      if (st && ST[st] && st !== cur) return st;
    }
    return baseStatusOf(p);
  }
  /* v16.4: 상시 되돌리기 바 제거 — 되돌리기 동작(doRevert)은 활성 상태 버튼 재탭 토스트와 변경 완료 토스트에서만 호출 */
  function doRevert(mid){
    var p = BYID.get(mid);
    if (!p || S.writing) return;
    S.writing = true;
    renderSheet(p);
    postJson('api/verify', {merchant_id: mid, nickname: guestNick(), action: 'revert'}).then(function(j){
      S.writing = false;
      if (j.load) applyLoad(j.load);
      var pp = BYID.get(mid);
      if (pp && S.sel === mid) renderSheet(pp);
      var ns = j.status || (pp && pp.status) || '';
      var lbl = ns === 'c' ? '문 닫음' : (ST[ns] ? ST[ns].label : '');
      var shown = ns && !S.show[ns] ? ' · 칩을 켜야 보여요' : '';
      toast('되돌렸어요' + (lbl ? ' · ' + lbl + ' 상태로' : '') + shown);
    }).catch(function(e){
      S.writing = false;
      var pp = BYID.get(mid);
      if (pp && S.sel === mid) renderSheet(pp);
      toast(e.message || '되돌리지 못했어요');
    });
  }

  /* ---------- 내 별점 · 한 줄 후기 (v8) — 닉네임 입력 없이 바로 저장 ---------- */
  function timeAgo(iso){
    var t = Date.parse(iso);
    if (!t) return '';
    var diff = (Date.now() - t) / 1000;
    if (diff < 0) diff = 0;
    if (diff < 60) return '방금 전';
    if (diff < 3600) return Math.floor(diff / 60) + '분 전';
    if (diff < 86400) return Math.floor(diff / 3600) + '시간 전';
    if (diff < 86400 * 7) return Math.floor(diff / 86400) + '일 전';
    var dt = new Date(t);
    return (dt.getMonth() + 1) + '/' + dt.getDate();
  }
  function shortDate(iso){
    var t = Date.parse(iso);
    if (!t) return '';
    var dt = new Date(t);
    return ('0' + (dt.getMonth() + 1)).slice(-2) + '.' + ('0' + dt.getDate()).slice(-2);
  }
  function isAnonName(n){ var s = String(n == null ? '' : n).trim(); return !s || s === '익명'; }
  function renderFavBtn(p){
    var fb = $('#shFavBtn');
    if (!fb) return;
    var on = !!(S.me && S.nameFavs.has(p.id));
    fb.classList.toggle('on', on);
    fb.setAttribute('aria-pressed', on ? 'true' : 'false');
    fb.setAttribute('aria-label', on ? '찜 해제' : '찜하기');
    $('#shFavTxt').textContent = on ? '찜함' : '찜';
  }
  function renderRating(p){
    var mine = myRatingOf(p);
    $$('#shStars .star').forEach(function(b){
      var sc = Number(b.dataset.score);
      b.classList.toggle('on', sc <= mine);
      b.setAttribute('aria-pressed', sc === mine ? 'true' : 'false');
      b.title = sc === mine ? (sc + '점 · 다시 누르면 취소') : (sc + '점 주기');
      b.setAttribute('aria-label', sc === mine ? ('별점 ' + sc + '점 · 다시 누르면 취소') : ('별점 ' + sc + '점'));
      b.disabled = !!S.writingRating;
    });
    $('#shStars').classList.toggle('busy', !!S.writingRating);
  }
  function reviewRowHtml(r){
    var nick = String(r[0] == null ? '' : r[0]);
    var localMine = !!(r[3] != null && S.myReviewIds[String(r[3])]);
    var nameMine = !!(S.me && r[3] != null && S.nameReviewIds[String(r[3])]);
    var mine = localMine || nameMine;
    var mark = mine ? '<span class="mymark">내 후기</span>' : '';
    /* 삭제는 이 기기에서 남긴 후기만(서버도 user_key 일치만 허용) */
    var del = localMine ? '<span class="revsep">·</span><button class="revdel" type="button" data-rid="' + esc(r[3]) + '" aria-label="내 후기 삭제">삭제</button>' : '';
    var head = isAnonName(nick)
      ? '<b class="anon">익명</b>' + mark + '<span class="revsep">·</span><span>' + esc(shortDate(r[2])) + '</span>' + del
      : '<b>' + esc(nick) + '</b>' + mark + '<span class="revsep">·</span><span>' + esc(timeAgo(r[2])) + '</span>' + del;
    return '<div class="revrow"><div class="revhead">' + head + '</div><p class="revtext">' + esc(r[1]) + '</p></div>';
  }
  function renderReviews(p){
    var list = reviewsOf(p);
    var total = reviewCount(p) || list.length;
    var wrap = $('#shRevBox'), countEl = $('#shRevCount'), box = $('#shRevList');
    if (!list.length) {
      /* 후기가 없으면 아래에는 아무것도 그리지 않는다(빈 안내 문구 없음) */
      box.innerHTML = '';
      countEl.textContent = ''; countEl.hidden = true;
      if (wrap) wrap.classList.remove('has');
      return;
    }
    countEl.textContent = '후기 ' + (total || list.length);
    countEl.hidden = false;
    if (wrap) wrap.classList.add('has');
    box.innerHTML = list.map(reviewRowHtml).join('');
  }
  function resetCompose(){
    var ri = $('#shRevInput'); if (ri) ri.value = '';
    var btn = $('#shRevSubmit'); if (btn) btn.disabled = false;
    S.hoursEditing = false;
    if (S.menuSheetOpen) closeMenuEdit();
  }
  function submitRating(mid, score){
    if (S.writingRating) return;
    var p = BYID.get(mid);
    if (!p) return;
    /* v16.7: 같은 별점을 한 번 더 누르면 내 별점을 취소(삭제)한다 */
    if (myRatingOf(p) === score) { cancelRating(mid); return; }
    var name = S.me || '';
    S.writingRating = true;
    renderRating(p);
    postJson('api/rating', {merchant_id: mid, score: score, nickname: name || '익명', name: name}).then(function(j){
      S.writingRating = false;
      var sc = j.score || score;
      saveMyRating(mid, sc);
      if (name) {
        if (S.me === name) { S.nameRatings[String(mid)] = sc; S.nameVisited.add(mid); }
        dropUnlinkedScore(mid);
      } else {
        markUnlinked(mid, {score: sc});
      }
      if (j.load) applyLoad(j.load);
      afterMeChange();
      toast('★ ' + sc + '점을 남겼어요' + (S.me ? ' · 가본 곳에 담겼어요' : ''));
    }).catch(function(e){
      S.writingRating = false;
      var pp = BYID.get(mid);
      if (pp && S.sel === mid) renderRating(pp);
      toast(e.message || '별점을 저장하지 못했어요');
    });
  }
  /* v16.7: 내 별점 취소 — POST /api/rating {score:null} → 이 기기(user_key)가 남긴 별점 행 삭제 */
  function cancelRating(mid){
    if (S.writingRating) return;
    var p = BYID.get(mid);
    if (!p) return;
    var name = S.me || '';
    S.writingRating = true;
    renderRating(p);
    postJson('api/rating', {merchant_id: mid, score: null, nickname: name || '익명', name: name}).then(function(j){
      S.writingRating = false;
      clearMyRating(mid);
      if (name && S.me === name) delete S.nameRatings[String(mid)];
      dropUnlinkedScore(mid);
      if (j.load) applyLoad(j.load);
      if (name) {
        var wanted = name;
        loadProfile(wanted).then(function(){ if (S.me === wanted) afterMeChange(); }, function(){ if (S.me === wanted) afterMeChange(); });
      } else {
        afterMeChange();
      }
      toast('내 별점을 취소했어요');
    }).catch(function(e){
      S.writingRating = false;
      var pp = BYID.get(mid);
      if (pp && S.sel === mid) renderRating(pp);
      toast(e.message || '별점을 취소하지 못했어요');
    });
  }
  function submitReview(){
    var p = S.sel != null ? BYID.get(S.sel) : null;
    if (!p) return;
    var inp = $('#shRevInput');
    var text = String(inp.value || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!text) { toast('후기 내용을 입력해 주세요'); try { inp.focus(); } catch (e) {} return; }
    if (S.writingReview) return;
    S.writingReview = true;
    var btn = $('#shRevSubmit'); btn.disabled = true;
    var mid = p.id;
    var name = S.me || '';
    postJson('api/review', {merchant_id: mid, text: text, nickname: name || '익명', name: name}).then(function(j){
      S.writingReview = false; btn.disabled = false;
      saveMyReviewId(j.review_id, mid);
      if (name) {
        if (S.me === name) { S.nameReviewIds[String(j.review_id)] = 1; S.nameVisited.add(mid); }
      } else {
        markUnlinked(mid, {reviewId: j.review_id});
      }
      if (j.load) applyLoad(j.load);
      var pp = BYID.get(mid);
      if (pp && S.sel === mid) {
        $('#shRevInput').value = '';
        var box = $('#shRevList'); if (box) box.scrollTop = 0;
      }
      afterMeChange();
      toast(name ? '한 줄 후기를 남겼어요 · 가본 곳에 담겼어요' : '한 줄 후기를 남겼어요');
    }).catch(function(e){
      S.writingReview = false; btn.disabled = false;
      toast(e.message || '후기를 저장하지 못했어요');
    });
  }
  $('#shStars').addEventListener('click', function(e){
    var b = e.target.closest('.star');
    if (!b || b.disabled) return;
    var p = S.sel != null ? BYID.get(S.sel) : null;
    if (!p) return;
    submitRating(p.id, Number(b.dataset.score));
  });
  $('#shRevSubmit').addEventListener('click', submitReview);
  $('#shRevInput').addEventListener('keydown', function(e){ if (e.key === 'Enter') { e.preventDefault(); submitReview(); } });
  /* 내 후기 삭제 — 수정 UI 없이 지우고 다시 쓰는 방식 (DELETE api/review, 본인 글만) */
  function deleteReview(rid){
    var p = S.sel != null ? BYID.get(S.sel) : null;
    if (!p || S.deletingReview) return;
    S.deletingReview = true;
    postJson('api/review', {review_id: rid}, 'DELETE').then(function(j){
      S.deletingReview = false;
      removeMyReviewId(rid);
      unmarkUnlinkedReview(p.id, rid);
      if (S.me && S.nameReviewIds[String(rid)]) delete S.nameReviewIds[String(rid)];
      if (j.load) applyLoad(j.load);
      if (S.me) {
        /* 이름으로 남긴 후기 삭제 → 가본 곳 다시 계산(남은 별점·후기 기준) */
        var wanted = S.me;
        loadProfile(wanted).then(function(){ if (S.me === wanted) afterMeChange(); }, function(){ if (S.me === wanted) afterMeChange(); });
      } else {
        afterMeChange();
      }
      toast('후기를 삭제했어요');
    }).catch(function(e){
      S.deletingReview = false;
      toast(e.message || '후기를 삭제하지 못했어요');
    });
  }
  $('#shRevList').addEventListener('click', function(e){
    var b = e.target.closest('.revdel');
    if (!b) return;
    var rid = Number(b.dataset.rid);
    if (rid) deleteReview(rid);
  });

  function resetMobileSheetState(){
    var se = $('#sheet');
    if (!se) return;
    se.classList.remove('expanded', 'dragging');
    se.style.height = '';
  }
  function openSheet(id, src){
    if(dishes.length && !dishes.some(function(d){return d.p.id===id;}))clearMeals();
    cancelRoulette();
    var p = BYID.get(id);
    if (!p) return;
    var fromRandom = src === 'random' || (src !== 'list') && (RAND.winnerId != null && RAND.winnerId === id);
    DETAIL_SRC = fromRandom ? 'random' : 'detail';
    var chosen = fromRandom && dishes.find(function(d){return d.p.id === id;});
    detailDraw = chosen ? {draw_id:RAND.drawId, menu:chosen.name, position:dishes.indexOf(chosen)+1} : null;
    trackEvent('merchant_open', id, Object.assign({source: fromRandom ? 'random' : (src || 'pin')}, detailDraw));
    if (S.hot !== id) { S.hot = null; hideHotRing(); }      // 다른 핀을 직접 열면 랜덤 강조는 해제
    S.sel = id;
    hideToast();
    resetCompose();
    renderSheet(p);
    drawRoute(p);
    refreshPins();
    if (isDesktop()) {
      /* v16.7: 상세를 열어도 지도 카메라(center/zoom)는 절대 움직이지 않는다. 같은 오른쪽 패널이 목록 ↔ 상세로 전환만 한다 */
      setSide('detail');
      schedulePinLayout();
      return;
    }
    /* v16.7: 모바일도 핀 탭·검색 결과 탭에서 지도 확대·fitBounds 이동 없음 — 현재 화면 그대로 위에 시트만 올라온다 */
    resetMobileSheetState();
    $('#sheet').classList.add('open');
    $('#scrim').classList.add('open');
    appEl.classList.add('sheet-open');
    syncSearchPanel();
    schedulePinLayout();
  }

  function closeSheet(){
    $('#sheet').classList.remove('open');
    $('#scrim').classList.remove('open');
    appEl.classList.remove('sheet-open');
    resetMobileSheetState();
    schedulePinLayout();
    S.sel = null; S.hot = null;
    hideHotRing();
    hideToast();
    clearRoute();
    resetCompose();
    refreshPins();
    renderPeek();
    /* v16.7: 닫을 때도 지도 카메라를 건드리지 않는다 — 보던 화면 그대로 */
    syncSearchPanel();
  }
  $('#shClose').addEventListener('click', function(){
    if (isDesktop()) { closeDetailDesktop(); return; }
    closeSheet();
  });
  $('#scrim').addEventListener('click', closeSheet);
  /* 상세 시트의 '길찾기 ↗' 네이버 지도 링크(모바일 #shNaverM · 데스크톱 #shNaver) — 새 탭으로 열리며 map_click 기록 */
  $$('.sh-walk-link').forEach(function(a){
    a.addEventListener('click', function(){
      if (S.sel == null) return;
      trackEvent('map_click', S.sel, Object.assign({source: DETAIL_SRC}, detailDraw));
    });
  });

  /* ---------- v16.7: 모바일 상세 시트 1/3 수준(37dvh) 초압축 · 핸들 드래그로 위로 확장 · 입력 포커스 시 확장 ---------- */
  function sheetPeekH(){ return Math.max(296, Math.min(344, Math.round(window.innerHeight * 0.37))); }
  function sheetMaxH(){ return Math.min(Math.round(window.innerHeight * 0.88), window.innerHeight - 24); }
  var shDrag = {active: false, id: null, startY: 0, startH: 0, moved: false};
  (function wireSheetDrag(){
    var se = $('#sheet'), ge = $('#shGrab');
    if (!se || !ge) return;
    ge.addEventListener('pointerdown', function(e){
      if (isDesktop() || !se.classList.contains('open')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      shDrag.active = true; shDrag.id = e.pointerId; shDrag.startY = e.clientY; shDrag.startH = se.getBoundingClientRect().height; shDrag.moved = false;
      se.classList.add('dragging');
      try { ge.setPointerCapture(e.pointerId); } catch (err) {}
      if (e.cancelable) e.preventDefault();
    });
    ge.addEventListener('pointermove', function(e){
      if (!shDrag.active || e.pointerId !== shDrag.id) return;
      var dy = shDrag.startY - e.clientY;
      if (Math.abs(dy) > 4) shDrag.moved = true;
      if (!shDrag.moved) return;
      var h = Math.max(220, Math.min(sheetMaxH(), shDrag.startH + dy));
      se.style.height = h + 'px';
      if (e.cancelable) e.preventDefault();
    });
    function endDrag(e){
      if (!shDrag.active || (e && e.pointerId != null && e.pointerId !== shDrag.id)) return;
      var pid = shDrag.id;
      shDrag.active = false;
      var curH = se.getBoundingClientRect().height;
      var wasExpanded = se.classList.contains('expanded');
      se.classList.remove('dragging');
      var expand;
      if (!shDrag.moved) expand = !wasExpanded;                         /* 핸들 탭 = 펼치기/접기 */
      else expand = curH > (sheetPeekH() + sheetMaxH()) / 2;
      se.style.height = '';
      se.classList.toggle('expanded', expand);
      try { ge.releasePointerCapture(pid); } catch (err) {}
      if (e && e.cancelable) e.preventDefault();
    }
    ge.addEventListener('pointerup', endDrag);
    ge.addEventListener('pointercancel', endDrag);
    /* 한 줄 후기·영업시간 입력 포커스 → 시트를 위로 확장해 키보드에 가리지 않게 */
    se.addEventListener('focusin', function(e){
      if (isDesktop()) return;
      var t = e.target;
      if (t && t.matches && t.matches('input, textarea')) {
        se.classList.add('expanded');
        se.style.height = '';
        setTimeout(function(){ try { t.scrollIntoView({block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth'}); } catch (err) {} }, 280);
      }
    });
  })();

  /* ---------- 익명 기기 키 · 내 별점 저장 (닉네임 입력 없음) ---------- */
  var guestNickCache = '';
  function guestNick(){
    if (guestNickCache) return guestNickCache;
    var n = '';
    try { n = localStorage.getItem(NICK_KEY) || ''; } catch (e) { n = ''; }
    n = n.replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!n) n = '게스트-' + Math.random().toString(36).slice(2, 6);
    guestNickCache = n;
    return n;
  }
  /* 기기 고유키 — smm_anon_id 를 한 번만 만들고 X-User 로 보낸다.
     본인 별점 수정(upsert)이 닉네임 없이도 기기 단위로 이어진다. */
  function deviceUid(){
    var u = '';
    try { u = localStorage.getItem(UID_KEY) || ''; } catch (e) { u = ''; }
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(u)) {
      try {
        u = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : ('u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
      } catch (e) { u = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12); }
      try { localStorage.setItem(UID_KEY, u); } catch (e) {}
    }
    return u;
  }
  function loadMyRating(){
    try {
      var o = JSON.parse(localStorage.getItem(MYRATE_KEY) || '{}');
      if (o && typeof o === 'object') {
        Object.keys(o).forEach(function(k){
          var n = Number(o[k]);
          if (Number.isInteger(n) && n >= 1 && n <= 5) S.myRating[String(k)] = n;
        });
      }
    } catch (e) {}
  }
  function saveMyRating(mid, score){
    var n = Number(score);
    if (!(Number.isInteger(n) && n >= 1 && n <= 5)) return;
    S.myRating[String(mid)] = n;
    try { localStorage.setItem(MYRATE_KEY, JSON.stringify(S.myRating)); } catch (e) {}
  }
  /* v16.7: 별점 취소 시 이 기기 저장값 제거 */
  function clearMyRating(mid){
    var k = String(mid);
    if (S.myRating[k] != null) delete S.myRating[k];
    try { localStorage.setItem(MYRATE_KEY, JSON.stringify(S.myRating)); } catch (e) {}
    rebuildDeviceVisited();
  }
  function loadMyReviewIds(){
    try {
      var a = JSON.parse(localStorage.getItem(MYREV_KEY) || '[]');
      if (Array.isArray(a)) a.forEach(function(x){ var n = Number(x); if (Number.isInteger(n) && n > 0) S.myReviewIds[String(n)] = 1; });
    } catch (e) {}
  }
  function saveMyReviewId(id, mid){
    var n = Number(id);
    if (!(Number.isInteger(n) && n > 0)) return;
    S.myReviewIds[String(n)] = 1;
    if (mid != null) saveReviewMid(n, mid);
    try {
      var a = JSON.parse(localStorage.getItem(MYREV_KEY) || '[]');
      if (!Array.isArray(a)) a = [];
      if (a.indexOf(n) < 0) a.push(n);
      localStorage.setItem(MYREV_KEY, JSON.stringify(a.slice(-200)));
    } catch (e) {}
    rebuildDeviceVisited();
  }
  function removeMyReviewId(id){
    var n = Number(id);
    delete S.myReviewIds[String(n)];
    removeReviewMid(n);
    try {
      var a = JSON.parse(localStorage.getItem(MYREV_KEY) || '[]');
      if (!Array.isArray(a)) a = [];
      a = a.filter(function(x){ return Number(x) !== n; });
      localStorage.setItem(MYREV_KEY, JSON.stringify(a));
    } catch (e) {}
    rebuildDeviceVisited();
  }

  /* =====================================================================
     v15: 내 이름 선택 · 찜 · 가본 곳(별점/후기 남긴 가게) 이어보기
     · 이름 미선택: 별점·후기는 예전처럼 '익명'으로 바로 저장되고,
       가본 곳은 이 기기(localStorage)에만 쌓인다.
     · 이름 선택: 서버(/api/me?name=)에서 그 이름의 찜·별점·후기·가본 곳을 불러와
       다른 기기에서도 같은 이름을 고르면 이어진다.
     ===================================================================== */
  function loadMe(){
    try { var n = localStorage.getItem(ME_KEY) || ''; S.me = n || null; } catch (e) { S.me = null; }
  }
  function saveMe(){
    try { if (S.me) localStorage.setItem(ME_KEY, S.me); else localStorage.removeItem(ME_KEY); } catch (e) {}
  }
  function isMeName(n){ return !!n && ROSTER.indexOf(n) >= 0; }
  function loadReviewMids(){
    try {
      var o = JSON.parse(localStorage.getItem(REVIEW_MIDS_KEY) || '{}');
      if (o && typeof o === 'object') Object.keys(o).forEach(function(k){
        var m = Number(o[k]); if (Number.isInteger(m) && m > 0) S.myReviewMids[String(k)] = m;
      });
    } catch (e) {}
  }
  function saveReviewMid(id, mid){
    var n = Number(id), m = Number(mid);
    if (!(Number.isInteger(n) && n > 0) || !(Number.isInteger(m) && m > 0)) return;
    S.myReviewMids[String(n)] = m;
    try { localStorage.setItem(REVIEW_MIDS_KEY, JSON.stringify(S.myReviewMids)); } catch (e) {}
  }
  function removeReviewMid(id){
    delete S.myReviewMids[String(Number(id))];
    try { localStorage.setItem(REVIEW_MIDS_KEY, JSON.stringify(S.myReviewMids)); } catch (e) {}
  }
  function loadUnlinked(){
    try {
      var o = JSON.parse(localStorage.getItem(UNLINKED_KEY) || '{}');
      if (o && typeof o === 'object') Object.keys(o).forEach(function(k){ if (o[k] && typeof o[k] === 'object') S.unlinked[String(k)] = o[k]; });
    } catch (e) {}
  }
  function saveUnlinked(){
    try { localStorage.setItem(UNLINKED_KEY, JSON.stringify(S.unlinked)); } catch (e) {}
  }
  function rebuildDeviceVisited(){
    var s = new Set();
    Object.keys(S.myRating).forEach(function(k){ s.add(Number(k)); });
    Object.keys(S.myReviewIds).forEach(function(id){ var m = S.myReviewMids[String(id)]; if (m) s.add(Number(m)); });
    S.deviceVisited = s;
  }
  /* 이 기기에서 예전(v14)에 남긴 후기도 load 의 rv(id)로 이어 매장을 찾는다 */
  function syncMyReviewMids(){
    var changed = false;
    for (var i = 0; i < PLACES.length; i++) {
      var p = PLACES[i];
      for (var j = 0; j < p.rv.length; j++) {
        var rid = p.rv[j][3];
        if (rid != null && S.myReviewIds[String(rid)] && !S.myReviewMids[String(rid)]) {
          S.myReviewMids[String(rid)] = p.id; changed = true;
        }
      }
    }
    if (changed) { try { localStorage.setItem(REVIEW_MIDS_KEY, JSON.stringify(S.myReviewMids)); } catch (e) {} }
    rebuildDeviceVisited();
  }
  function unlinkedCount(){ return Object.keys(S.unlinked).length; }
  function markUnlinked(mid, part){
    var k = String(mid), u = S.unlinked[k] || {};
    if (part.score) u.score = part.score;
    if (part.reviewId) {
      u.reviewIds = (u.reviewIds || []);
      if (u.reviewIds.indexOf(Number(part.reviewId)) < 0) u.reviewIds.push(Number(part.reviewId));
      u.review = u.reviewIds.length;
    }
    u.at = Date.now();
    S.unlinked[k] = u;
    saveUnlinked();
  }
  function dropUnlinkedScore(mid){
    var k = String(mid), u = S.unlinked[k];
    if (!u || !u.score) return;
    delete u.score;
    if (!u.review) delete S.unlinked[k];
    saveUnlinked();
  }
  function unmarkUnlinkedReview(mid, rid){
    var k = String(mid), u = S.unlinked[k];
    if (!u) return;
    if (u.reviewIds) u.reviewIds = u.reviewIds.filter(function(x){ return Number(x) !== Number(rid); });
    u.review = u.reviewIds ? u.reviewIds.length : Math.max(0, (u.review || 0) - 1);
    if (!u.score && !u.review) delete S.unlinked[k];
    saveUnlinked();
  }
  function favSet(){ return S.me ? S.nameFavs : EMPTY_SET; }
  function visitedSet(){ return S.me ? S.nameVisited : S.deviceVisited; }
  function isFavId(id){ return !!(S.me && S.nameFavs.has(id)); }
  function isVisitedId(id){ return visitedSet().has(id); }
  function myRatingOf(p){
    var k = String(p.id);
    return S.me ? Number(S.nameRatings[k] || 0) : Number(S.myRating[k] || 0);
  }
  function applyProfile(name, j){
    if (S.me !== name) return;
    S.nameFavs = new Set((j.favorites || []).map(Number));
    S.nameVisited = new Set((j.visited || []).map(Number));
    S.nameRatings = {};
    Object.keys(j.ratings || {}).forEach(function(k){ var v = Number(j.ratings[k]); if (v >= 1 && v <= 5) S.nameRatings[String(k)] = v; });
    S.nameReviewIds = {};
    (j.review_ids || []).forEach(function(id){ S.nameReviewIds[String(id)] = 1; });
    S.profileFor = name;
  }
  function clearNameData(){
    S.nameFavs = new Set(); S.nameVisited = new Set(); S.nameRatings = {}; S.nameReviewIds = {}; S.profileFor = null;
  }
  function loadProfile(name){
    if (!name) return Promise.resolve(null);
    return fetch('api/me?name=' + encodeURIComponent(name), {cache: 'no-store'}).then(function(r){
      return r.json().catch(function(){ return null; }).then(function(j){
        if (!r.ok || !j || !j.ok) throw new Error((j && j.error) || '이름 정보를 불러오지 못했어요');
        return j;
      });
    }).then(function(j){ applyProfile(name, j); return j; });
  }
  function updateMeBtn(){
    var b = $('#meBtn');
    if (!b) return;
    var on = !!S.me;
    b.classList.toggle('on', on);
    $('#meBtnTxt').textContent = on ? S.me : '내 이름';
    b.setAttribute('aria-label', on ? ('내 이름 ' + S.me + ' · 눌러서 바꾸기') : '내 이름 선택');
    b.title = on ? ('내 이름: ' + S.me) : '내 이름 선택 (찜·가본 곳 이어보기)';
  }
  function updateQuickCounts(){
    var fs = favSet(), vs = visitedSet(), nf = 0, nv = 0;
    for (var i = 0; i < PLACES.length; i++) {
      var p = PLACES[i];
      if (!baseOk(p)) continue;
      if (fs.has(p.id)) nf++;
      if (vs.has(p.id)) nv++;
    }
    var cf = $('#cntFav'), cv = $('#cntVis');
    if (cf) cf.textContent = nf;
    if (cv) cv.textContent = nv;
    $$('#quickRow .chip').forEach(function(b){
      var on = S.quick === b.dataset.quick;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.setAttribute('aria-label', b.dataset.quick === 'fav' ? ('찜 ' + nf + '곳') : ('가본 곳 ' + nv + '곳'));
    });
  }
  function afterMeChange(){
    updateMeBtn();
    updateQuickCounts();
    applyFilters();
    if (S.sel != null) { var sp = BYID.get(S.sel); if (sp) renderSheet(sp); }
  }
  function toggleQuick(kind){
    if (S.quick === kind) { S.quick = null; trackEvent('filter_change', null, {filter: 'mode', value: 'all'}); applyFilters(); return; }
    if (kind === 'fav' && !S.me) { S.pendingFav = null; toast('이름을 고르면 내 찜을 모아 볼 수 있어요'); openNameSheet(); return; }
    var set = kind === 'fav' ? favSet() : visitedSet(), cnt = 0;
    for (var i = 0; i < PLACES.length; i++) { var p = PLACES[i]; if (baseOk(p) && set.has(p.id)) cnt++; }
    if (!cnt) {
      toast(kind === 'fav' ? '찜한 곳이 아직 없어요 · 가게 상세에서 ♥ 찜을 눌러 보세요' : '별점이나 후기를 남기면 가본 곳에 담겨요');
      return;
    }
    S.quick = kind;
    trackEvent('filter_change', null, {filter: 'mode', value: kind});
    applyFilters();
  }
  function offerLinkToast(name){
    var n = unlinkedCount();
    if (!name || !n) return false;
    toast(name + '에 연결 안 된 별점·후기 ' + n + '곳 · 연결하기', function(){ linkUnlinked(); }, 6500);
    return true;
  }
  function doFavorite(mid, on, quiet){
    if (!S.me || S.favBusy) return Promise.resolve(false);
    var name = S.me;
    S.favBusy = true;
    if (on) S.nameFavs.add(mid); else S.nameFavs.delete(mid);
    afterMeChange();
    return postJson('api/me', {action: 'favorite', name: name, merchant_id: mid, on: !!on}).then(function(j){
      S.favBusy = false;
      if (S.me === name && Array.isArray(j.favorites)) S.nameFavs = new Set(j.favorites.map(Number));
      afterMeChange();
      trackEvent('fav_toggle', mid, {active: !!on});
      if (!quiet) toast(on ? (name + ' 이름으로 찜했어요') : '찜을 해제했어요');
      return true;
    }).catch(function(e){
      S.favBusy = false;
      if (S.me === name) { if (on) S.nameFavs.delete(mid); else S.nameFavs.add(mid); }
      afterMeChange();
      toast(e.message || '찜을 저장하지 못했어요');
      return false;
    });
  }
  function toggleFav(mid){
    var p = BYID.get(mid);
    if (!p) return;
    if (!S.me) {
      S.pendingFav = mid;
      openNameSheet();
      return;
    }
    doFavorite(mid, !S.nameFavs.has(mid));
  }
  function renderNameList(){
    var qEl = $('#nameQ');
    if (!qEl) return;
    var q = String(qEl.value || '').replace(/\s+/g, '').toLowerCase();
    var list = ROSTER.filter(function(n){ return !q || n.toLowerCase().indexOf(q) >= 0; });
    var box = $('#nameList');
    if (!list.length) {
      box.innerHTML = '<div class="ns-empty">' + (ROSTER.length ? ('\'' + esc(qEl.value.trim()) + '\' 검색 결과가 없어요') : '명단을 불러오지 못했어요') + '</div>';
      return;
    }
    box.innerHTML = list.map(function(n){
      var sel = S.me === n;
      return '<button class="ns-item' + (sel ? ' sel' : '') + '" type="button" data-name="' + esc(n) + '" aria-pressed="' + (sel ? 'true' : 'false') + '">' +
        '<span class="ns-nm">' + esc(n) + '</span>' + (sel ? '<span class="ns-ck" aria-hidden="true">✓</span>' : '') + '</button>';
    }).join('');
  }
  function updateNameSheetBanner(){
    var el = $('#nameUnlinked');
    if (!el) return;
    var n = unlinkedCount();
    if (!n) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.innerHTML = '<span>이 기기에서 이름 없이 남긴 별점·후기 <b>' + n + '곳</b>' + (S.me ? '' : ' · 이름을 고르면 연결할 수 있어요') + '</span>' +
      (S.me ? '<button type="button" class="ns-linkbtn" id="nameLinkBtn">' + esc(S.me) + '에 연결</button>' : '');
  }
  function openNameSheet(){
    S.nameSheetOpen = true;
    hideToast();                       /* 시트 하단 '선택 안 함' 버튼을 토스트가 가리지 않게 */
    var q = $('#nameQ'); if (q) q.value = '';
    renderNameList();
    updateNameSheetBanner();
    $('#nameSheet').classList.add('open');
    $('#nameSheet').setAttribute('aria-hidden', 'false');
    $('#nameScrim').classList.add('open');
  }
  function closeNameSheet(keepPending){
    S.nameSheetOpen = false;
    if (!keepPending) S.pendingFav = null;
    $('#nameSheet').classList.remove('open');
    $('#nameSheet').setAttribute('aria-hidden', 'true');
    $('#nameScrim').classList.remove('open');
  }
  function chooseName(name){
    var pf = S.pendingFav;
    S.pendingFav = null;
    closeNameSheet(true);
    if (name != null && !isMeName(name)) return;
    if (name === S.me) {
      if (pf != null) doFavorite(pf, true);
      return;
    }
    S.me = name || null;
    saveMe();
    clearNameData();
    if (!S.me && S.quick === 'fav') S.quick = null;
    updateMeBtn();
    if (!S.me) {
      afterMeChange();
      toast('이름 선택을 해제했어요');
      return;
    }
    var wanted = S.me;
    updateQuickCounts(); applyFilters();
    loadProfile(wanted).then(function(){
      if (S.me !== wanted) return;
      afterMeChange();
      if (pf != null) {
        doFavorite(pf, true, true).then(function(ok){
          if (S.me !== wanted) return;
          if (!offerLinkToast(wanted) && ok) toast(wanted + ' 이름으로 찜했어요');
        });
        return;
      }
      if (!offerLinkToast(wanted)) toast(wanted + ' 이름으로 이어 볼게요');
    }).catch(function(e){
      if (S.me !== wanted) return;
      afterMeChange();
      toast(e.message || '이름 정보를 불러오지 못했어요');
    });
  }
  function linkUnlinked(){
    if (!S.me || S.linking) return;
    var name = S.me, n = unlinkedCount();
    S.linking = true;
    postJson('api/me', {action: 'link', name: name}).then(function(j){
      S.linking = false;
      if (j.load) applyLoad(j.load);
      if (j.profile && S.me === name) applyProfile(name, j.profile);
      S.unlinked = {};
      saveUnlinked();
      afterMeChange();
      updateNameSheetBanner();
      var c = ((j.linked && j.linked.ratings) || 0) + ((j.linked && j.linked.reviews) || 0);
      toast('이 기기의 기록 ' + (c || n) + '개를 ' + name + '에 연결했어요');
    }).catch(function(e){
      S.linking = false;
      toast(e.message || '연결하지 못했어요');
    });
  }
  function initMe(){
    if (S.me && !isMeName(S.me)) { S.me = null; saveMe(); }
    updateMeBtn();
    updateQuickCounts();
    if (!S.me) return;
    var wanted = S.me;
    loadProfile(wanted).then(function(){
      if (S.me !== wanted) return;
      afterMeChange();
      offerLinkToast(wanted);
    }).catch(function(e){
      if (S.me === wanted) toast(e.message || '이름 정보를 불러오지 못했어요');
    });
  }
  var shFavBtnEl = $('#shFavBtn');
  if (shFavBtnEl) shFavBtnEl.addEventListener('click', function(){ if (S.sel != null) toggleFav(S.sel); });
  var nameSheetEl = $('#nameSheet');
  if (nameSheetEl) {
    nameSheetEl.addEventListener('click', function(e){
      var it = e.target.closest('.ns-item');
      if (it) { chooseName(it.getAttribute('data-name')); return; }
      if (e.target.closest('#nameClear')) { chooseName(null); return; }
      if (e.target.closest('#nameClose')) { closeNameSheet(); return; }
      if (e.target.closest('#nameLinkBtn')) { linkUnlinked(); return; }
    });
    var nqEl = $('#nameQ');
    if (nqEl) nqEl.addEventListener('input', renderNameList);
    var nscEl = $('#nameScrim');
    if (nscEl) nscEl.addEventListener('click', function(){ closeNameSheet(); });
    document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && S.nameSheetOpen) closeNameSheet(); });
  }
  function postJson(path, body, method){
    return fetch(path, {
      method: method || 'POST',
      headers: {'Content-Type': 'application/json', 'X-User': deviceUid()},
      body: JSON.stringify(body)
    }).then(function(r){
      return r.json().catch(function(){ return null; }).then(function(j){
        if (!j || !j.ok) throw new Error((j && j.error) || '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.');
        return j;
      });
    });
  }
  $$('.vb').forEach(function(btn){
    btn.addEventListener('click', function(){
      var p = S.sel != null ? BYID.get(S.sel) : null;
      if (!p) return;
      var v = btn.dataset.v;                     /* g · r · c(문 닫음) */
      if (S.writing) return;
      if (p.status === v) {
        /* 이미 이 상태 — 중복 기록 대신 1탭 되돌리기 안내 */
        toast('이미 ' + (v === 'c' ? '문 닫음' : ST[v].label) + ' 상태예요 · 되돌리기', function(){ doRevert(p.id); }, 5000);
        return;
      }
      S.writing = true;
      var mid = p.id;
      postJson('api/verify', {merchant_id: mid, nickname: guestNick(), status: v}).then(function(j){
        S.writing = false;
        if (j.load) applyLoad(j.load);
        var pp = BYID.get(mid);
        if (pp) renderSheet(pp);
        var base = v === 'g' ? '비플식권으로' : v === 'r' ? '결제거절로' : '문 닫음으로';
        var msg = base + ' 표시했어요';
        if (!S.show[v]) msg += ' · 칩을 켜야 보여요';
        toast(msg + ' · 되돌리기', function(){
          postJson('api/verify/undo', {merchant_id: mid, nickname: guestNick(), log_id: j.log_id}).then(function(u){
            if (u.load) applyLoad(u.load);
            var q = BYID.get(mid);
            if (q && S.sel === mid) renderSheet(q);
            var ns = q ? q.status : '';
            var lbl = ns === 'c' ? '문 닫음' : (ST[ns] ? ST[ns].label : '');
            toast('되돌렸어요' + (lbl ? ' · ' + lbl + ' 상태로' : ''));
          }).catch(function(e){ toast(e.message || '되돌리지 못했어요'); });
        }, 6500);
      }).catch(function(e){
        S.writing = false;
        toast(e.message || '저장하지 못했어요');
      });
    });
  });

  /* ---------- GPS (내 위치 기준) ---------- */
  function flyToGPSPoint(lat, lon, z){
    if (isDesktop()) {
      map.flyTo({center: [lon, lat], zoom: z, duration: prefersReducedMotion() ? 0 : 900, essential: true});
      return;
    }
    var p = lngLatToWorld(lon, lat, z);
    var H = mapEl.clientHeight;
    var cy = p[1] + (H / 2 - bandCenterY());
    var c = worldToLngLat(p[0], cy, z);
    map.flyTo({center: [c[0], c[1]], zoom: z, duration: 0.9, essential: true});
  }
  function activateGPS(lat, lon){
    clearHot();
    S.gps = {lat: lat, lon: lon};
    if (!gpsEl) {
      gpsEl = document.createElement('div');
      gpsEl.className = 'gpswrap';
      gpsEl.style.width = '0'; gpsEl.style.height = '0'; gpsEl.style.overflow = 'visible';
      gpsEl.innerHTML = '<div class="gpspulse"></div><div class="gpsdot"></div><div class="gpslabel"></div>';
      gpsMarkerObj = new maplibregl.Marker({element: gpsEl, anchor: 'center'}).setLngLat([lon, lat]).addTo(map);
      gpsEl.style.zIndex = '9500';
    } else {
      gpsMarkerObj.setLngLat([lon, lat]);
    }
    gpsEl.querySelector('.gpslabel').textContent = '내 위치';
    /* 캠퍼스 가까이에 있으면 '내 위치' 알약을 숨겨 주변 매장명을 가리지 않는다(점·펄스만) */
    gpsEl.classList.toggle('near', hav(lat, lon, CAMPUS.lat, CAMPUS.lon) < 150);
    var btn = $('#gpsBtn');
    btn.classList.add('on');
    btn.setAttribute('aria-pressed', 'true');
    btn.setAttribute('aria-label', '내 위치 기준 켜짐 · 누르면 캠퍼스 기준으로 보기');
    applyFilters();
    flyToGPSPoint(lat, lon, 16);
  }
  function clearGPS(){
    clearHot();
    S.gps = null;
    if (gpsMarkerObj) { gpsMarkerObj.remove(); gpsMarkerObj = null; gpsEl = null; }
    var btn = $('#gpsBtn');
    btn.classList.remove('on');
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('aria-label', '내 위치 기준으로 보기');
    centerOnCampus(16);
    applyFilters();
    toast('캠퍼스 기준 거리로 돌아왔어요');
  }
  var gpsReqSeq = 0;
  $('#gpsBtn').addEventListener('click', function(){
    cancelRoulette();
    if (S.gps) { gpsReqSeq++; clearGPS(); return; }
    if (!navigator.geolocation) { toast('이 브라우저는 내 위치를 지원하지 않아요'); return; }
    var seq = ++gpsReqSeq;
    function onSuccess(pos){
      if (seq !== gpsReqSeq || S.gps) return;
      activateGPS(pos.coords.latitude, pos.coords.longitude);
      toast('내 위치 기준으로 거리를 계산했어요');
    }
    function onFinalError(err){
      if (seq !== gpsReqSeq) return;
      var code = err && err.code;
      var msg = code === 1 ? '위치 권한이 꺼져 있어요 · 설정에서 허용해 주세요'
              : code === 2 ? '현재 위치를 찾을 수 없어요 · 잠시 후 다시 눌러주세요'
              : code === 3 ? '위치를 찾는 데 시간이 오래 걸려요 · 다시 눌러주세요'
              : '위치를 가져오지 못했어요 · 잠시 후 다시 눌러주세요';
      toast(msg);
    }
    function onFirstError(err){
      if (seq !== gpsReqSeq) return;
      var code = err && err.code;
      if (code === 1) { onFinalError(err); return; }
      if (code === 2 || code === 3) {
        navigator.geolocation.getCurrentPosition(onSuccess, onFinalError, {enableHighAccuracy: false, timeout: 10000, maximumAge: 60000});
        return;
      }
      onFinalError(err);
    }
    toast('내 위치를 확인하는 중…');
    navigator.geolocation.getCurrentPosition(onSuccess, onFirstError, {enableHighAccuracy: true, timeout: 8000, maximumAge: 30000});
  });

  /* ---------- in-map random (탭 없이 지도 위에서 바로) ---------- */
  function basePool(){
    /* v16.1: 카페·주점 등 제외 카테고리는 baseOk(S.f.excluded)가 맡는다 — 제외를 풀면 랜덤 후보에도 들어온다 */
    return PLACES.filter(function(p){
      return p.status !== 'r' && p.status !== 'c';
    });
  }
  function randomCandidates(excludeId){
    // 현재 반경(500m/300m)·상태 칩·카테고리·검색어 필터를 그대로 존중한다
    // v16.1: 별점 데이터가 있고(count > 0) 평균이 3.0 미만인 가게는 추천에서 제외 — 별점 없는 가게(count === 0)는 그대로 후보
    var cand = basePool().filter(pass).filter(function(p){
      return !(ratingCount(p) > 0 && ratingAvg(p) < 3);
    });
    if (excludeId != null) {
      var noPrev = cand.filter(function(p){ return p.id !== excludeId; });
      if (noPrev.length) cand = noPrev;
    }
    return cand;
  }
  function drawRandom(excludeId){
    var cand = randomCandidates(excludeId);
    if (!cand.length) return null;
    return cand[Math.floor(Math.random() * cand.length)];
  }
  function peekNowH(){
    /* v16.6: 모바일은 하단 목록이 없다(0) — 데스크톱 우측 패널만 */
    if (!isDesktop()) return 0;
    var h = peekEl ? peekEl.getBoundingClientRect().height : 0;
    return Math.round(h) || collapsedPeekH();
  }
  /* v16.7: centerOnStore(지도로 이동·확대) 삭제 — 목록 행·핀 클릭·지도 버튼 모두 내부 지도 카메라를 움직이지 않는다 */
  function markHotRow(){
    $$('#peekList .row').forEach(function(el){
      el.classList.toggle('hot', S.hot != null && Number(el.dataset.id) === S.hot);
    });
  }
  function clearHot(){
    if (S.hot == null) return;
    S.hot = null;
    hideHotRing();
    if (S.sel == null) clearRoute();
    refreshPins();
    markHotRow();
  }
  /* =====================================================================
     v16 ② 전체 뷰 고정 랜덤 뽑기 룰렛
     · v16.1: 먼저 '아예 제일 축소한' minZoom(14.2) 뷰로 한 번에 맞추고(새싹 금천을 헤더·하단 목록 시트를
       뺀 보이는 띠의 가운데에 — 300m·500m 선택 모두 동일, 이미 그 뷰면 이동 생략),
       룰렛 도중과 당첨 후에도 지도는 그 뷰 그대로 고정(확대 이동 없음)
     · 검정 선택 말풍선만 후보들 사이를 빠르게→천천히 감속하며 이동
     · 당첨 순간: 말풍선 3회 감쇠 바운스 · 핀 자리 펄스 링 2회 · 짧은 진동 1회 · 하단 토스트 1줄
     ===================================================================== */
  var ROU = {active: false, timer: null, fitTimer: null, seq: 0, log: [], hops: [], winner: null, startedAt: 0, endedAt: 0};
  var RAND = {winnerId: null, rerolls: 0};   /* v16.14: 랜덤 뽑기 로그 — 같은 당첨에서 다시 뽑으면 random_reroll, 새로 열면 random_open */
  var ROU_ZOOM_OUT = 0.4;   /* v16.7: 데스크톱 랜덤 뷰를 − 방향으로 살짝 더 축소(반경 원 둘레 여유 24% 안팎) */
  var ROU_DELAYS = [75, 82, 90, 102, 118, 140, 168, 212, 265, 340];   /* 합 1592ms — 75~90ms 시작 → 212~340ms 마무리 */
  function cancelRoulette(){
    ROU.seq += 1;
    if (ROU.timer) { clearTimeout(ROU.timer); ROU.timer = null; }
    if (ROU.fitTimer) { clearTimeout(ROU.fitTimer); ROU.fitTimer = null; }
    ROU.active = false;
  }
  /* 핀 1개를 선택(말풍선)·비선택 상태로 제자리 교체 — 전체 syncPins 없이 룰렛용으로 가볍게 */
  function updatePinItemActive(it, active){
    if (!it) return;
    it.active = active;
    it.el.classList.toggle('sel', active);
    if (it.el.style.display === 'none') it.el.style.display = '';
    it.el.innerHTML = pinItemHtml(it.p, active);
    it.lb = it.el.querySelector('.pin-lb');
    it.bub = it.el.querySelector('.pin-bub');
    it.bubTail = it.el.querySelector('.pin-bub-tail');
    it.w = 0; it.h = 0; it.bw = 0; it.bh = 0;
    measurePinItem(it);
  }
  function swapActivePin(oldId, newId){
    var o = oldId != null ? pinItems.get(oldId) : null;
    var n = pinItems.get(newId);
    if (o && o !== n) updatePinItemActive(o, false);
    if (n) updatePinItemActive(n, true);
    relayoutPins();
  }
  /* v16.1: 랜덤 뽑기 전체 뷰 — 반경 원에 살짝 맞추는 대신 '아예 제일 축소한' minZoom(14.2) 뷰로 한 번에.
     새싹 금천을 헤더·하단 목록 시트(데스크톱은 상단 헤더·우측 패널)를 뺀 보이는 띠의 가운데에 놓는다.
     · easeTo({center, zoom, padding}) 는 패딩을 뺀 영역의 중앙에 center 가 오도록 맞춘다(패딩은 이후에도 유지). */
  function rouletteBandPad(){
    if (isDesktop()) return desktopPad();                       /* v16.6: 헤더·우측 패널 기준 (bottom 0) */
    return {top: hdrBottomPx() + 8, bottom: 16, left: 0, right: 0};   /* v16.6: 모바일 하단 목록 제거 → bottom 16 최소 여백 */
  }
  function rouletteFitCamera(){
    if (!map || !CAMPUS) return null;
    /* v16.6: 데스크톱은 minZoom(14.2) 고정 대신 — 현재 반경(300m/500m) 원이 헤더·우측 패널을 뺀 보이는 지도 영역에
       시원하게 차도록(가로/세로 60~75% 수준) cameraForBounds 로 맞춘다. 모바일은 기존 minZoom(14.2) 전체 뷰 그대로. */
    if (isDesktop()) {
      setMapPadding(false);
      var bb = radiusBBox && radiusBBox[S.f.dist];
      if (bb) {
        var cam = map.cameraForBounds([[bb[0][0], bb[0][1]], [bb[1][0], bb[1][1]]], {
          padding: {top: 24, bottom: 24, left: 24, right: 24}, maxZoom: 16.2
        });
        if (cam) {
          /* v16.7: 원이 위아래로 꽉 차던 15.074(500m)/15.811(300m) → 약 -0.4 줌아웃(원 바깥 여유 확보) */
          var minZ = (map.getMinZoom && isFinite(map.getMinZoom())) ? map.getMinZoom() : 14.2;
          var zAdj = Math.max(minZ, cam.zoom - ROU_ZOOM_OUT);
          var cur = map.getCenter();
          var dz = Math.abs(map.getZoom() - zAdj);
          var dm = hav(cur.lat, cur.lng, cam.center.lat, cam.center.lng);
          return {center: cam.center, zoom: zAdj, pad: desktopPad(), same: (dz < 0.02 && dm < 2)};
        }
      }
    }
    var pad = rouletteBandPad();
    var z = (map.getMinZoom && isFinite(map.getMinZoom())) ? map.getMinZoom() : 14.2;
    var cur0 = map.getCenter();
    var dz0 = Math.abs(map.getZoom() - z);
    var dm0 = hav(cur0.lat, cur0.lng, CAMPUS.lat, CAMPUS.lon);
    return {center: {lng: CAMPUS.lon, lat: CAMPUS.lat}, zoom: z, pad: pad, same: (dz0 < 0.02 && dm0 < 2)};
  }
  function rouletteHops(cand, n){
    var hops = [], prev = S.hot;
    for (var i = 0; i < n; i++) {
      var pool = cand.filter(function(p){ return p.id !== prev; });
      var p = pool.length ? pool[Math.floor(Math.random() * pool.length)] : cand[Math.floor(Math.random() * cand.length)];
      hops.push(p); prev = p.id;
    }
    return hops;
  }
  function rouletteFinale(p){
    ROU.active = false; ROU.winner = p.id; ROU.endedAt = Math.round(performance.now() - ROU.startedAt);
    var isReroll = !!ROU.reroll;
    RAND.rerolls = isReroll ? RAND.rerolls + 1 : 0;
    RAND.winnerId = p.id;
    trackEvent(isReroll ? 'random_reroll' : 'random_open', p.id, {reroll_count: RAND.rerolls, pool_size: ROU.pool || 0});
    showHotRing(p, true);                  /* 펄스 링 2회 포함 */
    var it = pinItems.get(p.id);
    if (it && it.bub && !prefersReducedMotion()) {
      it.bub.classList.remove('bounce');
      void it.bub.offsetWidth;
      it.bub.classList.add('bounce');
      var bubRef = it.bub;
      setTimeout(function(){ if (bubRef) bubRef.classList.remove('bounce'); }, 820);
    }
    if (!prefersReducedMotion()) {
      try { if (navigator.vibrate) navigator.vibrate([10, 40, 20]); } catch (e) {}
    }
    markHotRow();
    /* v16.7: 랜덤 결과 하단 토스트 제거 — 지도 위 검정 선택 말풍선(이름·거리·도보)과 펄스 링만 유지(중복 0) */
  }
  function runRandomRoulette(){
    cancelRoulette();
    var my = ROU.seq;
    ROU.log = []; ROU.winner = null; ROU.hops = []; ROU.endedAt = 0;   /* 이전 뽑기 기록은 새 뽑기를 누른 순간 비운다 */
    var prevHot = S.hot;
    /* 상세를 보던 중이면 닫고 목록 상태로. 룰렛 중 이전 선택은 비운다 */
    if (S.sel != null) resetDetail();
    if (isDesktop() && S.side === 'detail') setSideClasses('list');
    hideToast(); clearRoute();
    var cand = randomCandidates(prevHot);        /* 현재 반경·상태 칩·카테고리·검색어·13시 이후 숨김 그대로 */
    if (!cand.length) { S.hot = null; hideHotRing(); refreshPins(); markHotRow(); toast('조건에 맞는 곳이 없어요 · 반경이나 상태 칩을 넓혀 보세요'); return; }
    ROU.reroll = (prevHot != null && prevHot === RAND.winnerId);
    ROU.pool = cand.length;
    S.hot = null; hideHotRing(); refreshPins(); markHotRow();   /* 전체 뷰로 맞추는 동안 말풍선 없음 */
    setPeek(false);

    function startPlay(){
      if (ROU.seq !== my) return;
      ROU.active = true; ROU.startedAt = performance.now(); ROU.endedAt = 0; ROU.winner = null; ROU.log = []; ROU.hops = [];
      /* prefers-reduced-motion: 룰렛 호핑·바운스 없이 바로 당첨만 표시 */
      var hops = (cand.length <= 1 || prefersReducedMotion()) ? [cand[Math.floor(Math.random() * cand.length)]] : rouletteHops(cand, ROU_DELAYS.length);
      ROU.hops = hops.map(function(p){ return p.id; });
      var i = 0, prevId = null;
      function step(){
        if (ROU.seq !== my) return;
        var p = hops[i];
        S.hot = p.id;
        swapActivePin(prevId, p.id);
        prevId = p.id;
        ROU.log.push({id: p.id, t: Math.round(performance.now() - ROU.startedAt)});
        var wait = ROU_DELAYS[Math.min(i, ROU_DELAYS.length - 1)];
        if (i >= hops.length - 1) {
          ROU.timer = setTimeout(function(){ if (ROU.seq !== my) return; rouletteFinale(p); }, wait);
        } else {
          ROU.timer = setTimeout(function(){ i += 1; step(); }, wait);
        }
      }
      step();
    }

    var cam = rouletteFitCamera();
    if (cam && !cam.same) {
      /* v16.1: minZoom(14.2) 전체 뷰로 한 번만 맞춘다(캠퍼스 중심) — 이후 룰렛 중·당첨 후 이동 없음 */
      var dur = prefersReducedMotion() ? 0 : 380;
      map.easeTo({center: cam.center, zoom: cam.zoom, padding: cam.pad, duration: dur, easing: SIDE_EASE, essential: true});
      ROU.fitTimer = setTimeout(startPlay, dur + 40);
    } else {
      startPlay();
    }
  }
  /* v16.7: 목록의 '지도' 버튼은 네이버 지도 외부 링크(새 탭)로 바뀌어 focusListed(내부 이동) 삭제 */
  var dishes=[], dishView=$('#mealPins'), mealButton=$('#fabRandom');
  // Keep only recommendation keys in the tab. Reloading or closing the pins
  // must not restart the draw. Filters still use the current live candidate set.
  var drawKey='meal-map:draws:v2', mealHistory=[];
  try{
    var savedDraws=JSON.parse(sessionStorage.getItem(drawKey)||'[]');
    if(Array.isArray(savedDraws))mealHistory=savedDraws.filter(function(d){
      return d && typeof d.key==='string' && typeof d.family==='string' && d.id!=null;
    }).slice(0,600);
  }catch(e){}
  function rememberMeals(next){
    mealHistory=next.map(function(d){return {id:d.p.id,key:d.key,family:d.family}})
      .concat(mealHistory).slice(0,600);
    try{sessionStorage.setItem(drawKey,JSON.stringify(mealHistory))}catch(e){}
  }
  function mealAges(){
    var ages={key:new Map(),family:new Map(),id:new Map()};
    mealHistory.forEach(function(d,i){
      Object.keys(ages).forEach(function(k){if(!ages[k].has(d[k]))ages[k].set(d[k],i)});
    });
    return ages;
  }
  function mealEligible(name){
    var n=name.replace(/\s/g,'');
    if(!n || /추가|사이드|음료|콜라|소주|맥주|주류|공기밥|사리|아메리카노|라떼|에이드|감자튀김|계란후라이|^(김치|볶음밥만)$|포장전용|예약|밀키트/.test(n))return false;
    if(/(?:[2-9]|\d{2,})인|한마리|반마리|\((특대|대|중|소)\)|[광우]어-중|빙수|꽈배기|도넛|핫도그|^(계란|달걀)말이/.test(n))return false;
    // Positive match avoids filling narrow filters with meat cuts, snacks or whole chickens.
    return /밥|국수|정식|식사|점심|찌개|돈[까가]스|카츠|비빔|냉면|짜장|자장|짬뽕|쌀국|우동|라멘|라면|버거|설[렁농]탕|곰탕|갈비탕|해장국|순대국|순댓국|수제비|칼제비|순두부|제육|카레|오므|파스타|샌드위치|샐러드|포케|뚝배기|볶음면|마라탕|백반|육개장|된장국|미역국|동태탕|대구탕|내장탕|도가니탕|삼계탕|추어탕|소면|낙곱새|뷔페|부페|떡볶이|고등어구이|삼치구이|가자미구이|닭갈비|죽$/.test(n);
  }
  function dishOptions(){
    var out=[];
    randomCandidates(null).forEach(function(p){
      if(p.status!=='g' && p.status!=='b')return;
      var match=matchedMenu(p);
      effectiveMenus(p).items.forEach(function(m){
        var name=String(m[0]||'').replace(/\s*\((대표|식사|추천)\)/g,'').trim();
        if(!mealEligible(name) || (match&&!String(m[0]).toLowerCase().includes(S.f.q)))return;
        var key=name.replace(/\([^)]*\)|\s|대표|특선|점심|정식|세트|단품/g,'').toLowerCase()||name;
        key=key.replace(/돈까스/g,'돈가스').replace(/자장/g,'짜장').replace(/순댓국/g,'순대국');
        var family=(key.match(/부대찌개|돈가스|카츠|김치찌개|순두부|순대국|국밥|제육|비빔밥|초밥|버거|쌀국수|냉면|칼국수|칼제비|짬뽕|짜장|김밥|카레|삼계탕|해장국|떡볶이|닭갈비|설농탕|백반/)||[key])[0];
        if(family==='카츠')family='돈가스';
        if(family==='칼제비')family='칼국수';
        out.push({p:p,name:name,key:key,family:family,price:m[1]});
      });
    });
    return out;
  }
  function dishNext(all,used,ages){
    var remaining=all.filter(function(d){
      return !used.some(function(u){return u.p.id===d.p.id || u.key===d.key});
    });
    if(!remaining.length)return;
    function prefer(fn){
      var found=remaining.filter(fn);
      if(found.length)remaining=found;
    }
    function age(d,k){
      var v=ages[k].get(k==='id'?d.p.id:d[k]);
      return v===undefined?Infinity:v;
    }
    function oldest(k){
      var max=Math.max.apply(null,remaining.map(function(d){return age(d,k)}));
      // Shuffle among the oldest few so later rounds do not replay in order.
      var band=max>=24?6:0;
      prefer(function(d){return age(d,k)>=max-band});
    }
    // Keep the lunch price preference, including when the inexpensive pool rotates.
    if(!S.f.q)prefer(function(d){return !d.price||d.price<=15000});
    prefer(function(d){return age(d,'key')===Infinity});
    prefer(function(d){return age(d,'key')>=3});
    prefer(function(d){return age(d,'key')>=9});
    prefer(function(d){return !used.some(function(u){return u.family===d.family})});
    prefer(function(d){return age(d,'id')>=9});
    prefer(function(d){return age(d,'family')>=9});
    prefer(function(d){return age(d,'id')===Infinity});
    prefer(function(d){return age(d,'family')===Infinity});
    // Once exhausted, rotate older options without a hard reset.
    oldest('key');
    prefer(function(d){return age(d,'id')>=24});
    prefer(function(d){return age(d,'family')>=18});
    prefer(function(d){return !used.some(function(u){return hav(u.p.lat,u.p.lon,d.p.lat,d.p.lon)<65})});
    var families=Array.from(new Set(remaining.map(function(d){return d.family})));
    var family=families[Math.floor(Math.random()*families.length)];
    prefer(function(d){return d.family===family});
    return remaining[Math.floor(Math.random()*remaining.length)];
  }
  function dishPosition(){
    if(!dishes.length)return;
    var w=mapEl.clientWidth-mapPadRight(),top=hdrBottomPx()+8,h=mapEl.clientHeight,cp=map.project([CAMPUS.lon,CAMPUS.lat]);
    var used=[{x:w-56,y:h-205,w:56,h:205},{x:cp.x-41,y:cp.y-18,w:82,h:36}],lines='';
    dishes.forEach(function(d){
      var point=map.project([d.p.lon,d.p.lat]);
      used.push({x:point.x-6,y:point.y-6,w:12,h:12});
    });
    dishes.forEach(function(d,i){
      var pt=map.project([d.p.lon,d.p.lat]),el=dishView.querySelectorAll('.dish-tile')[i];
      var a=el.offsetWidth,b=el.offsetHeight,score=Infinity,best;
      el.classList.toggle('chosen',S.sel===d.p.id);
      if(pt.x<0||pt.x>w||pt.y<top||pt.y>h){el.style.visibility='hidden';return}
      el.style.visibility='visible';
      for(var j=0;j<6;j++)for(var k=0;k<12;k++){
        var t=k*Math.PI/6,xx=Math.min(w-a-8,Math.max(8,pt.x-a/2+Math.sin(t)*(a/2+14+j*29))),yy=Math.min(h-b-84,Math.max(top,pt.y-b/2-Math.cos(t)*(b/2+15+j*29)));
        var cost=Math.hypot(xx+a/2-pt.x,yy+b/2-pt.y)+k*.7;
        if(pt.x>xx-6&&pt.x<xx+a+6&&pt.y>yy-6&&pt.y<yy+b+6)cost+=2000;
        used.forEach(function(r){cost+=50*Math.max(0,Math.min(xx+a,r.x+r.w)+6-Math.max(xx,r.x))*Math.max(0,Math.min(yy+b,r.y+r.h)+6-Math.max(yy,r.y))});
        if(cost<score){score=cost;best={x:xx,y:yy,w:a,h:b}}
      }
      used.push(best);el.style.transform='translate('+Math.round(best.x)+'px,'+Math.round(best.y)+'px)';
      lines+='<path d="M'+pt.x+' '+pt.y+' L'+(best.x+a/2)+' '+(best.y+b/2)+'" stroke="#17191e" stroke-width="2"/><circle cx="'+pt.x+'" cy="'+pt.y+'" r="6" fill="#17191e" stroke="white" stroke-width="2"/>';
    });
    dishView.querySelector('svg').innerHTML=lines;
  }

  function clearMeals(){
    finishDraw();
    if(!dishes.length)return;
    dishes=[];
    map.off('move',dishPosition);
    map.off('resize',fitMeals);
    dishView.replaceChildren();
    appEl.classList.remove('meal-active');
    mealButton.querySelector('span').textContent='오늘 뭐 먹지?';
    $('#mealClose').hidden=true;
    schedulePinLayout();
  }
  function fitMeals(){
    if(!dishes.length)return;
    var camera=rouletteFitCamera();
    map.stop();
    if(!isDesktop()){
      camera.pad.bottom=82;
      camera.pad.right=12;
    }
    map.jumpTo({center:camera.center,zoom:camera.zoom,padding:camera.pad});
    dishPosition();
  }
  function mealEmoji(d){
    var rules=[
      [/버거/,'🍔'],[/김밥/,'🍙'],[/초밥/,'🍣'],[/카레/,'🍛'],[/파스타/,'🍝'],
      [/샐러드|포케/,'🥗'],[/샌드위치/,'🥪'],[/생선|고등어|삼치|가자미/,'🐟'],
      [/돈[까가]스|카츠|제육|불고기/,'🥩'],[/닭갈비/,'🍗'],[/낙곱새|낙지/,'🐙'],
      [/냉면|국수|칼제비|짜장|자장|짬뽕|우동|라멘|라면|소면|볶음면/,'🍜'],
      [/찌개|순두부|뚝배기|탕|국밥|해장국|순대국|순댓국|수제비|육개장/,'🍲'],
      [/밥|백반|뷔페|부페|정식/,'🍚'],[/떡볶이/,'🍢']
    ];
    var hit=rules.find(function(pair){return pair[0].test(d.name)});
    return hit?hit[1]:pinEmoji(d.p);
  }
  var activeDraw=null;
  function finishDraw(){
    if(!activeDraw)return;
    var box=activeDraw;
    activeDraw=null;
    map.off('movestart',finishDraw);
    box.remove();
    dishView.classList.remove('drawing');
    dishView.removeAttribute('inert');
    dishView.removeAttribute('aria-busy');
  }
  async function spinMeals(){
    if(prefersReducedMotion()||!Element.prototype.animate)return;
    var box=document.createElement('div');
    activeDraw=box;
    box.className='meal-machine';
    box.setAttribute('aria-hidden','true');
    box.style.left=(mapEl.clientWidth-mapPadRight())/2+'px';
    box.style.top=(hdrBottomPx()+mapEl.clientHeight-78)/2+'px';
    var frame=document.createElement('div');
    frame.className='meal-frame';
    box.appendChild(frame);
    var slots=Array.from(dishView.querySelectorAll('.meal-slot')).sort(function(a,b){
      return a.getBoundingClientRect().left-b.getBoundingClientRect().left;
    });
    var icons=Array.from('🍣🍚🍔🍲🍝🍛🥗🍜🍗🍙🥩');
    var reels=slots.map(function(slot,i){
      var reel=document.createElement('div'), strip=document.createElement('div');
      reel.className='meal-window';
      reel.appendChild(strip);
      var pool=icons.filter(function(icon){return icon!==slot.textContent});
      for(var k=0;k<=8+i;k++){
        var cell=document.createElement('span');
        cell.textContent=k===8+i?slot.textContent:pool[(k+i*4)%pool.length];
        strip.appendChild(cell);
      }
      box.appendChild(reel);
      return reel;
    });
    dishView.classList.add('drawing');
    dishView.setAttribute('inert','');
    dishView.setAttribute('aria-busy','true');
    dishView.appendChild(box);
    map.on('movestart',finishDraw);
    try{
      await Promise.all(reels.map(function(reel,i){
        return reel.firstChild.animate([{transform:'translateY(0)'},{transform:'translateY(-'+(8+i)*54+'px)'}],
          {duration:760+i*150,easing:'cubic-bezier(.26,.2,.46,1)',fill:'forwards'}).finished;
      }));
      if(activeDraw!==box)return;
      // Replace the strip with one stationary icon before moving its window.
      reels.forEach(function(reel,i){reel.textContent=slots[i].textContent});
      frame.animate([{opacity:1},{opacity:0}],{delay:135,duration:155,fill:'forwards'});
      await Promise.all(reels.map(function(reel,i){
        var a=reel.getBoundingClientRect(),b=slots[i].getBoundingClientRect();
        var dx=b.left+b.width/2-a.left-a.width/2,dy=b.top+b.height/2-a.top-a.height/2;
        return reel.animate([{transform:'translate(0,0)',backgroundColor:'#fff'},
          {transform:'translate('+dx+'px,'+dy+'px) scale(.74)',backgroundColor:'#17191e'}],
          {duration:370,delay:150,easing:'cubic-bezier(.33,0,.18,1)',fill:'forwards'}).finished;
      }));
      if(activeDraw!==box)return;
      finishDraw();
      dishView.animate([{opacity:.72},{opacity:1}],{duration:110});
    }catch(e){if(activeDraw===box)finishDraw()}
  }
  function trackMealDraw(next,all,reroll){
    RAND.rerolls = reroll ? RAND.rerolls + 1 : 0;
    RAND.drawId = Date.now().toString(36);
    var meta = {
      draw_id: RAND.drawId,
      reroll_count: RAND.rerolls,
      pool_size: new Set(all.map(function(d){return d.p.id;})).size,
      candidate_ids: next.map(function(d){return d.p.id;}).join(',')
    };
    next.forEach(function(d,i){meta['menu_'+(i+1)] = d.name;});
    trackEvent(reroll ? 'random_reroll' : 'random_open', null, meta);
  }
  function drawMeals(){
    if(!map||!CAMPUS)return;
    appEl.scrollTop=0;
    appEl.scrollLeft=0;
    var reroll = dishes.length > 0;
    var all=dishOptions(), next=[], ages=mealAges();
    while(next.length<3){
      var pick=dishNext(all,next,ages);
      if(!pick)break;
      next.push(pick);
    }
    clearMeals();
    dismissMobileSearch();
    if(!next.length){toast('조건에 맞는 메뉴가 없어요. 검색이나 필터를 바꿔 보세요.');return;}
    if(S.sel!=null){if(isDesktop())backToListDesktop();else closeSheet();}
    hideToast();
    dishes=next;
    rememberMeals(next);
    trackMealDraw(next,all,reroll);
    appEl.classList.add('meal-active');
    mealButton.querySelector('span').textContent='다시 뽑기';
    $('#mealClose').hidden=false;
    dishView.innerHTML='<svg width="100%" height="100%" aria-hidden="true"></svg>';
    dishes.forEach(function(d,i){
      var btn=document.createElement('button');
      btn.type='button';
      btn.className='dish-tile';
      btn.title=d.p.name;
      var icon=document.createElement('span');
      icon.className='meal-slot';
      icon.setAttribute('aria-hidden','true');
      icon.textContent=mealEmoji(d);
      btn.appendChild(icon);
      var copy=document.createElement('span');
      copy.className='meal-copy';
      copy.textContent=d.name;
      btn.appendChild(copy);
      var meta=document.createElement('small');
      meta.textContent=(d.price>0?fmt(d.price)+'원':'가격 미확인')+' · 도보 '+walkOf(d.p)+'분';
      copy.appendChild(meta);
      btn.onclick=function(){openSheet(d.p.id,'random');};
      dishView.appendChild(btn);
    });
    syncPins();
    map.on('move',dishPosition);
    map.on('resize',fitMeals);
    fitMeals();
    spinMeals();
    if(next.length<3)toast('조건에 맞는 메뉴 '+next.length+'개를 찾았어요.');
  }
  mealButton.addEventListener('click',drawMeals);
  $('#mealClose').addEventListener('click',function(){
    clearMeals();
    mealButton.focus({preventScroll:true});
  });


  /* ---------- toast (탭 가능한 토스트 포함) ---------- */
  var toastTimer = null, toastAction = null;
  function hideToast(){
    var el = $('#toast');
    el.classList.remove('show', 'tappable');
    el.style.bottom = '';
    toastAction = null;
    clearTimeout(toastTimer);
  }
  /* v16.4: 모바일 상세 시트가 열려 있으면 토스트를 하단 버튼(됨/안 됨/문 닫음) 바로 위로 띄워 버튼을 가리지 않게 한다 */
  function placeToast(el){
    var app = $('.app'), verdict = $('.sh-verdict');
    if (app && verdict && app.classList.contains('sheet-open') && window.innerWidth < 900){
      var ar = app.getBoundingClientRect(), vr = verdict.getBoundingClientRect();
      if (vr.height > 0 && vr.top > ar.top + 60 && vr.top < ar.bottom){
        el.style.bottom = Math.round(ar.bottom - vr.top + 8) + 'px';
        return;
      }
    }
    el.style.bottom = '';
  }
  function toast(msg, action, ms){
    var el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    el.classList.toggle('tappable', !!action);
    toastAction = action || null;
    placeToast(el);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function(){ el.classList.remove('show', 'tappable'); el.style.bottom = ''; toastAction = null; }, ms || (action ? 4500 : 2200));
  }
  $('#toast').addEventListener('click', function(){
    var fn = toastAction;
    if (!fn) return;
    hideToast();
    fn();
  });

  /* ---------- boot ---------- */
  function hideBoot(){ var b = $('#boot'); if (b) b.classList.add('hide'); }
  function showBootError(){
    var b = $('#boot');
    if (!b) return;
    b.classList.remove('hide');
    b.innerHTML = '<b>매장 정보를 불러오지 못했어요</b><span>잠시 후 다시 시도해 주세요</span><button type="button" id="bootRetry">다시 시도</button>';
    var r = $('#bootRetry');
    if (r) r.addEventListener('click', function(){ location.reload(); });
  }

  function boot(){
    if (booted || !map) return;
    booted = true;
    addRadiusLayers();         // v16 ① 반경 300m/500m 실제 원(점선+연한 채우기) — 도로·건물 위, 경로·핀 아래에 깔린다
    map.addSource('route', {type:'geojson', data:{type:'Feature', properties:{color:'#111111'}, geometry:{type:'LineString', coordinates:[]}}});
    map.addLayer({id:'route-casing', type:'line', source:'route', layout:{'line-cap':'round','line-join':'round'}, paint:{'line-color':'#FFFFFF','line-width':5.5,'line-opacity':0.95}});
    map.addLayer({id:'route-dash-dark', type:'line', source:'route', layout:{'line-cap':'round','line-join':'round'}, paint:{'line-color':'#111111','line-width':2.2,'line-opacity':0.9,'line-dasharray':[1.4,2.2]}});
    map.addLayer({id:'route-dash-blue', type:'line', source:'route', layout:{'line-cap':'round','line-join':'round','visibility':'none'}, paint:{'line-color':'rgb(37,99,235)','line-width':2.2,'line-opacity':0.9,'line-dasharray':[1.4,2.2]}});

    ensurePinLayer();          // v14 HTML 마커 오버레이(핀·헤일로 라벨·선택 말풍선·새싹 금천 배지)
    measurePinChrome();
    renderTabs();
    updateStatCounts();
    updateQuickCounts();
    updateMeBtn();
    applyFilters();            // peek 행을 먼저 채워 실제 peek 높이로 --peek-h 를 맞춘 뒤 지도 중심을 잡는다
    syncChrome();
    initSide();                // 데스크톱(>= 900px): 우측 목록 패널 + 지도 패딩 초기화
    centerOnCampus(16);
    zoomClass();
    applyCampusRingScale();
    initMe();                  // v15: 저장해 둔 내 이름이 있으면 그 이름의 찜·가본 곳 불러오기
    window.__mealLoaded = true;
    hideBoot();
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function(){ syncChrome(); renderPeek(); remeasurePins(); });
    }
  }

  function syncAfterLoad(){
    renderTabs();
    applyFilters();
    if (S.hot != null && S.sel === S.hot) { var hp = BYID.get(S.hot); if (hp && pass(hp)) drawRoute(hp); }
    if (S.sel != null) {
      var sp = BYID.get(S.sel);
      if (sp) { if (!S.hoursEditing) renderSheet(sp); } else closeSheet();
    }
  }

  function start(){
    var styleP = fetch('assets/ofm_style_roads.json').then(function(r){
      if (!r.ok) throw new Error('style ' + r.status);
      return r.json();
    });
    var dataP = fetch('api/load', {cache: 'no-store'}).then(function(r){
      if (!r.ok) throw new Error('load ' + r.status);
      return r.json();
    });
    /* 정적 조회 맵 — 실패해도 앱은 그대로 뜬다(메뉴·영업시간만 미등록/확인 전) */
    var infoP = fetch('assets/real_info.json', {cache: 'no-store'}).then(function(r){
      return r.ok ? r.json() : null;
    }).catch(function(){ return null; });
    Promise.all([styleP, dataP, infoP]).then(function(res){
      var style = res[0], d = res[1];
      REAL_INFO = res[2] || null;
      window.__mealReal = REAL_INFO;
      if (!d || !d.m || !d.campus) throw new Error('bad /api/load payload');
      applyLoad(d);
      initMap(style);
      mealButton.disabled = false;
    }).catch(function(e){
      console.error('boot failed: ' + (e && e.message ? e.message : e));
      showBootError();
    });
  }

  window.__meal = {
    version: 'v16.15',
    state: S,
    places: function(){ return PLACES; },
    map: function(){ return map; },
    byId: function(id){ return BYID.get(id); },
    storeSource: function(){ return null; },   // v14: 네이티브 stores 레이어 제거(HTML 오버레이)
    hotRing: function(){ return hotEl; },
    realInfo: function(){ return REAL_INFO; },
    visibleBandIds: function(){ return visiblePlaces().map(function(p){ return p.id; }); },
    isAfterLunchStart: function(s){ return isAfterLunchStart(s); },
    overlapsLunch: function(s){ return overlapsLunch(s); },
    weekdayClosedText: function(s){ return weekdayClosedText(s); },
    weekdayHoursText: function(s){ return weekdayHoursText(s); },
    isLateOpen: function(p){ return isLateOpen(p); },
    /* v16.13: 대표 메뉴·메뉴명 검색 검증용 */
    menusOf: function(p){ var r = effectiveMenus(p); return {items: r.items, edited: r.edited, by: r.by, at: r.at}; },
    matchedMenu: function(p){ return matchedMenu(p); },
    hayOf: function(p){ return hay(p); },
    lateOpenIds: function(){ return PLACES.filter(isLateOpen).map(function(p){ return p.id; }); },
    prevStatusOf: function(p){ return prevStatusOf(p); },
    desktop: function(){ return {desktop: isDesktop(), side: S.side, panelW: panelWidthPx(), padding: map ? map.getPadding() : null}; },
    zoomInfo: function(){ var zi = $('#zoomIn'), zo = $('#zoomOut'); return {zoom: map ? map.getZoom() : null, min: map ? map.getMinZoom() : null, max: map ? map.getMaxZoom() : null, inDisabled: !!(zi && zi.disabled), outDisabled: !!(zo && zo.disabled), scrollZoom: !!(map && map.scrollZoom && map.scrollZoom.isEnabled())}; },
    dragPanEnabled: function(){ return !!(map && map.dragPan && map.dragPan.isEnabled()); },
    /* v16.1: 랜덤 후보(3.0 미만 제외) 검증용 — 현재 필터·반경 반영, id 목록만 반환 */
    randomCandidates: function(excludeId){ return randomCandidates(excludeId).map(function(p){ return p.id; }); },
    /* v16: 반경 원 레이어·점선 링 축척·랜덤 룰렛 상태(검증용) */
    radiusInfo: function(){
      var ids = ['radius-500-fill','radius-300-fill','radius-500-line','radius-300-line'];
      var out = {dist: S.f.dist, bbox: radiusBBox, layers: [], order: [], paint: {}};
      if (map) {
        var style = map.getStyle();
        out.order = (style.layers || []).map(function(l){ return l.id; });
        ids.forEach(function(id){
          if (map.getLayer(id)) {
            out.layers.push(id);
            var isLine = id.indexOf('line') >= 0;
            out.paint[id] = {color: map.getPaintProperty(id, isLine ? 'line-color' : 'fill-color'), opacity: map.getPaintProperty(id, isLine ? 'line-opacity' : 'fill-opacity')};
            if (isLine) { out.paint[id].width = map.getPaintProperty(id, 'line-width'); out.paint[id].dash = map.getPaintProperty(id, 'line-dasharray'); }
            out.paint[id].vis = map.getLayoutProperty(id, 'visibility') || 'visible';
          }
        });
      }
      return out;
    },
    ringScale: function(){
      var k = campusRingScale();
      var r = pinRingEl ? pinRingEl.getBoundingClientRect() : null;
      return {zoom: map ? map.getZoom() : null, scale: k, screenRadiusPx: 42 * k, ringBoxPx: r ? Math.round(r.width) : 0};
    },
    roulette: function(){ return {active: ROU.active, winner: ROU.winner, hops: ROU.hops.slice(), log: ROU.log.slice(), startedAt: ROU.startedAt, endedAt: ROU.endedAt}; }
  };

  /* ---------- v16.5: 데스크톱 지도 확대·축소 버튼 (모바일은 CSS로 숨김) ---------- */
  function syncZoomButtons(){
    var zi = $('#zoomIn'), zo = $('#zoomOut');
    if (!map || !zi || !zo) return;
    var z = map.getZoom();
    var inOff = z >= 17.99, outOff = z <= 14.21;
    zi.disabled = inOff; zo.disabled = outOff;
    zi.setAttribute('aria-disabled', inOff ? 'true' : 'false');
    zo.setAttribute('aria-disabled', outOff ? 'true' : 'false');
  }
  function zoomStep(delta){
    if (!map) return;
    var z = map.getZoom();
    if (delta > 0 && z >= 17.99) return;
    if (delta < 0 && z <= 14.21) return;
    var opts = {duration: prefersReducedMotion() ? 0 : 200};
    if (delta > 0) map.zoomIn(opts); else map.zoomOut(opts);
  }
  (function wireZoomButtons(){
    var zi = $('#zoomIn'), zo = $('#zoomOut');
    if (zi) zi.addEventListener('click', function(e){ e.stopPropagation(); cancelRoulette(); zoomStep(1); });
    if (zo) zo.addEventListener('click', function(e){ e.stopPropagation(); cancelRoulette(); zoomStep(-1); });
  })();

  /* ---------- 데스크톱 분할 패널 컨트롤 ---------- */
  var btnHideListEl = $('#btnHideList'), btnShowListEl = $('#btnShowList'), shBackEl = $('#shBack');
  if (btnHideListEl) btnHideListEl.addEventListener('click', function(){ if (isDesktop()) setSide('hidden'); });
  if (btnShowListEl) btnShowListEl.addEventListener('click', function(){ if (isDesktop()) setSide('list'); });
  if (shBackEl) shBackEl.addEventListener('click', backToListDesktop);
  var mqDesktop = window.matchMedia ? window.matchMedia(DESKTOP_MQ) : null;
  if (mqDesktop) {
    if (mqDesktop.addEventListener) mqDesktop.addEventListener('change', onDesktopChange);
    else if (mqDesktop.addListener) mqDesktop.addListener(onDesktopChange);
  }

  /* ---------- 모바일: 상단 필터 스트립 가로 스와이프 중 지도 드래그 잠금 ----------
     손가락이 스트립에서 아래 지도(#map)로 흘러내려도 MapLibre dragPan 이 따라 움직이지 않게 한다.
     · touch-action: pan-x(CSS) 로 가로 스크롤만 허용
     · window touchend/touchcancel 에서 손가락이 모두 떨어지면 반드시 dragPan.enable() 로 복원 */
  var stripTouch = {active: false, dragOff: false};
  function stripLockOn(e){
    if (isDesktop()) return;
    var t = e.target;
    if (!t || !t.closest || !t.closest('.filterstrip, .hdr')) return;
    stripTouch.active = true;
    if (map && map.dragPan && map.dragPan.isEnabled()) {
      map.dragPan.disable();
      stripTouch.dragOff = true;
    }
  }
  function stripLockOff(e){
    if (!stripTouch.active) return;
    if (e && e.touches && e.touches.length > 0) return;     /* 아직 다른 손가락이 닿아 있음 */
    stripTouch.active = false;
    if (stripTouch.dragOff && map && map.dragPan) {
      map.dragPan.enable();
      stripTouch.dragOff = false;
    }
  }
  document.addEventListener('touchstart', stripLockOn, {passive: true});
  /* v16: 지도를 직접 만짐/누르면(핀 포함) 진행 중 랜덤 룰렛을 즉시 정리하고 정상 동작으로 넘긴다 */
  mapEl.addEventListener('touchstart', function(e){ cancelRoulette(); }, {passive: true});
  mapEl.addEventListener('mousedown', function(){ cancelRoulette(); }, {passive: true});
  var filterStripEl = $('#filterStrip');
  if (filterStripEl) filterStripEl.addEventListener('touchmove', function(e){
    if (stripTouch.active) e.stopPropagation();             /* 스트립 터치의 이동은 지도로 전파하지 않는다(기본 가로 스크롤은 그대로) */
  }, {passive: true});
  window.addEventListener('touchend', stripLockOff, {passive: true});
  window.addEventListener('touchcancel', stripLockOff, {passive: true});

  /* ---------- 핀치 줌 가드 (v14.1 → v16.7 개정) ----------
     · 모바일: iOS Safari는 viewport 의 user-scalable=no 를 무시하므로, 두 손가락 핀치가 시작될 때 iOS가 보내는
       비표준 gesturestart/gesturechange 만 preventDefault 해서 페이지 줌을 막는다.
       MapLibre 지도 핀치줌은 touchstart/touchmove(캔버스 컨테이너)로 동작하므로 gesture* 차단과 무관하다.
       → touchmove 를 document 에서 막지 않는다(맵 핀치·드래그가 죽는다).
     · v16.7: 노트북·데스크톱(>=900px)에서 Mac Safari 트랙패드 핀치(gesturestart/change/end)를 더 이상 막지 않고
       e.scale 변화를 지도 줌으로 직접 연결한다(원래 v14.1 가드가 preventDefault 만 해서 핀치 확대/축소가 안 됐다).
       · 지도(#map) 위에서 시작한 제스처만 줌을 바꾼다(헤더·패널 위 핀치는 페이지 보호만)
       · e.scale(시작=1 기준 배율) → zoom = 시작줌 + log2(scale), 클램프 14.2~18, 커서 지점(around)고정
       · preventDefault 는 계속 해서 브라우저 페이지 줌은 막는다
     · Chrome/Firefox 트랙패드 핀치는 ctrlKey+wheel → MapLibre scrollZoom 이 처리(건드리지 않음)
     · 멀티터치(핀치)가 끝난 직후 핀에서 올라오는 합성 click 으로 상세가 열리지 않게 시각을 기록한다. */
  var pinMultiTouch = false, pinMultiTouchEndAt = 0;
  var pinchGesture = {active: false, startZoom: 16, origin: null};
  function gestureOriginLngLat(e){
    if (!map || e == null || e.clientX == null || e.clientY == null) return null;
    var r = mapEl.getBoundingClientRect();
    var x = e.clientX - r.left, y = e.clientY - r.top;
    if (x < 0 || y < 0 || x > r.width || y > r.height) return null;
    return map.unproject([x, y]);
  }
  function gestureOnMap(e){
    var t = e && e.target;
    return !!(t && t.closest && t.closest('#map'));
  }
  document.addEventListener('gesturestart', function(e){
    if (e.cancelable) e.preventDefault();
    if (!isDesktop()) return;
    if (!map || !gestureOnMap(e)) { pinchGesture.active = false; return; }
    cancelRoulette();
    pinchGesture.active = true;
    pinchGesture.startZoom = map.getZoom();
    pinchGesture.origin = gestureOriginLngLat(e);
  }, {passive: false});
  document.addEventListener('gesturechange', function(e){
    if (e.cancelable) e.preventDefault();
    if (!isDesktop() || !pinchGesture.active || !map) return;
    var sc = Number(e.scale);
    if (!(sc > 0) || !isFinite(sc)) return;
    var z = pinchGesture.startZoom + Math.log(Math.max(0.01, sc)) / Math.LN2;
    z = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), z));
    var opts = {zoom: z, duration: 0, essential: true};
    if (pinchGesture.origin) opts.around = pinchGesture.origin;
    map.easeTo(opts);
  }, {passive: false});
  document.addEventListener('gestureend', function(e){
    if (e.cancelable) e.preventDefault();
    pinchGesture.active = false;
    pinchGesture.origin = null;
  }, {passive: false});
  document.addEventListener('touchstart', function(e){
    if (e.touches && e.touches.length >= 2) pinMultiTouch = true;
  }, {passive: true});
  window.addEventListener('touchend', function(e){
    if (pinMultiTouch && (!e.touches || e.touches.length === 0)) { pinMultiTouch = false; pinMultiTouchEndAt = Date.now(); }
  }, {passive: true});
  window.addEventListener('touchcancel', function(){
    if (pinMultiTouch) { pinMultiTouch = false; pinMultiTouchEndAt = Date.now(); }
  }, {passive: true});

  trackEvent('page_view', null, {});
  start();
})();
