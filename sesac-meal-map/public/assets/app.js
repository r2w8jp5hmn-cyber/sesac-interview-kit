(function(){
  'use strict';
  /* =====================================================================
     새싹 금천 식권 지도 v2 — 실데이터(/api/load) 연결판
     · 매장·상태·거리·좌표: GET /api/load (Neon 실 DB, 765곳)
     · 판정 저장: POST /api/verify (g 비플식권 성공 / r 결제 거절) · 되돌리기 /api/verify/undo
     · 대표 메뉴·영업시간은 아직 DB에 없어 '미등록'으로 표시 (샘플 값 없음)
     ===================================================================== */
  var $ = function(s){ return document.querySelector(s); };
  var $$ = function(s){ return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var fmt = function(n){ return Number(n).toLocaleString('ko-KR'); };
  var esc = function(s){ return String(s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); };

  /* 실서비스 상태 4단계: 🟢 비플식권 성공 · 🔵 제로페이 최근 결제 · 🟡 가맹점 등록 · 🔴 결제 거절 */
  var ST = {
    g: {t:'비플식권 성공', label:'비플식권', short:'성공', cls:'g'},
    b: {t:'제로페이 결제', label:'제로페이', short:'결제', cls:'b'},
    y: {t:'가맹점 등록', label:'가맹점', short:'등록', cls:'y'},
    r: {t:'결제 거절', label:'결제거절', short:'거절', cls:'r'}
  };
  var STATUS_RANK = {g:0, b:1, y:2, r:3};
  var CATKEY = {'한식':'korean','중식':'chinese','일식':'japanese','양식':'western','분식·간편식':'snack','치킨·피자':'chicken'};
  var CAT_SHORT = {'분식·간편식':'분식','치킨·피자':'치킨','카페·제과':'카페'};
  var IMG_DIR = 'images/categories/';
  var POLL_MS = 15000;
  var NICK_KEY = 'sesac_meal_nick';      /* 실서비스와 같은 닉네임 키 */

  var mapEl = document.getElementById('map');
  var appEl = document.getElementById('app');

  var CAMPUS = null, CATS = [], PLACES = [], BYID = new Map();
  var markerEls = {}, markerObjs = {}, campusEl = null, gpsMarkerObj = null, gpsEl = null;
  var map = null, booted = false, layoutRaf = null, lastZoomBucket = null;

  var S = {
    f: {dist:500, cat:null, q:'', qRaw:''},     /* 기본 반경 500m (점심 1시간 기준) */
    show: {g:true, b:true, y:false, r:false},   /* 실서비스 기본 노출: 🟢·🔵 */
    sort: 'dist',
    sel: null, hot: null, peek: false, cluster: null,
    gps: null, v: null, writing: false
  };
  window.__mealState = S;
  window.__mealPlaces = PLACES;

  function hav(lat1, lon1, lat2, lon2){
    var R = 6371000, p = Math.PI / 180;
    var x = Math.sin(p*(lat2-lat1)/2)*Math.sin(p*(lat2-lat1)/2) + Math.cos(p*lat1)*Math.cos(p*lat2)*Math.sin(p*(lon2-lon1)/2)*Math.sin(p*(lon2-lon1)/2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  function distOf(p){ return S.gps ? Math.round(hav(S.gps.lat, S.gps.lon, p.lat, p.lon)) : p.dist; }
  function walkOf(p){ return Math.max(1, Math.ceil(distOf(p) / 70)); }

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
  function bandBottom(){ return appEl.classList.contains('sheet-open') ? mapEl.clientHeight - 14 : peekTopPx() - 6; }
  function bandCenterY(){ return (bandTop() + bandBottom()) / 2; }
  function syncChrome(){
    var ar = appRect();
    var hb = $('.hdr').getBoundingClientRect().bottom - ar.top;
    var ph = $('#peek').getBoundingClientRect().height;
    document.documentElement.style.setProperty('--hdr-b', Math.round(hb) + 'px');
    document.documentElement.style.setProperty('--peek-h', Math.round(ph) + 'px');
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
      next.push({
        id: Number(a[0]), name: String(a[1] == null ? '' : a[1]), short: shortName(a[1]),
        cat: catName, cshort: CAT_SHORT[catName] || catName, catKey: CATKEY[catName] || 'default',
        addr: a[2] ? String(a[2]) : '', dist: dist, status: st, base: ST[a[7]] ? String(a[7]) : st,
        phone: a[6] ? String(a[6]) : '', lat: lat, lon: lon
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
      minZoom: 15,
      maxZoom: 17,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      scrollZoom: false,
      fadeDuration: 0,
      renderWorldCopies: false
    });
    window.__mealMap = map;
    window.__mapIdle = false;
    window.__mapIdleSeq = 0;
    window.__mealLoaded = false;
    map.touchZoomRotate.disableRotation();

    map.on('movestart', function(){ window.__mapIdle = false; });
    // 라벨 충돌·'외 N곳' 재계산은 오직 줌이 바뀔 때(0.25단계/줌 종료)만 — 일반 팬(move/moveend)에서는 절대 다시 배치하지 않는다
    map.on('moveend', function(){ zoomClass(); });
    map.on('zoom', function(){
      var b = Math.round(map.getZoom() * 4);
      if (b !== lastZoomBucket) { lastZoomBucket = b; zoomClass(); scheduleLayout(); }
    });
    map.on('zoomend', function(){
      lastZoomBucket = Math.round(map.getZoom() * 4);
      zoomClass();
      scheduleLayout();
    });
    map.on('idle', function(){ window.__mapIdle = true; window.__mapIdleSeq += 1; });
    map.on('error', function(e){ console.error('map error: ' + (e && e.error ? e.error.message : e)); });
    map.on('rotate', syncCompass);
    map.on('rotateend', syncCompass);
    map.on('load', boot);
  }

  function centerOnCampus(z){
    var p = lngLatToWorld(CAMPUS.lon, CAMPUS.lat, z);
    var W = mapEl.clientWidth, H = mapEl.clientHeight;
    var cx = p[0] - 14;                          // 동쪽 핀 여유: 캠퍼스가 중심보다 14px 동쪽
    var cy = p[1] + (H / 2 - bandCenterY());
    var c = worldToLngLat(cx, cy, z);
    map.jumpTo({center: [c[0], c[1]], zoom: z});
  }

  function pinHtml(p){
    var aria = p.name + ', ' + p.cat + ', ' + ST[p.status].t;
    return '<div class="lpin ' + p.status + '" data-id="' + p.id + '" role="button" aria-label="' + esc(aria) + '">' +
             '<span class="pdot" aria-hidden="true"></span>' +
             '<span class="ptxt">' +
               '<span class="nmrow"><span class="nm">' + esc(p.short) + '</span><span class="more"></span></span>' +
               '<span class="sub">' + esc(p.cshort) + '</span>' +
             '</span>' +
           '</div>' +
           '<div class="ldot ' + p.status + '" data-id="' + p.id + '" aria-hidden="true"></div>';
  }
  function sigOf(p){ return [p.status, p.short, p.cshort, p.name, p.cat].join('|'); }

  function addMarker(p){
    var el = document.createElement('div');
    el.className = 'pinwrap is-off';
    el.style.width = '0'; el.style.height = '0'; el.style.overflow = 'visible';
    el.innerHTML = pinHtml(p);
    el.dataset.sig = sigOf(p);
    el.addEventListener('click', function(e){ e.stopPropagation(); pinTap(p.id); });
    var mk = new maplibregl.Marker({element: el, anchor: 'center'}).setLngLat([p.lon, p.lat]).addTo(map);
    markerEls[p.id] = el;
    markerObjs[p.id] = mk;
  }
  function addMarkers(){
    PLACES.forEach(function(p){ addMarker(p); });
    campusEl = document.createElement('div');
    campusEl.className = 'campuswrap';
    campusEl.style.width = '0'; campusEl.style.height = '0'; campusEl.style.overflow = 'visible';
    campusEl.style.zIndex = '900';
    campusEl.innerHTML = '<div class="campus"><span class="cd"></span><span class="cl">' + esc(campusShort(CAMPUS.name)) + '</span></div>';
    new maplibregl.Marker({element: campusEl, anchor: 'center'}).setLngLat([CAMPUS.lon, CAMPUS.lat]).addTo(map);
  }
  function syncMarkers(){
    var seen = {};
    PLACES.forEach(function(p){
      seen[p.id] = true;
      var el = markerEls[p.id];
      if (!el) { addMarker(p); return; }
      if (el.dataset.sig !== sigOf(p)) {
        el.innerHTML = pinHtml(p);
        el.dataset.sig = sigOf(p);
      }
      var mk = markerObjs[p.id];
      if (mk) {
        var ll = mk.getLngLat();
        if (Math.abs(ll.lat - p.lat) > 1e-7 || Math.abs(ll.lng - p.lon) > 1e-7) mk.setLngLat([p.lon, p.lat]);
      }
    });
    Object.keys(markerEls).forEach(function(id){
      if (!seen[id]) {
        if (markerObjs[id]) { markerObjs[id].remove(); delete markerObjs[id]; }
        delete markerEls[id];
      }
    });
  }

  function zoomClass(){
    appEl.classList.toggle('zoomout', map.getZoom() <= 15.5);
  }

  /* ---------- 색 라벨 핀: 실측 + 겹침 자동 회피 ---------- */
  var SIZES = {};
  var DOT_BOX = 14;

  function measurePins(){
    var touched = [];
    PLACES.forEach(function(p){
      var el = markerEls[p.id];
      if (!el) return;
      var pill = el.querySelector('.lpin');
      var more = pill ? pill.querySelector('.more') : null;
      var t = {id: p.id, el: el, pill: pill, more: more,
               off: el.classList.contains('is-off'),
               wasDisp: el.style.display,
               wasCls: pill ? pill.className : null,
               wasMore: more ? more.textContent : null};
      touched.push(t);
      if (pill) pill.className = 'lpin ' + p.status;   // scale(1.12) 등 강조 상태를 뺀 원래 크기로 실측
      if (more) more.textContent = '';                 // '외 N곳' 접미사도 빼고 기본 라벨 폭만 측정
      if (t.wasDisp === 'none' || t.off) {
        el.style.setProperty('display', 'block', 'important');
        el.classList.remove('is-off');
      }
    });
    touched.forEach(function(t){
      if (!t.pill) return;
      var txt = t.pill.querySelector('.ptxt');   // 앵커(점) 기준으로 글자 블록만 따로 실측
      if (!txt) return;
      var r = txt.getBoundingClientRect();
      var w = Math.ceil(r.width), h = Math.ceil(r.height);
      if (w > 0 && h > 0) SIZES[t.id] = {w:w, h:h};
    });
    touched.forEach(function(t){
      if (t.pill && t.wasCls != null) t.pill.className = t.wasCls;
      if (t.more && t.wasMore != null) t.more.textContent = t.wasMore;
      t.el.style.display = t.wasDisp;
      if (t.off) t.el.classList.add('is-off');
    });
  }

  function rectsHit(a, b){
    return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
  }
  function boxOf(el, mapR, pad){
    if (!el) return null;
    var cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return null;
    var r = el.getBoundingClientRect();
    if (r.width < 0.5 || r.height < 0.5) return null;
    if (r.right < mapR.left || r.left > mapR.right || r.bottom < mapR.top || r.top > mapR.bottom) return null;
    return {x1: r.left - mapR.left - pad, y1: r.top - mapR.top - pad, x2: r.right - mapR.left + pad, y2: r.bottom - mapR.top + pad};
  }
  function mapObstacles(mapR){
    var out = [];
    var push = function(el, pad){ var b = boxOf(el, mapR, pad); if (b) out.push(b); };
    push($('.hdr'), 0);
    push($('.osm'), 2);
    push($('#peek'), 0);
    push($('.campus .cl'), 3);
    push($('.campus .cd'), 2);
    push($('.mapctl'), 3);
    push($('.gpsdot'), 2);
    push($('.gpslabel'), 2);
    if (appEl.classList.contains('sheet-open')) push($('#sheet'), 0);
    return out;
  }

  function isPicked(p){ return p.id === S.sel || p.id === S.hot; }
  function pinCls(p){
    var extra = '';
    if (isPicked(p)) extra += ' sel';
    if (p.id === S.hot) extra += ' hot';
    return extra;
  }
  var nearestId = null;
  function computeNearest(){
    var best = null, bd = Infinity;
    for (var i = 0; i < PLACES.length; i++) {
      var p = PLACES[i];
      if (!pass(p)) continue;
      var d = distOf(p);
      if (d < bd) { bd = d; best = p.id; }
    }
    nearestId = best;
  }
  function pinRank(p){
    if (isPicked(p)) return -1;                           // 선택/랜덤 강조 핀은 항상 펼친 라벨
    if (p.id === nearestId) return -0.5;                  // 출발점에 가장 가까운 1곳(원미갈비 등)은 항상 상호 노출
    var st = STATUS_RANK[p.status] == null ? 9 : STATUS_RANK[p.status];
    return st * 10 + distOf(p) / 10000;                    // 🟢 검증 → 🔵 제로페이 → 🟡 가맹점 → 🔴 거절, 같은 등급이면 가까운 순
  }

  /* ---------- 점은 전부 그리고(생략 없음), 충돌 회피는 라벨만 + 흡수된 점은 대표 라벨에 '외 N곳'으로 묶는다 ---------- */
  var CLUSTERS = {};       // 대표 매장 id → {ids:[라벨이 접힌 주변 매장 id…]}
  var CLUSTER_R = 44;      // 대표 라벨 충돌 영역에서 흡수할 반경(px)
  var suffixCtx = null;
  function suffixText(n){ return '외 ' + n + '곳'; }
  function suffixWidthPx(n){
    if (!suffixCtx) {
      try {
        var cv = document.createElement('canvas');
        suffixCtx = cv.getContext('2d');
        suffixCtx.font = '500 9.5px ' + (getComputedStyle(document.body).fontFamily || 'sans-serif');
      } catch (e) { suffixCtx = null; }
    }
    var text = suffixText(n);
    var w = suffixCtx ? suffixCtx.measureText(text).width : (text.length * 5.4);
    return Math.ceil(w) + 4;   // .nmrow gap 3px + 여유 1px
  }
  function ptToBoxDist(pt, b){
    var dx = Math.max(b.x1 - pt.x, 0, pt.x - b.x2);
    var dy = Math.max(b.y1 - pt.y, 0, pt.y - b.y2);
    return Math.sqrt(dx * dx + dy * dy);
  }
  /* 앵커(pt) 기준 라벨 박스: 점 중심 pt 에서 위로 DOT_HALF, 아래로 LABEL_TOP+글자높이.
     모든 활성 매장은 'full'(라벨 펾침) 또는 'dot'(점만 — 절대 숨기지 않음) 중 하나다. */
  var DOT_HALF = 5.5;   /* 8px 점 + 1.5px 흰 테두리 반지름 */
  var LABEL_TOP = 8;    /* 점 중심에서 글자 블록 top 까지 */
  function placeLabels(items, W, obs, extraW){
    var placed = [], res = {}, boxById = {}, shiftX = {};
    items.forEach(function(it){
      var p = it.p, pt = it.pt;
      var sz = SIZES[p.id] || {w: 84, h: 30};    /* 글자 블록(ptxt) 실측 크기 */
      var isSel = isPicked(p);
      var scale = isSel ? 1.12 : 1;
      var tw = sz.w + (extraW[p.id] || 0);
      var th = sz.h;
      var halfW = Math.max(tw, DOT_HALF * 2) / 2;
      var gap = isSel ? 7 : 4;   /* 흰 테두리(halo) 여유까지 포함한 충돌 여백 */
      // 좌우 끝에 걸린 라벨은 글자 블록만 안쪽으로 밀어 넣는다 — 점(앵커)은 제자리(±0.1px) 고정
      var left = pt.x - halfW * scale, right = pt.x + halfW * scale;
      var sdx = 0;
      if (left < 2) sdx = 2 - left;
      else if (right > W - 2) sdx = (W - 2) - right;
      if (sdx) shiftX[p.id] = sdx;
      var pill = {
        x1: left + sdx - gap,
        y1: pt.y - DOT_HALF * scale - gap,
        x2: right + sdx + gap,
        y2: pt.y + (LABEL_TOP + th) * scale + gap
      };
      var ok = true;
      if (!isSel) for (var i = 0; i < obs.length; i++) { if (rectsHit(pill, obs[i])) { ok = false; break; } }
      if (ok) for (var j = 0; j < placed.length; j++) { if (rectsHit(pill, placed[j].box)) { ok = false; break; } }
      if (ok) {
        res[p.id] = 'full';
        placed.push({box: pill, id: p.id});
        boxById[p.id] = pill;
      } else {
        res[p.id] = 'dot';       // 라벨만 접힘 — 점은 언제나 제자리 그대로 그린다(절대 생략하지 않음)
      }
    });
    return {res: res, boxById: boxById, shiftX: shiftX};
  }
  function groupDots(items, passRes){
    var reps = [];
    items.forEach(function(it){ if (passRes.res[it.p.id] === 'full') reps.push(it); });
    var groups = {};
    items.forEach(function(it){
      if (passRes.res[it.p.id] !== 'dot') return;
      var best = null, bestD = CLUSTER_R + 0.001;
      for (var i = 0; i < reps.length; i++) {
        var b = passRes.boxById[reps[i].p.id];
        if (!b) continue;
        var d = ptToBoxDist(it.pt, b);
        if (d < bestD) { bestD = d; best = reps[i].p; }
      }
      if (best) (groups[best.id] = groups[best.id] || []).push(it.p.id);
    });
    return groups;
  }
  function sameExtra(a, b){
    var ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (var i = 0; i < ka.length; i++) if (a[ka[i]] !== b[ka[i]]) return false;
    return true;
  }

  function layoutPins(){
    var mapR = mapEl.getBoundingClientRect();
    var W = mapR.width, H = mapR.height;
    if (!W || !H) return;
    var z = map.getZoom();
    // 출발점 배지: 캠퍼스 라벨은 점 오른쪽 고정. 오른쪽 끝에 실제로 걸릴 때만 왼쪽으로 뒤집는다(장애물 계산 전에)
    if (campusEl && CAMPUS) {
      var cpt = map.project([CAMPUS.lon, CAMPUS.lat]);
      var cc = campusEl.querySelector('.campus');
      var cl = campusEl.querySelector('.cl');
      if (cc) {
        var clW = (cl && cl.offsetParent !== null) ? cl.getBoundingClientRect().width : 0;
        cc.classList.toggle('flip', !!clW && (cpt.x + 12 + clW > W - 4));
      }
    }
    if (gpsEl && S.gps) {
      var gpt = map.project([S.gps.lon, S.gps.lat]);
      gpsEl.classList.toggle('flip', gpt.x > W - 120);
    }
    var obs = mapObstacles(mapR);

    computeNearest();
    var items = [];
    PLACES.forEach(function(p){
      if (!pass(p)) return;
      var el = markerEls[p.id];
      if (!el || el.style.display === 'none') return;
      items.push({p:p, el:el, pt: map.project([p.lon, p.lat])});
    });
    items.sort(function(a, b){ return pinRank(a.p) - pinRank(b.p); });

    // 1차: 라벨 배치 → 라벨이 접힌 점을 대표 라벨에 묶고('외 N곳') → 늘어난 폭으로 재배치(수렴까지 최대 8회, 진동 시 최대폭 고정)
    var extraW = {};
    var passRes = placeLabels(items, W, obs, extraW);
    var groups = groupDots(items, passRes);
    var seenW = {}, converged = false;
    for (var iter = 0; iter < 8; iter++) {
      var nextW = {};
      Object.keys(groups).forEach(function(id){ var n = groups[id].length; if (n > 0) nextW[id] = suffixWidthPx(n); });
      if (sameExtra(nextW, extraW)) { converged = true; break; }
      var wsig = JSON.stringify(nextW);
      if (seenW[wsig]) {                       // 두 상태를 오가면 더 큰 폭으로 고정해 한 번만 더 배치
        var merged = {};
        Object.keys(nextW).forEach(function(id){ merged[id] = nextW[id]; });
        Object.keys(extraW).forEach(function(id){ merged[id] = Math.max(merged[id] || 0, extraW[id]); });
        extraW = merged;
        passRes = placeLabels(items, W, obs, extraW);
        groups = groupDots(items, passRes);
        break;                                  // 이후 안전 배치에서 표시 묶음 기준 폭을 max 로 반영
      }
      seenW[wsig] = true;
      extraW = nextW;
      passRes = placeLabels(items, W, obs, extraW);
      groups = groupDots(items, passRes);
    }
    // 수렴하지 못했으면 표시될 묶음 기준 폭을 max 로 반영해 한 번 더 배치하고, 그 배치의 묶음을 그대로 표시
    if (!converged) {
      var lastW = {};
      Object.keys(groups).forEach(function(id){ var n = groups[id].length; if (n > 0) lastW[id] = suffixWidthPx(n); });
      Object.keys(lastW).forEach(function(id){ extraW[id] = Math.max(extraW[id] || 0, lastW[id]); });
      passRes = placeLabels(items, W, obs, extraW);
      groups = groupDots(items, passRes);
    }
    CLUSTERS = {};
    Object.keys(groups).forEach(function(id){ CLUSTERS[id] = {ids: groups[id].slice()}; });

    var res = passRes.res, shiftX = passRes.shiftX;
    items.forEach(function(it){
      var p = it.p, el = it.el, mode = res[p.id];
      var full = mode === 'full';
      el.classList.toggle('is-full', full);
      el.classList.toggle('is-dot', mode === 'dot');
      el.classList.toggle('is-off', false);
      var pill = el.querySelector('.lpin'), dot = el.querySelector('.ldot');
      if (pill) {
        pill.className = 'lpin ' + p.status + pinCls(p);
        var ptxt = pill.querySelector('.ptxt');
        if (ptxt) ptxt.style.setProperty('--lx', (shiftX[p.id] || 0) + 'px');
        var more = pill.querySelector('.more');
        if (more) {
          var grp = CLUSTERS[p.id];
          var n = full && grp ? grp.ids.length : 0;
          more.textContent = n > 0 ? suffixText(n) : '';
        }
      }
      if (dot) dot.className = 'ldot ' + p.status + (isPicked(p) ? ' sel' : '');
      var base = full ? 2000 : 0;
      if (isPicked(p)) base += 5000;
      el.style.zIndex = base + Math.round(it.pt.y);
    });

    window.__layoutCount = (window.__layoutCount || 0) + 1;
    window.__layoutZoom = z;
    window.__layoutCenter = map.getCenter().toArray();

    var inViewIds = visiblePlaces().map(function(p){ return p.id; });
    var stats = {zoom: z, full: [], dot: [], viewFull: [], viewDot: [], hot: null, sel: null, clusters: {}};
    items.forEach(function(it){
      var m = res[it.p.id];
      if (m === 'full') stats.full.push(it.p.short);
      else if (m === 'dot') stats.dot.push(it.p.short);
      if (inViewIds.indexOf(it.p.id) >= 0) {
        if (m === 'full') stats.viewFull.push(it.p.short);
        else if (m === 'dot') stats.viewDot.push(it.p.short);
      }
      if (it.p.id === S.hot) stats.hot = {name: it.p.short, mode: m || 'off'};
      if (it.p.id === S.sel) stats.sel = {name: it.p.short, mode: m || 'off'};
    });
    Object.keys(CLUSTERS).forEach(function(id){
      var rp = BYID.get(Number(id));
      stats.clusters[id] = {name: rp ? rp.short : String(id), ids: CLUSTERS[id].ids.slice(),
        names: CLUSTERS[id].ids.map(function(i){ var q = BYID.get(i); return q ? q.name : String(i); })};
    });
    window.__mealLayout = stats;
  }

  function scheduleLayout(){
    if (layoutRaf) return;
    layoutRaf = requestAnimationFrame(function(){ layoutRaf = null; if (map) layoutPins(); });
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
    if (S.sort === 'reco') {
      var ra = STATUS_RANK[a.status] == null ? 9 : STATUS_RANK[a.status];
      var rb = STATUS_RANK[b.status] == null ? 9 : STATUS_RANK[b.status];
      if (ra !== rb) return ra - rb;
    }
    return distOf(a) - distOf(b);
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
  /* 목록 = 현재 반경(300m/500m)·상태 칩·카테고리·검색어에 맞는 매장 전체 (화면 밖 매장도 탭하면 지도가 그곳으로 이동)
     · '외 N곳' 클러스터를 탭한 동안에는 그 묶음(대표 + 흡수된 매장)만 모아 보여준다 */
  function listedPlaces(){
    var list = PLACES.filter(pass);
    if (S.cluster) {
      var ids = S.cluster.ids;
      var sub = list.filter(function(p){ return ids.indexOf(p.id) >= 0; });
      if (sub.length) list = sub;
      else S.cluster = null;      // 필터 변경으로 묶음이 전부 빠지면 클러스터 해제
    }
    return list.sort(sortCmp);
  }

  function applyFilters(){
    if (S.hot != null) {
      var hp = BYID.get(S.hot);
      if (!hp || !pass(hp)) { S.hot = null; if (S.sel == null) clearRoute(); refreshPins(); }
    }
    PLACES.forEach(function(p){
      var el = markerEls[p.id];
      if (!el) return;
      var on = pass(p);
      el.style.display = on ? '' : 'none';
      el.style.pointerEvents = on ? '' : 'none';
    });
    updateStatCounts();
    renderPeek();
    scheduleLayout();
  }

  function refreshPins(){
    PLACES.forEach(function(p){
      var el = markerEls[p.id];
      if (!el) return;
      var pill = el.querySelector('.lpin'), dot = el.querySelector('.ldot');
      if (pill) pill.className = 'lpin ' + p.status + pinCls(p);
      if (dot) dot.className = 'ldot ' + p.status + (isPicked(p) ? ' sel' : '');
    });
    scheduleLayout();
  }

  /* ---------- peek list ---------- */
  function rowHtml(p){
    var distTxt = (S.gps ? '내 위치 ' : '약 ') + distOf(p) + 'm';
    var sep = '<span class="sep">·</span>';
    var meta = '<span>' + esc(p.cat) + '</span>' + sep + '<span>' + esc(distTxt) + '</span>' + sep +
               '<span>도보 ' + walkOf(p) + '분</span>';
    return '<div class="row ' + p.status + '" data-id="' + p.id + '">' +
      '<div class="mline1">' +
        '<span class="mname rn">' + esc(p.name) + '</span>' +
        '<span class="rstat ' + p.status + '">' + ST[p.status].short + '</span>' +
      '</div>' +
      '<div class="msub rmeta">' +
        '<span class="mmeta">' + meta + '</span>' +
        '<button class="maplink rgo" data-map="' + p.id + '" type="button" aria-label="' + esc(p.name) + ' 지도에서 보기">' +
          '<svg class="glyph" aria-hidden="true"><use href="#glyph-map-pin"></use></svg>지도' +
        '</button>' +
      '</div>' +
    '</div>';
  }
  function capText(n){
    if (S.cluster) return n + '곳 모아보기';
    var parts = [];
    if (S.f.cat) parts.push(CAT_SHORT[S.f.cat] || S.f.cat);
    if (S.f.qRaw) parts.push("'" + S.f.qRaw + "' 검색");
    if (!parts.length) parts.push('전체');
    parts.push(n + '곳');
    return parts.join(' · ');
  }
  function syncClusterUI(){
    var on = !!S.cluster;
    appEl.classList.toggle('cluster-on', on);
    var chip = $('#clusterChip');
    if (!chip) return;
    chip.hidden = !on;
    if (on) $('#clusterChipTxt').textContent = S.cluster.short + ' 일대 ' + S.cluster.ids.length + '곳';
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
      syncClusterUI();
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
    syncClusterUI();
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
    S.peek = !!expanded;
    peekEl.classList.toggle('expanded', !!expanded);
    appEl.classList.toggle('peek-open', !!expanded);
    setPeekHeight(expanded ? expandedPeekH() : collapsedPeekH(), animate);
  }
  function setPeek(open){ applyPeekState(open, true); }

  function peekDragStart(e){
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
    if (peekDrag.active) return;
    applyPeekState(S.peek, false);
  });

  $('#peekList').addEventListener('click', function(e){
    var go = e.target.closest('.rgo');
    var row = e.target.closest('.row');
    if (go) { e.stopPropagation(); openSheet(Number(go.dataset.map)); return; }
    if (row) openSheet(Number(row.dataset.id));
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
    var c = {g:0, b:0, y:0, r:0};
    PLACES.forEach(function(p){ if (baseOk(p)) c[p.status] = (c[p.status] || 0) + 1; });
    $('#cntG').textContent = c.g;
    $('#cntB').textContent = c.b;
    $('#cntY').textContent = c.y;
    $('#cntR').textContent = c.r;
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
      scheduleLayout();
      toast(S.sort === 'reco' ? '성공 매장 먼저 보여드려요' : '가까운 순으로 정렬했어요');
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
    $('#shName').textContent = p.name;
    $('#shMetaTxt').textContent = (S.gps ? p.cat + ' · 내 위치에서 약 ' : p.cat + ' · 약 ') + d + 'm · 도보 ' + w + '분';
    var pill = $('#shStPill');
    pill.className = 'stp ' + st.cls;
    pill.textContent = st.t;
    var nav = $('#shNaver');
    nav.href = naverUrl(p);
    nav.title = originText();
  }
  function openSheet(id){
    var p = BYID.get(id);
    if (!p) return;
    if (S.hot !== id) S.hot = null;      // 다른 핀을 직접 열면 랜덤 강조는 해제
    if (S.cluster) { S.cluster = null; syncClusterUI(); }
    S.sel = id;
    hideToast();
    setPeek(false);
    renderSheet(p);
    drawRoute(p);
    $('#sheet').classList.add('open');
    $('#scrim').classList.add('open');
    appEl.classList.add('sheet-open');
    refreshPins();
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
      scheduleLayout();
    });
  }

  /* ---------- '외 N곳' 클러스터: 대표 핀 탭 → 40% 드로어에 그 묶음만 모아 보여주고, 칩 × 로 전체 목록 복귀 ---------- */
  function pinTap(id){
    var cl = CLUSTERS[id];
    if (cl && cl.ids && cl.ids.length) { openCluster(id); return; }
    openSheet(id);
  }
  function openCluster(repId){
    var cl = CLUSTERS[repId];
    var rep = BYID.get(repId);
    if (!cl || !rep) { openSheet(repId); return; }
    var ids = [repId].concat(cl.ids);
    S.cluster = {repId: repId, name: rep.name, short: rep.short, ids: ids};
    if (S.hot != null) S.hot = null;
    S.sel = null;
    hideToast();
    clearRoute();
    refreshPins();
    renderPeek();
    applyPeekState(true, true);      // 40% 드로어로 부드럽게 열고 그 묶음만 (대표 + 외 N곳)
  }
  function clearCluster(){
    if (!S.cluster) return;
    S.cluster = null;
    renderPeek();
    if (S.peek) applyPeekState(false, true);
    scheduleLayout();
  }
  $('#clusterChip').addEventListener('click', function(e){ e.stopPropagation(); clearCluster(); });
  function closeSheet(){
    var had = (S.sel != null || S.hot != null);
    $('#sheet').classList.remove('open');
    $('#scrim').classList.remove('open');
    appEl.classList.remove('sheet-open');
    S.sel = null; S.hot = null;
    hideToast();
    clearRoute();
    refreshPins();
    renderPeek();
    // 카드를 닫으면 지도도 원래 보던 화면(캠퍼스 또는 내 위치 기준, z16)으로 되돌린다
    if (had) {
      if (S.gps) flyToGPSPoint(S.gps.lat, S.gps.lon, 16); else centerOnCampus(16);
    }
  }
  $('#shClose').addEventListener('click', closeSheet);
  $('#scrim').addEventListener('click', closeSheet);
  var shImgEl = $('#shImg');
  shImgEl.addEventListener('error', function(){
    if (shImgEl.getAttribute('data-fallback') === '1') return;
    shImgEl.setAttribute('data-fallback', '1');
    shImgEl.src = IMG_DIR + 'default.jpg';
  });

  /* ---------- 판정 저장: POST /api/verify (g 성공 / r 거절) ---------- */
  function guestNick(){
    var n = '';
    try { n = localStorage.getItem(NICK_KEY) || ''; } catch (e) { n = ''; }
    n = n.replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!n) {
      n = '게스트-' + Math.random().toString(36).slice(2, 6);
      try { localStorage.setItem(NICK_KEY, n); } catch (e) {}
    }
    return n;
  }
  function postJson(path, body){
    return fetch(path, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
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
      var v = btn.dataset.v;
      if (v === 'closed') {
        // 실서비스 API에 '문 닫음' 상태가 아직 없어서 저장하지 않고 그대로 알려 준다
        toast('문 닫음 제보는 아직 저장되지 않아요 · 영업시간과 함께 준비 중이에요');
        return;
      }
      if (S.writing) return;
      S.writing = true;
      var mid = p.id;
      postJson('api/verify', {merchant_id: mid, nickname: guestNick(), status: v}).then(function(j){
        S.writing = false;
        if (j.load) applyLoad(j.load);
        var pp = BYID.get(mid);
        if (pp) renderSheet(pp);
        var msg = (v === 'g' ? '비플식권 성공으로 기록했어요' : '결제 거절로 기록했어요');
        if (!S.show[v]) msg = (v === 'g' ? '비플식권 성공으로 기록' : '결제 거절로 기록') + ' · 칩을 켜야 보여요';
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

  /* ---------- map controls: 나침반(실시간 방위 표시 + 탭하면 북쪽 정렬) ---------- */
  var compassDial = document.querySelector('#compassBtn .cdial');
  function syncCompass(){
    var b = map && map.getBearing ? map.getBearing() : 0;
    if (compassDial) compassDial.style.transform = 'rotate(' + (-b) + 'deg)';
  }
  $('#compassBtn').addEventListener('click', function(){
    if (map) map.easeTo({bearing: 0, pitch: 0, duration: 300});
  });

  /* ---------- GPS (내 위치 기준) ---------- */
  function flyToGPSPoint(lat, lon, z){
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
  $('#gpsBtn').addEventListener('click', function(){
    if (S.gps) { clearGPS(); return; }
    if (!navigator.geolocation) { toast('이 브라우저는 내 위치를 지원하지 않아요'); return; }
    toast('내 위치를 확인하는 중…');
    navigator.geolocation.getCurrentPosition(function(pos){
      activateGPS(pos.coords.latitude, pos.coords.longitude);
      toast('내 위치 기준으로 거리를 계산했어요');
    }, function(){
      toast('위치 권한이 없어 내 위치를 쓸 수 없어요');
    }, {enableHighAccuracy: true, timeout: 8000, maximumAge: 30000});
  });

  /* ---------- in-map random (탭 없이 지도 위에서 바로) ---------- */
  function basePool(){
    return PLACES.filter(function(p){
      return p.cat !== '카페·제과' && p.cat !== '주점' && p.status !== 'r';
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
  /* 🎲 당첨 매장을 헤더·목록 사이 보이는 지도 정중앙으로 (점선 경로 없음) */
  function centerOnRandom(p){
    map.flyTo({
      center: [p.lon, p.lat],
      zoom: Math.max(map.getZoom(), 17),
      padding: {top: hdrBottomPx(), bottom: collapsedPeekH() + 6, left: 0, right: 0},
      duration: 650,
      essential: true
    });
  }
  function clearHot(){
    if (S.hot == null) return;
    S.hot = null;
    if (S.sel == null) clearRoute();
    refreshPins();
  }
  function highlightRandom(p){
    S.sel = null;
    S.hot = p.id;
    setPeek(false);
    clearRoute();                     // 랜덤 뽑기는 점선 경로를 그리지 않는다
    refreshPins();
    scheduleLayout();
    centerOnRandom(p);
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

    addMarkers();
    renderTabs();
    updateStatCounts();
    applyFilters();            // peek 행을 먼저 채워 실제 peek 높이로 --peek-h 를 맞춘 뒤 지도 중심을 잡는다
    syncChrome();
    centerOnCampus(16);
    zoomClass();
    syncCompass();
    measurePins();
    scheduleLayout();
    window.__mealLoaded = true;
    hideBoot();
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function(){ syncChrome(); measurePins(); renderPeek(); scheduleLayout(); });
    }
  }

  function syncAfterLoad(){
    syncMarkers();
    renderTabs();
    applyFilters();
    if (S.hot != null) { var hp = BYID.get(S.hot); if (hp && pass(hp)) drawRoute(hp); }
    if (S.sel != null) {
      var sp = BYID.get(S.sel);
      if (sp) renderSheet(sp); else closeSheet();
    }
    measurePins();
    scheduleLayout();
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
    Promise.all([styleP, dataP]).then(function(res){
      var style = res[0], d = res[1];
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
    clusters: function(){ return CLUSTERS; },
    visibleBandIds: function(){ return visiblePlaces().map(function(p){ return p.id; }); }
  };

  start();
})();
