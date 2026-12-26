(function(){
  'use strict';
  /* =====================================================================
     새싹 금천 식권 지도 v2 — 실데이터(/api/load) 연결판
     · 매장·상태·거리·좌표: GET /api/load (Neon 실 DB, 765곳)
     · 판정 저장: POST /api/verify (g 비플식권 성공 / r 결제 거절) · 되돌리기 /api/verify/undo
     · 대표 메뉴·영업시간: assets/real_info_25.json (가까운 25곳, 2026.12 확인) — 그 외/미확인은 '미등록'/'확인 전'
     ===================================================================== */
  var $ = function(s){ return document.querySelector(s); };
  var $$ = function(s){ return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var fmt = function(n){ return Number(n).toLocaleString('ko-KR'); };
  var esc = function(s){ return String(s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); };

  /* 상태 5단계: 🟢 비플식권 성공 · 🔵 제로페이 최근 결제 · 🟡 가맹점 등록 · 🔴 결제 거절 · ⚪ 문 닫음(제보) */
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
  var IMG_DIR = 'images/categories/';
  var POLL_MS = 15000;
  var NICK_KEY = 'sesac_meal_nick';      /* 실서비스(main)와 같은 닉네임 키 — v2는 읽기만 한다 */
  var UID_KEY = 'smm_anon_id';           /* 익명 기기 키 — 첫 저장 때 1회 생성, X-User 로 전송 */
  var MYRATE_KEY = 'smm_my_ratings';     /* 이 기기에서 남긴 내 별점 {매장id: 점수} */
  var MYREV_KEY = 'smm_my_review_ids';   /* 이 기기에서 남긴 내 후기 id 목록 */

  var mapEl = document.getElementById('map');
  var appEl = document.getElementById('app');
  /* 데스크톱(>= 900px)에서는 부팅 전부터 우측 목록 패널을 열린 상태로 그려 둔다(부트 오버레이 아래) */
  if (window.matchMedia && window.matchMedia('(min-width: 900px)').matches) appEl.classList.add('side-open');

  var CAMPUS = null, CATS = [], PLACES = [], BYID = new Map();
  var REAL_INFO = null;                  /* assets/real_info_25.json — 실 DB merchant_id 키, 정적 조회 맵 */
  var gpsMarkerObj = null, gpsEl = null, hotEl = null, hotMarkerObj = null, hotRingId = null;
  var map = null, booted = false, lastZoomBucket = null, dataSeq = 0;

  var S = {
    f: {dist:500, cat:null, q:'', qRaw:''},     /* 기본 반경 500m (점심 1시간 기준) */
    show: {g:true, b:true, y:false, r:false, c:true},   /* 기본 노출: 🟢·🔵·⚪(문 닫음) */
    sort: 'dist',
    sel: null, hot: null, peek: false, side: 'list',
    gps: null, v: null, writing: false,
    myRating: {}, myReviewIds: {}, writingRating: false, writingReview: false, deletingReview: false,
    hoursEditing: false
  };
  loadMyRating();
  loadMyReviewIds();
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

  function shortName(name){
    var s = String(name || '').replace(/\(.*?\)/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s) s = String(name || '');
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
  function bandBottom(){ return isDesktop() ? mapEl.clientHeight - 16 : (appEl.classList.contains('sheet-open') ? mapEl.clientHeight - 14 : peekTopPx() - 6); }
  function bandCenterY(){ return (bandTop() + bandBottom()) / 2; }
  function syncChrome(){
    var ar = appRect();
    var hb = $('.hdr').getBoundingClientRect().bottom - ar.top;
    var ph = $('#peek').getBoundingClientRect().height;
    document.documentElement.style.setProperty('--hdr-b', Math.round(hb) + 'px');
    document.documentElement.style.setProperty('--peek-h', Math.round(ph) + 'px');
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
  }
  function setSide(next){
    if (!isDesktop()) return;
    setSideClasses(next);
    setMapPadding(true);
  }
  function fitDetailDesktop(p){
    if (!map || !isDesktop() || !p) return;
    var o = originLatLng();
    var sw = [Math.min(o[1], p.lon), Math.min(o[0], p.lat)];
    var ne = [Math.max(o[1], p.lon), Math.max(o[0], p.lat)];
    var want = desktopPad(), cur = map.getPadding();
    var extra = {
      top: Math.max(0, want.top - cur.top), bottom: Math.max(0, want.bottom - cur.bottom),
      left: Math.max(0, want.left - cur.left), right: Math.max(0, want.right - cur.right)
    };
    var cam = map.cameraForBounds([sw, ne], {padding: extra, maxZoom: 17});
    var dur = prefersReducedMotion() ? 0 : 500;
    if (cam) map.easeTo({center: cam.center, zoom: cam.zoom, padding: want, duration: dur, easing: SIDE_EASE, essential: true});
    else map.easeTo({center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 16), padding: want, duration: dur, easing: SIDE_EASE, essential: true});
  }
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
    if (!map) return;
    if (isDesktop()) {
      var inDetail = S.sel != null;
      $('#sheet').classList.remove('open');
      $('#scrim').classList.remove('open');
      appEl.classList.remove('sheet-open', 'peek-open');
      S.peek = false;
      setSideClasses(inDetail ? 'detail' : 'list');
      setMapPadding(false);
      if (inDetail) fitDetailDesktop(BYID.get(S.sel));
      else centerOnCampus(16);
    } else {
      appEl.classList.remove('side-open', 'side-detail', 'side-hidden');
      S.side = 'list';
      map.setPadding({top: 0, bottom: 0, left: 0, right: 0}, {duration: 0});
      if (S.sel != null) {
        var p = BYID.get(S.sel);
        if (p) {
          renderSheet(p);
          setPeek(false);
          $('#sheet').classList.add('open');
          $('#scrim').classList.add('open');
          appEl.classList.add('sheet-open');
        }
      } else {
        applyPeekState(S.peek, false);
        centerOnCampus(16);
      }
    }
  }

  /* ---------- data (/api/load) ---------- */
  function applyLoad(d){
    if (!d || !d.m || !d.campus) return false;
    if (d.v != null) S.v = String(d.v);
    CAMPUS = d.campus;
    if (d.cats && d.cats.length) CATS = d.cats;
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
      next.push({
        id: pid, name: String(a[1] == null ? '' : a[1]), short: shortName(a[1]),
        cat: catName, cshort: CAT_SHORT[catName] || catName, catKey: CATKEY[catName] || 'default',
        addr: a[2] ? String(a[2]) : '', dist: dist, status: st, base: ST[a[7]] ? String(a[7]) : st,
        phone: a[6] ? String(a[6]) : '', lat: lat, lon: lon,
        rt: rt, rc: (isFinite(rc) && rc > 0) ? rc : 0, rv: rv,
        /* 사용자가 수정한 영업시간(dyn.hr) — 없으면 정적 real_info_25의 영업시간을 쓴다 */
        hrs: (dy && dy.hr) ? String(dy.hr) : '', hb: (dy && dy.hb) ? String(dy.hb) : '', ha: (dy && dy.ha) ? String(dy.ha) : ''
      });
    }
    next.sort(function(x, y){ return x.dist - y.dist || x.id - y.id; });
    PLACES = next;
    BYID = new Map(PLACES.map(function(p){ return [p.id, p]; }));
    window.__mealPlaces = PLACES;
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
      scrollZoom: false,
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
    // v4: 라벨 배치·충돌 회피는 네이티브 symbol 레이어가 GPU에서 처리한다(줌/팬마다 JS 재배치 없음)
    map.on('moveend', function(){ zoomClass(); });
    map.on('zoom', function(){ zoomClass(); });
    map.on('zoomend', function(){ zoomClass(); });
    map.on('idle', function(){ window.__mapIdle = true; window.__mapIdleSeq += 1; });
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
    if (map.getLayer('campus-label')) map.setLayoutProperty('campus-label', 'visibility', out ? 'none' : 'visible');
  }

  /* ---------- 네이티브 GeoJSON 레이어(v4): 점(circle) + 라벨(symbol) ----------
     · 모든 활성 매장 점은 항상 렌더(충돌로 사라지지 않음) — circle 레이어는 절대 숨지 않는다
     · 라벨은 같은 GeoJSON 포인트에 바인딩된 symbol 레이어 → 점과 라벨이 구조적으로 분리될 수 없다
     · v6: 네이티브 충돌 회피 + 4방향 자동 회피(text-allow-overlap:false, text-ignore-placement:false, text-padding:0,
       text-optional:true, text-variable-anchor:['top','bottom','left','right'], text-radial-offset:0.55, text-max-width:7.5,
       text-justify:'auto') — GPU가 아래→위→왼쪽→오른쪽 순으로 자리를 찾고, 4방향 모두 겹치면 그 라벨만 숨긴다(겹치는 글자 0)
     · symbol-sort-key 는 작을수록 배치 우선: 랜덤 강조(-1000) → 선택(-500) → 🟢 → 🔵 → 🟡 → 🔴 (등급 안에서 별점 있는 매장 먼저, 그다음 가까운 순)
     · v11: 별점 있는 매장(ratingCount>0)은 둘째 줄 카테고리 옆에 `한식 · ★ 5.0` 처럼 딥 앰버로 바로 표시
     · '외 N곳' 클러스터·HTML 마커·실측 충돌회피는 v4에서 전부 제거 */
  var STORE_SRC = 'stores-src', CAMPUS_SRC = 'campus-src';
  /* v10 Cool Gray 지도: 저채도 매트 점 + 짙은 먹색 계열 매장명(상태별 고유 색은 점이 맡고 글자는 또렷하게) */
  var SUB_INK = '#5D6470';
  /* v11 별점 라벨: 차분한 딥 앰버(원색 금지) — 카테고리 회색(SUB_INK)과 이어 붙는다 */
  var RATING_INK = '#A16207';
  function dotColorExpr(){
    return ['match', ['get', 'status'],
      'g', 'rgba(72,121,96,0.82)', 'b', 'rgba(64,98,140,0.80)',
      'y', 'rgba(160,128,66,0.80)', 'r', 'rgba(150,72,68,0.80)',
      'c', 'rgba(107,114,128,0.75)', 'rgba(64,98,140,0.80)'];
  }
  function inkColorExpr(){
    return ['match', ['get', 'status'],
      'g', '#264D3B', 'b', '#264166',
      'y', '#5A4628', 'r', '#6E2C2C', 'c', '#4B5563', '#1F242B'];
  }
  function isFlag(v){ return ['==', ['get', v], 1]; }
  /* v10: 줌 비례 크기 — 최소 줌 z14.2 에서는 기존 크기 그대로, 확대할수록(z16 → z17 → z18) 커진다.
     MapLibre 4.7.1 실측 확인: ['interpolate',['linear'],['zoom'], z, ['case', feature…], …] 허용(스타일 오류 0) */
  function zoomRamp(a, b, c, d){
    return ['interpolate', ['linear'], ['zoom'], 14.2, a, 16, b, 17, c, 18, d];
  }

  /* v6: MapLibre symbol-sort-key 는 작을수록 먼저 배치된다(우선권).
     랜덤 강조(-1000) → 선택(-500) → 🟢 0~90 → 🔵 100~190 → 🟡 200~290 → 🔴 300~390
     · v11: 같은 등급 안에서는 별점 있는 매장(ratingCount>0) 먼저 → 그 안에서 가까운 순
       별점 있음 = 등급 + 거리(m)*0.08 (0~40), 별점 없음 = 등급 + 50 + 거리(m)*0.08 (50~90)
     거리 항은 최대 40(500m)이라 등급 경계(100 간격)를 절대 넘지 않는다 */
  function rankOf(p){
    if (p.id === S.hot) return -1000;                     /* 랜덤 뽑기 강조 핀 최우선 */
    if (p.id === S.sel) return -500;                      /* 탭해서 선택한 매장 차순위 */
    var st = STATUS_RANK[p.status] == null ? 9 : STATUS_RANK[p.status];
    var rated = ratingCount(p) > 0;
    var d = Math.min(distOf(p), 500) * 0.08;              /* 0~40 */
    return st * 100 + (rated ? 0 : 50) + d;               /* 🟢 검증 → 🔵 제로페이 → 🟡 가맹점 → 🔴 거절, 등급 안은 별점 우선 → 가까운 순 */
  }
  function storesGeoJSON(){
    var feats = [];
    PLACES.forEach(function(p){
      if (!pass(p)) return;
      var rc = ratingCount(p);
      var rated = rc > 0;
      feats.push({
        type: 'Feature',
        id: p.id,
        geometry: {type: 'Point', coordinates: [p.lon, p.lat]},
        properties: {
          id: p.id, name: p.short, catShort: p.cshort, status: p.status,
          /* v11 별점 라벨 — /api/load dyn.rt=[평균, 인원] 기반. 별점 없으면 빈 문자열(기존과 동일) */
          ratingAvg: rated ? Math.round(ratingAvg(p) * 10) / 10 : 0,
          ratingCount: rc,
          ratingText: rated ? '★ ' + fmtAvg(ratingAvg(p)) : '',
          ratingSep: (rated && p.cshort) ? ' · ' : '',
          rank: rankOf(p),
          hot: p.id === S.hot ? 1 : 0,
          sel: p.id === S.sel ? 1 : 0
        }
      });
    });
    return {type: 'FeatureCollection', features: feats};
  }

  function addMapLayers(){
    if (!map.getSource(STORE_SRC)) {
      map.addSource(STORE_SRC, {type: 'geojson', data: storesGeoJSON()});
    }
    if (!map.getSource(CAMPUS_SRC)) {
      map.addSource(CAMPUS_SRC, {type: 'geojson', data: {type: 'FeatureCollection', features: CAMPUS ? [{
        type: 'Feature', id: 0, properties: {name: campusShort(CAMPUS.name)},
        geometry: {type: 'Point', coordinates: [CAMPUS.lon, CAMPUS.lat]}
      }] : []}});
    }
    if (!map.getLayer('campus-dot')) {
      map.addLayer({id: 'campus-dot', type: 'circle', source: CAMPUS_SRC,
        paint: {'circle-radius': zoomRamp(5.5, 6.0, 6.5, 7.0), 'circle-color': '#111111',
                'circle-stroke-width': zoomRamp(2.2, 2.4, 2.6, 2.8), 'circle-stroke-color': '#FFFFFF'}});
    }
    if (!map.getLayer('stores-hit')) {
      /* 탭 영역 확대용 투명 원(점 4.5px는 손끝에 작다) — 화면에는 안 보임(circle-opacity 0) */
      map.addLayer({id: 'stores-hit', type: 'circle', source: STORE_SRC,
        paint: {'circle-radius': 15, 'circle-color': '#000000', 'circle-opacity': 0, 'circle-stroke-width': 0}});
    }
    if (!map.getLayer('stores-dots')) {
      map.addLayer({id: 'stores-dots', type: 'circle', source: STORE_SRC,
        paint: {
          'circle-radius': zoomRamp(
            ['case', isFlag('hot'), 6.5, isFlag('sel'), 5.5, 4.5],
            ['case', isFlag('hot'), 7.2, isFlag('sel'), 6.1, 5.0],
            ['case', isFlag('hot'), 7.8, isFlag('sel'), 6.6, 5.4],
            ['case', isFlag('hot'), 8.4, isFlag('sel'), 7.1, 5.8]),
          'circle-color': dotColorExpr(),
          'circle-stroke-width': zoomRamp(
            ['case', isFlag('hot'), 2.2, isFlag('sel'), 2.0, 1.5],
            ['case', isFlag('hot'), 2.4, isFlag('sel'), 2.1, 1.6],
            ['case', isFlag('hot'), 2.5, isFlag('sel'), 2.2, 1.7],
            ['case', isFlag('hot'), 2.6, isFlag('sel'), 2.3, 1.8]),
          'circle-stroke-color': ['case', isFlag('hot'), 'rgba(255,255,255,0.96)', 'rgba(255,255,255,0.92)'],
          'circle-pitch-alignment': 'map'
        }});
    }
    if (!map.getLayer('stores-labels')) {
      map.addLayer({id: 'stores-labels', type: 'symbol', source: STORE_SRC,
        layout: {
          'symbol-sort-key': ['get', 'rank'],
          'symbol-placement': 'point',
          /* v11: 둘째 줄 = 카테고리(회색) + (별점 있을 때만) ` · `(회색) + `★ 5.0`(딥 앰버).
             별점 없는 매장은 ratingSep·ratingText 가 '' 라 기존과 완전히 같은 두 줄(매장명/카테고리)로 그린다.
             카테고리가 비어 있으면 ratingSep 도 '' → `★ 5.0` 단독 표시 */
          'text-field': ['format',
            ['get', 'name'], {'font-scale': 1, 'text-font': ['literal', ['Noto Sans Bold']]},
            '\n', {},
            ['get', 'catShort'], {'font-scale': 0.86, 'text-font': ['literal', ['Noto Sans Regular']], 'text-color': SUB_INK},
            ['get', 'ratingSep'], {'font-scale': 0.86, 'text-font': ['literal', ['Noto Sans Regular']], 'text-color': SUB_INK},
            ['get', 'ratingText'], {'font-scale': 0.86, 'text-font': ['literal', ['Noto Sans Bold']], 'text-color': RATING_INK}],
          'text-font': ['Noto Sans Regular'],
          /* v10 줌 비례 매장명: z14.2 11.5 → z16 13 → z17 14.5 → z18 16px (hot/sel 은 그 위 상대 크기 유지, 카테고리 보조 0.86배 비례) */
          'text-size': zoomRamp(
            ['case', isFlag('hot'), 13, isFlag('sel'), 12.6, 11.5],
            ['case', isFlag('hot'), 14.7, isFlag('sel'), 14.2, 13],
            ['case', isFlag('hot'), 16.4, isFlag('sel'), 15.8, 14.5],
            ['case', isFlag('hot'), 18.1, isFlag('sel'), 17.5, 16]),
          'text-line-height': zoomRamp(1.12, 1.12, 1.13, 1.14),
          'text-letter-spacing': -0.02,
          /* 글자만 커지고 덩어리지 않도록 절대 줄폭(~86~91px)·점 간격을 미세 조정 */
          'text-max-width': zoomRamp(7.5, 6.7, 6.2, 5.7),
          'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
          'text-radial-offset': zoomRamp(0.55, 0.52, 0.49, 0.46),
          'text-justify': 'auto',
          'text-allow-overlap': false,
          'text-ignore-placement': false,
          'text-optional': true,
          'text-padding': 0,
          'text-rotation-alignment': 'viewport',
          'text-pitch-alignment': 'viewport'
        },
        paint: {
          'text-color': inkColorExpr(),
          'text-halo-color': 'rgba(255,255,255,0.96)',
          'text-halo-width': zoomRamp(
            ['case', isFlag('hot'), 2.8, isFlag('sel'), 2.5, 2.2],
            ['case', isFlag('hot'), 3.0, isFlag('sel'), 2.7, 2.4],
            ['case', isFlag('hot'), 3.2, isFlag('sel'), 2.9, 2.6],
            ['case', isFlag('hot'), 3.4, isFlag('sel'), 3.1, 2.8]),
          'text-halo-blur': 0
        }});
    }
    if (!map.getLayer('campus-label')) {
      map.addLayer({id: 'campus-label', type: 'symbol', source: CAMPUS_SRC,
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Bold'],
          'text-size': zoomRamp(10.5, 11, 12, 13),
          'text-letter-spacing': -0.01,
          'text-anchor': 'left',
          'text-offset': [0.65, 0],
          'text-allow-overlap': true,
          'text-ignore-placement': false,
          'text-padding': 0,
          'text-rotation-alignment': 'viewport',
          'text-pitch-alignment': 'viewport'
        },
        paint: {
          'text-color': 'rgba(17,17,17,0.72)',
          'text-halo-color': '#FFFFFF',
          'text-halo-width': 2.2,
          'text-halo-blur': 0
        }});
    }
    bindStoreEvents();
  }

  function bindStoreEvents(){
    var hitLayers = ['stores-hit', 'stores-dots', 'stores-labels'];
    hitLayers.forEach(function(lid){
      if (!map.getLayer(lid)) return;
      map.on('click', lid, onStoreClick);
      map.on('mouseenter', lid, function(){ map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', lid, function(e){
        /* 레이어 3개가 겹쳐 있어 하나를 벗어나도 다른 레이어 위면 포인터 유지 */
        if (!map.queryRenderedFeatures(e.point, {layers: hitLayers}).length) map.getCanvas().style.cursor = '';
      });
    });
  }
  function onStoreClick(e){
    var f = e.features && e.features[0];
    if (!f) return;
    var id = Number(f.properties && f.properties.id);
    if (!id) return;
    if (S.sel === id && S.hot == null) return;      /* 같은 매장 재탭: 시트 유지 */
    openSheet(id);
  }

  /* 랜덤 당첨 1곳만: 가벼운 HTML 발광 링(점·라벨 자체는 네이티브 레이어가 그린다) */
  function showHotRing(p){
    hideHotRing();
    if (!p) return;
    hotEl = document.createElement('div');
    hotEl.className = 'hotring ' + p.status;
    hotEl.style.width = '0'; hotEl.style.height = '0'; hotEl.style.overflow = 'visible';
    hotEl.innerHTML = '<span class="hg"></span><span class="hp"></span>';
    hotMarkerObj = new maplibregl.Marker({element: hotEl, anchor: 'center'}).setLngLat([p.lon, p.lat]).addTo(map);
    hotRingId = p.id;
  }
  function hideHotRing(){
    if (hotMarkerObj) { hotMarkerObj.remove(); hotMarkerObj = null; }
    hotEl = null; hotRingId = null;
  }

  function syncPins(){
    if (!map || !map.getSource(STORE_SRC)) return;
    var fc = storesGeoJSON();
    map.getSource(STORE_SRC).setData(fc);
    dataSeq += 1;
    window.__layoutCount = dataSeq;
    window.__layoutZoom = map.getZoom();
    window.__layoutCenter = map.getCenter().toArray();
    var ids = [], names = [];
    for (var i = 0; i < fc.features.length; i++) { ids.push(fc.features[i].properties.id); names.push(fc.features[i].properties.name); }
    window.__mealLayout = {zoom: map.getZoom(), active: fc.features.length, ids: ids, names: names, sel: S.sel, hot: S.hot};
  }

  /* ---------- filters / counts ---------- */
  function hay(p){ return (p.name + ' ' + p.addr + ' ' + p.cat).toLowerCase(); }
  function baseOk(p){
    if (distOf(p) > S.f.dist) return false;                 // 활성 반경(300m/500m) 안의 매장만
    if (S.f.cat && p.cat !== S.f.cat) return false;
    if (S.f.q && hay(p).indexOf(S.f.q) < 0) return false;
    return true;
  }
  function pass(p){ return !!S.show[p.status] && baseOk(p); }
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
    if (S.hot != null) {
      var hp = BYID.get(S.hot);
      if (!hp || !pass(hp)) { S.hot = null; hideHotRing(); if (S.sel == null) clearRoute(); }
    }
    updateStatCounts();
    renderPeek();
    syncPins();                 // GeoJSON 소스 setData 한 번으로 점·라벨 즉시 갱신(GPU)
  }

  function refreshPins(){ syncPins(); }

  /* ---------- peek list ---------- */
  function rowHtml(p){
    var distTxt = (S.gps ? '내 위치 ' : '약 ') + distOf(p) + 'm';
    var sep = '<span class="sep">·</span>';
    var meta = '<span>' + esc(p.cat) + '</span>' + sep + '<span>' + esc(distTxt) + '</span>' + sep +
               '<span>도보 ' + walkOf(p) + '분</span>';
    var rcN = ratingCount(p), rvN = reviewCount(p), rate = '';
    if (rcN > 0 && rvN > 0) rate = '★ ' + fmtAvg(ratingAvg(p)) + ' · 후기 ' + rvN;
    else if (rcN > 0) rate = '★ ' + fmtAvg(ratingAvg(p));
    else if (rvN > 0) rate = '후기 ' + rvN;
    return '<div class="row ' + p.status + (p.id === S.hot ? ' hot' : '') + '" data-id="' + p.id + '">' +
      '<div class="mline1">' +
        '<span class="mname rn">' + esc(p.name) + '</span>' +
        '<span class="rstat ' + p.status + '">' + ST[p.status].short + '</span>' +
      '</div>' +
      '<div class="msub rmeta">' +
        '<span class="mmeta">' + meta + '</span>' +
        (rate ? '<span class="mrate">' + esc(rate) + '</span>' : '') +
        '<button class="maplink rgo" data-map="' + p.id + '" type="button" aria-label="' + esc(p.name) + ' 지도에서 보기">' +
          '<svg class="glyph" aria-hidden="true"><use href="#glyph-map-pin"></use></svg>지도' +
        '</button>' +
      '</div>' +
    '</div>';
  }
  function capText(n){
    var parts = [];
    if (S.f.cat) parts.push(CAT_SHORT[S.f.cat] || S.f.cat);
    if (S.f.qRaw) parts.push("'" + S.f.qRaw + "' 검색");
    if (!parts.length) parts.push('전체');
    parts.push(n + '곳');
    return parts.join(' · ');
  }
  function syncPeekSize(){
    var first = peekListEl.querySelector('.row') || peekListEl.querySelector('.empty');
    var rh = first ? Math.ceil(first.getBoundingClientRect().height) : 0;
    if (rh) { S.rowH = rh; peekListEl.style.setProperty('--row-h', rh + 'px'); }
    if (!peekDrag.active) {
      var target = Math.round(S.peek ? expandedPeekH() : collapsedPeekH()) + 'px';
      if (peekEl.style.height !== target) peekEl.style.height = target;
    }
    syncChrome();
  }
  function renderPeek(){
    var list = listedPlaces();
    for (var n = 0; n < 2; n++) {
      $('#capText').textContent = capText(list.length);
      $('#peekList').innerHTML = list.length
        ? list.map(rowHtml).join('')
        : '<div class="empty">조건에 맞는 곳이 없어요.<br>상태 칩이나 반경(300m·500m)을 넓혀보세요.</div>';
      syncPeekSize();
      var again = listedPlaces();
      var same = again.length === list.length && again.every(function(p, i){ return p.id === list[i].id; });
      if (same) break;
      list = again;
    }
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
    if (isDesktop()) {
      /* 데스크톱에는 하단 드로어가 없다 — 모바일 드로어 클래스·인라인 높이를 남기지 않는다 */
      S.peek = false;
      peekEl.classList.remove('expanded', 'snapping', 'dragging');
      appEl.classList.remove('peek-open');
      return;
    }
    S.peek = !!expanded;
    peekEl.classList.toggle('expanded', !!expanded);
    appEl.classList.toggle('peek-open', !!expanded);
    setPeekHeight(expanded ? expandedPeekH() : collapsedPeekH(), animate);
  }
  function setPeek(open){ applyPeekState(open, true); }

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
    setTimeout(function(){ if (map) map.resize(); }, 60);
  });

  $('#peekList').addEventListener('click', function(e){
    var go = e.target.closest('.rgo');
    var row = e.target.closest('.row');
    if (go) { e.stopPropagation(); focusListed(Number(go.dataset.map), true); return; }
    if (row) focusListed(Number(row.dataset.id), false);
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
    $$('#catRow .tbtn').forEach(function(b){
      var on = (S.f.cat === (b.dataset.cat || null));
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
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
  $('#peekCtl').addEventListener('click', function(e){
    var b = e.target.closest('.tbtn');
    if (!b) return;
    if (b.dataset.sort) {
      if (S.sort === b.dataset.sort) return;
      S.sort = b.dataset.sort;
      renderTabs();
      renderPeek();
      toast(S.sort === 'rating' ? '별점 높은 순으로 정렬했어요' : '가까운 순으로 정렬했어요');
    } else if (b.dataset.dist) {
      S.f.dist = Number(b.dataset.dist);
      renderTabs();
      applyFilters();
    }
  });
  $('#catRow').addEventListener('click', function(e){
    var b = e.target.closest('.tbtn');
    if (!b) return;
    S.f.cat = b.dataset.cat || null;
    renderTabs();
    applyFilters();
  });
  $('#statRow').addEventListener('click', function(e){
    var b = e.target.closest('.chip');
    if (!b) return;
    S.show[b.dataset.st] = !S.show[b.dataset.st];
    renderTabs();
    applyFilters();
  });
  var qEl = $('#q');
  qEl.addEventListener('input', function(){
    S.f.qRaw = qEl.value.trim();
    S.f.q = S.f.qRaw.toLowerCase();
    applyFilters();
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
     v10: 영업시간은 매장명 아래 한 줄 메타에 컴팩트로 합치고, 경고·브레이크·라스트오더 배지와
          복수 시간대 상세·안내 노트만 그 아래에 작게 보존한다. ---------- */
  function realInfoOf(p){
    return (REAL_INFO && REAL_INFO.stores) ? REAL_INFO.stores[String(p.id)] : null;
  }
  /* '매일 10:00~24:00' → '10:00~24:00' · '24시간 영업 …' → '24시간 영업' · '월~금 10:00~22:40 · 토·일 14:10~22:00' → '10:00~22:40' */
  function compactHours(h){
    if (!h) return '';
    var s = String(h).trim();
    if (/^24시간/.test(s)) return '24시간 영업';
    var m = s.match(/(\d{1,2}:\d{2})\s*~\s*(익일\s*)?(\d{1,2}:\d{2})/);
    if (m) return m[1] + '~' + (m[2] ? '익일 ' : '') + m[3];
    return s.length > 12 ? s.slice(0, 11) + '…' : s;
  }
  /* 영업시간: 사용자가 수정한 DB 값(p.hrs)이 있으면 그것이 우선, 없으면 가까운 25곳 정적 정보(real_info_25) */
  function effectiveHours(p){
    if (p.hrs) return { text: p.hrs, edited: true };
    var info = realInfoOf(p);
    if (info && info.hoursVerified && info.hours) return { text: String(info.hours), edited: false };
    return { text: '', edited: false };
  }
  function shortDateTime(iso){
    var t = Date.parse(iso);
    if (!t) return '';
    var dt = new Date(t);
    return (dt.getMonth() + 1) + '/' + dt.getDate() + ' ' + ('0' + dt.getHours()).slice(-2) + ':' + ('0' + dt.getMinutes()).slice(-2);
  }
  function renderRealInfo(p){
    var info = realInfoOf(p);
    var hrs = effectiveHours(p);
    var menuEl = $('#shMenu'), menuNoteEl = $('#shMenuNote');
    var metaHrsEl = $('#shMetaHours'), metaDotEl = $('#shDotHrs');
    var pillsEl = $('#shHoursPills'), noteEl = $('#shHoursNote');
    var hrsValEl = $('#shHoursVal'), hrsTagEl = $('#shHoursTag'), hrsEditEl = $('#shHoursEditBtn');
    var hrsFormEl = $('#shHoursForm'), hrsInputEl = $('#shHoursInput');
    if (info && info.menuVerified && info.menu && info.menu.length) {
      menuEl.innerHTML = info.menu.map(function(m){
        return '<div class="mrow"><span class="mnm">' + esc(m[0]) + '</span><span class="mpr">' + esc(fmt(m[1])) + '원</span></div>';
      }).join('');
    } else {
      menuEl.innerHTML = '<div class="mrow"><span class="unreg">미등록</span></div>';
    }
    if (info && info.menuNote) {
      menuNoteEl.textContent = info.menuNote;
      menuNoteEl.classList.toggle('stale', !!info.menuStale);
      menuNoteEl.hidden = false;
    } else {
      menuNoteEl.hidden = true; menuNoteEl.textContent = '';
    }
    var ch = hrs.text ? compactHours(hrs.text) : '';
    metaHrsEl.textContent = ch;
    metaHrsEl.hidden = !ch;
    metaDotEl.hidden = !ch;
    /* 휴무·브레이크·라스트오더 경고 배지는 정적 조사(real_info_25)에만 있다 — 사용자가 영업시간을 고쳤으면 그 값이 우선이라 숨긴다 */
    var pills = [];
    if (info && !hrs.edited) {
      if (info.warn) pills.push({t: info.warn, c: 'warn'});
      if (info.closed) pills.push({t: info.closed + ' 휴무', c: 'warn'});
      if (info.breakTime) pills.push({t: '브레이크 ' + info.breakTime, c: ''});
      if (info.lastOrder) pills.push({t: '라스트오더 ' + info.lastOrder, c: ''});
    }
    pillsEl.innerHTML = pills.map(function(x){
      return '<span class="hpill' + (x.c ? ' ' + x.c : '') + '">' + esc(x.t) + '</span>';
    }).join('');
    pillsEl.hidden = !pills.length;
    /* 영업시간 줄 — 지금 쓰이는 영업시간 전체(없으면 미등록) + 수정 버튼 */
    hrsValEl.textContent = hrs.text || '미등록';
    hrsValEl.classList.toggle('none', !hrs.text);
    hrsTagEl.hidden = !hrs.edited;
    hrsTagEl.title = hrs.edited ? ((p.hb ? p.hb + ' · ' : '') + (p.ha ? shortDateTime(p.ha) : '') + ' 수정').trim() : '';
    hrsFormEl.hidden = !S.hoursEditing;
    hrsEditEl.hidden = !!S.hoursEditing;
    if (!S.hoursEditing) hrsInputEl.value = '';
    if (info && info.note) { noteEl.textContent = info.note; noteEl.hidden = false; }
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
  function renderSheet(p){
    var st = ST[p.status];
    var d = distOf(p), w = walkOf(p);
    var img = $('#shImg');
    var src = IMG_DIR + (p.catKey || 'default') + '.jpg';
    if (img.getAttribute('data-src') !== src) {
      img.setAttribute('data-src', src);
      img.src = src;
    }
    img.alt = p.cat + ' 대표 이미지 (카테고리 예시)';
    $('#shHeroCat').textContent = p.cat;
    var rcN = ratingCount(p);
    var starEl = $('#shHeroStar');
    if (rcN > 0) {
      starEl.textContent = '★ ' + fmtAvg(ratingAvg(p)) + ' (' + rcN + ')';
      starEl.hidden = false;
    } else {
      starEl.hidden = true;
    }
    $('#shName').textContent = p.name;
    var stEl = $('#shStTxt');
    stEl.className = 'mstat ' + st.cls;
    stEl.textContent = st.label;
    $('#shMetaTxt').textContent = (S.gps ? '내 위치 약 ' : '약 ') + d + 'm(' + w + '분)';
    var nav = $('#shNaver');
    nav.href = naverUrl(p);
    nav.title = originText();
    renderRealInfo(p);
    renderRating(p);
    renderReviews(p);
    $$('.vb').forEach(function(b){ b.classList.toggle('on', b.dataset.v === p.status); });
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
  function renderRating(p){
    var mine = S.myRating[String(p.id)] || 0;
    $$('#shStars .star').forEach(function(b){
      var sc = Number(b.dataset.score);
      b.classList.toggle('on', sc <= mine);
      b.setAttribute('aria-pressed', sc === mine ? 'true' : 'false');
      b.disabled = !!S.writingRating;
    });
    $('#shStars').classList.toggle('busy', !!S.writingRating);
  }
  function reviewRowHtml(r){
    var nick = String(r[0] == null ? '' : r[0]);
    var mine = !!(r[3] != null && S.myReviewIds[String(r[3])]);
    var mark = mine ? '<span class="mymark">내 후기</span>' : '';
    var del = mine ? '<span class="revsep">·</span><button class="revdel" type="button" data-rid="' + esc(r[3]) + '" aria-label="내 후기 삭제">삭제</button>' : '';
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
  }
  function submitRating(mid, score){
    if (S.writingRating) return;
    var p = BYID.get(mid);
    if (!p) return;
    S.writingRating = true;
    renderRating(p);
    postJson('api/rating', {merchant_id: mid, score: score, nickname: '익명'}).then(function(j){
      S.writingRating = false;
      saveMyRating(mid, j.score || score);
      if (j.load) applyLoad(j.load);
      var pp = BYID.get(mid);
      if (pp && S.sel === mid) renderRating(pp);
      toast('★ ' + (j.score || score) + '점을 남겼어요');
    }).catch(function(e){
      S.writingRating = false;
      var pp = BYID.get(mid);
      if (pp && S.sel === mid) renderRating(pp);
      toast(e.message || '별점을 저장하지 못했어요');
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
    postJson('api/review', {merchant_id: mid, text: text, nickname: '익명'}).then(function(j){
      S.writingReview = false; btn.disabled = false;
      saveMyReviewId(j.review_id);
      if (j.load) applyLoad(j.load);
      var pp = BYID.get(mid);
      if (pp && S.sel === mid) {
        renderSheet(pp);
        $('#shRevInput').value = '';
        var box = $('#shRevList'); if (box) box.scrollTop = 0;
      }
      toast('한 줄 후기를 남겼어요');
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
      if (j.load) applyLoad(j.load);
      var pp = BYID.get(p.id);
      if (pp && S.sel === p.id) renderSheet(pp);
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

  function openSheet(id){
    var p = BYID.get(id);
    if (!p) return;
    if (S.hot !== id) { S.hot = null; hideHotRing(); }      // 다른 핀을 직접 열면 랜덤 강조는 해제
    S.sel = id;
    hideToast();
    if (!isDesktop()) setPeek(false);
    resetCompose();
    renderSheet(p);
    drawRoute(p);
    refreshPins();
    if (isDesktop()) {
      /* 데스크톱: 같은 오른쪽 패널이 목록 ↔ 상세로 교체된다(숨김 상태였으면 상세 모드로 슬라이드 인) */
      setSideClasses('detail');
      requestAnimationFrame(function(){ fitDetailDesktop(p); });
      return;
    }
    $('#sheet').classList.add('open');
    $('#scrim').classList.add('open');
    appEl.classList.add('sheet-open');
    requestAnimationFrame(function(){
      var sheetH = $('#sheet').getBoundingClientRect().height;
      var o = originLatLng();
      // 출발점(내 위치 또는 캠퍼스 점)과 식당 핀이 시트 위 보이는 영역에 둘 다 들어오게 맞춘다
      var sw = [Math.min(o[1], p.lon), Math.min(o[0], p.lat)];
      var ne = [Math.max(o[1], p.lon), Math.max(o[0], p.lat)];
      map.fitBounds([sw, ne], {
        padding: {top: 36, bottom: Math.round(sheetH) + 42, left: 66, right: 92},
        maxZoom: 17,
        duration: 0.5,
        essential: true
      });
    });
  }

  function closeSheet(){
    var had = (S.sel != null || S.hot != null);
    $('#sheet').classList.remove('open');
    $('#scrim').classList.remove('open');
    appEl.classList.remove('sheet-open');
    S.sel = null; S.hot = null;
    hideHotRing();
    hideToast();
    clearRoute();
    resetCompose();
    refreshPins();
    renderPeek();
    // 카드를 닫으면 지도도 원래 보던 화면(캠퍼스 또는 내 위치 기준, z16)으로 되돌린다
    if (had) {
      if (S.gps) flyToGPSPoint(S.gps.lat, S.gps.lon, 16); else centerOnCampus(16);
    }
  }
  $('#shClose').addEventListener('click', function(){
    if (isDesktop()) { closeDetailDesktop(); return; }
    closeSheet();
  });
  $('#scrim').addEventListener('click', closeSheet);
  var shImgEl = $('#shImg');
  shImgEl.addEventListener('error', function(){
    if (shImgEl.getAttribute('data-fallback') === '1') return;
    shImgEl.setAttribute('data-fallback', '1');
    shImgEl.src = IMG_DIR + 'default.jpg';
  });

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
  function loadMyReviewIds(){
    try {
      var a = JSON.parse(localStorage.getItem(MYREV_KEY) || '[]');
      if (Array.isArray(a)) a.forEach(function(x){ var n = Number(x); if (Number.isInteger(n) && n > 0) S.myReviewIds[String(n)] = 1; });
    } catch (e) {}
  }
  function saveMyReviewId(id){
    var n = Number(id);
    if (!(Number.isInteger(n) && n > 0)) return;
    S.myReviewIds[String(n)] = 1;
    try {
      var a = JSON.parse(localStorage.getItem(MYREV_KEY) || '[]');
      if (!Array.isArray(a)) a = [];
      if (a.indexOf(n) < 0) a.push(n);
      localStorage.setItem(MYREV_KEY, JSON.stringify(a.slice(-200)));
    } catch (e) {}
  }
  function removeMyReviewId(id){
    var n = Number(id);
    delete S.myReviewIds[String(n)];
    try {
      var a = JSON.parse(localStorage.getItem(MYREV_KEY) || '[]');
      if (!Array.isArray(a)) a = [];
      a = a.filter(function(x){ return Number(x) !== n; });
      localStorage.setItem(MYREV_KEY, JSON.stringify(a));
    } catch (e) {}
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
      S.writing = true;
      var mid = p.id;
      postJson('api/verify', {merchant_id: mid, nickname: guestNick(), status: v}).then(function(j){
        S.writing = false;
        if (j.load) applyLoad(j.load);
        var pp = BYID.get(mid);
        if (pp) renderSheet(pp);
        var base = v === 'g' ? '비플식권 성공으로' : v === 'r' ? '결제 거절로' : '문 닫음으로';
        var msg = base + ' 기록했어요';
        if (!S.show[v]) msg = base + ' 기록 · 칩을 켜야 보여요';
        toast(msg + ' · 되돌리기', function(){
          postJson('api/verify/undo', {merchant_id: mid, nickname: guestNick(), log_id: j.log_id}).then(function(u){
            if (u.load) applyLoad(u.load);
            var q = BYID.get(mid);
            if (q) renderSheet(q);
            toast('되돌렸어요');
          }).catch(function(e){ toast(e.message || '되돌리지 못했어요'); });
        });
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
    return PLACES.filter(function(p){
      return p.cat !== '카페·제과' && p.cat !== '주점' && p.status !== 'r' && p.status !== 'c';
    });
  }
  function randomCandidates(excludeId){
    // 현재 반경(500m/300m)·상태 칩·카테고리·검색어 필터를 그대로 존중한다
    var cand = basePool().filter(pass);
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
    var h = peekEl ? peekEl.getBoundingClientRect().height : 0;
    return Math.round(h) || collapsedPeekH();
  }
  /* 매장 1곳을 지금 보이는 지도 영역(헤더·목록 위) 정중앙으로 — 랜덤 뽑기·목록 클릭 공용.
     모바일은 목록이 현재 접힘/40vh 펼침 상태 그대로라는 전제로 그 위 높이만큼 패딩을 뺀다 */
  function centerOnStore(p){
    if (isDesktop()) {
      /* 데스크톱: 현재 지도 패딩(우측 패널 + 상단 헤더) 안의 정중앙으로 */
      map.flyTo({
        center: [p.lon, p.lat],
        zoom: Math.max(map.getZoom(), 17),
        duration: prefersReducedMotion() ? 0 : 650,
        essential: true
      });
      return;
    }
    map.flyTo({
      center: [p.lon, p.lat],
      zoom: Math.max(map.getZoom(), 17),
      padding: {top: hdrBottomPx(), bottom: peekNowH() + 6, left: 0, right: 0},
      duration: prefersReducedMotion() ? 0 : 650,
      essential: true
    });
  }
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
  function highlightRandom(p){
    S.sel = null;
    if (isDesktop() && S.side === 'detail') setSideClasses('list');   /* 상세를 보던 중 뽑으면 패널은 목록으로 돌아간다 */
    S.hot = p.id;
    setPeek(false);
    clearRoute();                     // 랜덤 뽑기는 점선 경로를 그리지 않는다
    showHotRing(p);                   // 강조매장 1곳만 가벼운 HTML 발광 링
    refreshPins();
    markHotRow();
    centerOnStore(p);
    toast(p.short + ' · 탭해서 상세 보기', function(){ if (S.hot === p.id) openSheet(p.id); });
  }
  /* 목록에서 매장 탭: 상세를 열지 않고 랜덤 뽑기처럼 지도만 그 위치로 이동한다.
     · 목록(모바일 peek 드로어·노트북 우측 패널)은 접거나 닫지 않고 지금 상태 그대로 둔다
     · 같은 항목을 한 번 더 탭하거나 토스트·지도 핀을 탭하면 상세가 열린다 */
  function focusListed(id, force){
    var p = BYID.get(id);
    if (!p) return;
    if (!force && S.hot === id && S.sel == null) { openSheet(id); return; }   /* 같은 매장 다시 탭 → 상세 */
    S.sel = null;
    if (isDesktop() && S.side === 'detail') setSideClasses('list');
    S.hot = p.id;
    clearRoute();                     // 랜덤 뽑기와 같이 점선 경로는 그리지 않는다
    showHotRing(p);
    refreshPins();
    markHotRow();
    centerOnStore(p);
    toast(p.short + ' · 탭해서 상세 보기', function(){ if (S.hot === p.id) openSheet(p.id); });
  }
  $('#fabRandom').addEventListener('click', function(e){
    e.stopPropagation();
    var p = drawRandom(S.hot);
    if (p) highlightRandom(p);
    else toast('조건에 맞는 곳이 없어요 · 반경이나 상태 칩을 넓혀 보세요');
  });

  /* ---------- toast (탭 가능한 토스트 포함) ---------- */
  var toastTimer = null, toastAction = null;
  function hideToast(){
    var el = $('#toast');
    el.classList.remove('show', 'tappable');
    toastAction = null;
    clearTimeout(toastTimer);
  }
  function toast(msg, action){
    var el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    el.classList.toggle('tappable', !!action);
    toastAction = action || null;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function(){ el.classList.remove('show', 'tappable'); toastAction = null; }, action ? 4500 : 2200);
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
    map.addSource('route', {type:'geojson', data:{type:'Feature', properties:{color:'#111111'}, geometry:{type:'LineString', coordinates:[]}}});
    map.addLayer({id:'route-casing', type:'line', source:'route', layout:{'line-cap':'round','line-join':'round'}, paint:{'line-color':'#FFFFFF','line-width':5.5,'line-opacity':0.95}});
    map.addLayer({id:'route-dash-dark', type:'line', source:'route', layout:{'line-cap':'round','line-join':'round'}, paint:{'line-color':'#111111','line-width':2.2,'line-opacity':0.9,'line-dasharray':[1.4,2.2]}});
    map.addLayer({id:'route-dash-blue', type:'line', source:'route', layout:{'line-cap':'round','line-join':'round','visibility':'none'}, paint:{'line-color':'rgb(37,99,235)','line-width':2.2,'line-opacity':0.9,'line-dasharray':[1.4,2.2]}});

    addMapLayers();            // 네이티브 stores/campus 소스·레이어(점 circle + 라벨 symbol)
    renderTabs();
    updateStatCounts();
    applyFilters();            // peek 행을 먼저 채워 실제 peek 높이로 --peek-h 를 맞춘 뒤 지도 중심을 잡는다
    syncChrome();
    initSide();                // 데스크톱(>= 900px): 우측 목록 패널 + 지도 패딩 초기화
    centerOnCampus(16);
    zoomClass();
    window.__mealLoaded = true;
    hideBoot();
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function(){ syncChrome(); renderPeek(); });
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
    var infoP = fetch('assets/real_info_25.json', {cache: 'no-store'}).then(function(r){
      return r.ok ? r.json() : null;
    }).catch(function(){ return null; });
    Promise.all([styleP, dataP, infoP]).then(function(res){
      var style = res[0], d = res[1];
      REAL_INFO = res[2] || null;
      window.__mealReal = REAL_INFO;
      if (!d || !d.m || !d.campus) throw new Error('bad /api/load payload');
      applyLoad(d);
      initMap(style);
    }).catch(function(e){
      console.error('boot failed: ' + (e && e.message ? e.message : e));
      showBootError();
    });
  }

  window.__meal = {
    state: S,
    places: function(){ return PLACES; },
    map: function(){ return map; },
    byId: function(id){ return BYID.get(id); },
    storeSource: function(){ return map && map.getSource(STORE_SRC); },
    hotRing: function(){ return hotEl; },
    realInfo: function(){ return REAL_INFO; },
    visibleBandIds: function(){ return visiblePlaces().map(function(p){ return p.id; }); },
    desktop: function(){ return {desktop: isDesktop(), side: S.side, panelW: panelWidthPx(), padding: map ? map.getPadding() : null}; },
    dragPanEnabled: function(){ return !!(map && map.dragPan && map.dragPan.isEnabled()); }
  };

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
  var filterStripEl = $('#filterStrip');
  if (filterStripEl) filterStripEl.addEventListener('touchmove', function(e){
    if (stripTouch.active) e.stopPropagation();             /* 스트립 터치의 이동은 지도로 전파하지 않는다(기본 가로 스크롤은 그대로) */
  }, {passive: true});
  window.addEventListener('touchend', stripLockOff, {passive: true});
  window.addEventListener('touchcancel', stripLockOff, {passive: true});

  start();
})();
