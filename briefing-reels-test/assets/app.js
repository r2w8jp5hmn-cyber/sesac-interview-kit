/* ─────────────────────────────────────────────────────────────
   브리핑 릴스 · app.js
   릴스형 세로 스와이프 · 카테고리 가로 스와이프 · 날짜 이어보기
   하이라이트/주석 · 별표 · 셔플 · 고속 스크러빙
   ───────────────────────────────────────────────────────────── */
'use strict';

(function () {
  /* ─────────────── 상수 ─────────────── */
  const CAT_ORDER = ['today', 'sentence', 'job-ax', 'news', 'trend', 'jobs', 'youth'];
  const COLORS = ['yellow', 'mint', 'pink'];
  const COLOR_NAME = { yellow: '노랑', mint: '민트', pink: '핑크' };
  const LS = {
    hl: 'br.v1.hl.',
    star: 'br.v1.star.',
    data: 'br.v1.data',
    coach: 'br.v1.coach',
    ui: 'br.v1.ui',
  };
  const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

  /* ─────────────── 상태 ─────────────── */
  const state = {
    days: [],
    source: '',
    reason: '',
    hasMore: false,
    loadingOlder: false,
    activeCat: 0,
    dateFilter: 'all',
    starredOnly: false,
    shuffle: false,
    seed: Math.floor(Math.random() * 1e6),
    lastColor: 'yellow',
    highlights: {},
    stars: {},
    cats: [],
    pos: {},
    blobs: {},
  };

  /* ─────────────── DOM ─────────────── */
  const $ = (id) => document.getElementById(id);
  const el = {
    app: $('app'),
    track: $('track'),
    hud: $('hud'),
    chips: $('chips'),
    src: $('src'),
    dateLabel: $('dateLabel'),
    savedCount: $('savedCount'),
    btnDate: $('btnDate'),
    btnStar: $('btnStar'),
    btnShuffle: $('btnShuffle'),
    btnSaved: $('btnSaved'),
    btnRefresh: $('btnRefresh'),
    scrub: $('scrub'),
    scrubTicks: $('scrubTicks'),
    scrubThumb: $('scrubThumb'),
    preview: $('preview'),
    toast: $('toast'),
    coach: $('coach'),
    sheetRoot: $('sheetRoot'),
    aurora: $('aurora'),
  };

  /* ─────────────── 유틸 ─────────────── */
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const pad = (n) => String(n).padStart(2, '0');

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[c]);
  }

  function shortDate(date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
    if (!m) return date || '';
    return `${+m[2]}.${+m[3]}`;
  }
  function dateLabel(date, withWeek) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
    if (!m) return date || '';
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    const base = `${+m[2]}월 ${+m[3]}일`;
    return withWeek ? `${base} ${WEEK[d.getUTCDay()]}요일` : base;
  }
  function todayISO() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function runsText(b) {
    return (b.runs || []).map((r) => r.t).join('');
  }
  function debounce(fn, ms) {
    let t;
    return function () {
      clearTimeout(t);
      const a = arguments;
      t = setTimeout(() => fn.apply(null, a), ms);
    };
  }

  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  let toastTimer;
  function toast(msg, ms = 1800) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), ms);
  }

  /* ─────────────── 저장소 ─────────────── */
  function lsGet(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }
  function lsSet(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {
      /* 용량 초과 등은 무시 */
    }
  }

  function loadStores() {
    state.highlights = {};
    state.stars = {};
    for (const day of state.days) {
      const pid = day.pageId;
      if (!pid) continue;
      state.highlights[pid] = lsGet(LS.hl + pid, []);
      state.stars[pid] = lsGet(LS.star + pid, []);
    }
  }
  function hlFor(pid) {
    return state.highlights[pid] || (state.highlights[pid] = []);
  }
  function starsFor(pid) {
    return state.stars[pid] || (state.stars[pid] = []);
  }
  function isStarred(pid, cardId) {
    return starsFor(pid).some((s) => s.cardId === cardId);
  }
  function totalHighlights() {
    return Object.values(state.highlights).reduce((n, a) => n + a.length, 0);
  }
  function totalStars() {
    return Object.values(state.stars).reduce((n, a) => n + a.length, 0);
  }

  /* ─────────────── API ─────────────── */
  async function api(path, opts = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeout || 15000);
    try {
      const res = await fetch(path, {
        ...opts,
        signal: ctrl.signal,
        headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
      });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch (e) {
        /* HTML(정적 호스팅 404 등) */
      }
      if (!res.ok || !json) throw new Error('HTTP ' + res.status);
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchBriefing(params = {}) {
    const qs = new URLSearchParams(params).toString();
    return api('/api/briefing' + (qs ? '?' + qs : ''), { timeout: 12000 });
  }

  const STATIC_HOST =
    location.protocol === 'file:' || /(^|\.)github\.io$/.test(location.hostname);

  async function loadSampleOrCache() {
    try {
      const res = await fetch('./data/sample-briefing.json', { cache: 'no-cache' });
      if (res.ok) return await res.json();
    } catch (e) {
      /* 무시 */
    }
    const cached = lsGet(LS.data, null);
    if (cached && cached.days) return cached;
    return null;
  }

  async function loadData({ refresh = false } = {}) {
    el.btnRefresh.classList.add('spin');
    let data = null;
    if (STATIC_HOST) {
      data = await loadSampleOrCache();
    } else {
      try {
        data = await fetchBriefing({ days: '7', ...(refresh ? { refresh: '1' } : {}) });
      } catch (e) {
        // API 가 없거나 실패 → 내장 샘플 / 마지막 캐시
        data = await loadSampleOrCache();
      }
    }
    el.btnRefresh.classList.remove('spin');

    if (!data || !data.days || !data.days.length) {
      el.src.textContent = '불러오기 실패';
      el.src.className = 'src warn';
      el.track.innerHTML =
        '<section class="pane"><div class="skeleton"><div class="sk-card"></div></div></section>';
      toast('브리핑을 불러오지 못했어요. ↻ 를 눌러 다시 시도해 주세요.', 3000);
      return;
    }

    state.source = data.source || (data.ok ? 'notion' : 'sample');
    state.reason = data.reason || '';
    state.hasMore = !!data.hasMore;
    state.days = dedupeDays(data.days || []).sort((a, b) => (a.date < b.date ? 1 : -1));
    lsSet(LS.data, { source: state.source, days: state.days, hasMore: state.hasMore, ts: Date.now() });
    loadStores();
    render();
    syncAnnotations();
  }

  function dedupeDays(days) {
    const seen = new Set();
    return days.filter((d) => {
      if (!d || !d.date || seen.has(d.date)) return false;
      seen.add(d.date);
      return true;
    });
  }

  async function loadOlder() {
    if (state.loadingOlder || !state.hasMore || state.days.length === 0) return;
    const oldest = state.days[state.days.length - 1].date;
    state.loadingOlder = true;
    const endCards = document.querySelectorAll('.reel-end');
    endCards.forEach((c) => c.classList.add('loading'));
    try {
      const data = await fetchBriefing({ before: oldest, days: '5' });
      if (!data || !data.days || !data.days.length) {
        state.hasMore = false;
        endCards.forEach((c) => c.classList.remove('loading'));
        return;
      }
      state.hasMore = !!data.hasMore;
      const fresh = dedupeDays(data.days).filter(
        (d) => !state.days.some((x) => x.date === d.date)
      );
      if (!fresh.length) {
        state.hasMore = false;
        endCards.forEach((c) => c.classList.remove('loading'));
        return;
      }
      state.days = state.days.concat(fresh);
      loadStores();
      appendDays(fresh);
      updateEndCards();
    } catch (e) {
      toast('이전 브리핑을 더 불러오지 못했어요', 2200);
    } finally {
      state.loadingOlder = false;
    }
  }

  /* ─────────────── 뷰 모델 ─────────────── */
  function buildCats() {
    const map = new Map();
    for (const day of state.days) {
      for (const c of day.categories || []) {
        let entry = map.get(c.id);
        if (!entry) {
          entry = {
            id: c.id,
            emoji: c.emoji,
            title: c.shortTitle || c.title,
            accent: c.accent,
            glow: c.glow,
            cards: [],
          };
          map.set(c.id, entry);
        }
        for (const card of c.cards || []) {
          entry.cards.push({
            ...card,
            id: day.date + '#' + c.id + '-' + card.id,
            baseId: c.id + '-' + card.id,
            date: day.date,
            weekday: day.weekday,
            pageId: day.pageId,
            pageUrl: day.pageUrl,
            catId: c.id,
            catTitle: entry.title,
            glow: entry.glow,
          });
        }
      }
    }

    let cats = Array.from(map.values());
    cats.sort((a, b) => {
      const ia = CAT_ORDER.indexOf(a.id);
      const ib = CAT_ORDER.indexOf(b.id);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });

    // 필터: 날짜 / 별표
    cats = cats.map((c) => {
      let cards = c.cards;
      if (state.dateFilter !== 'all') cards = cards.filter((x) => x.date === state.dateFilter);
      if (state.starredOnly) cards = cards.filter((x) => isStarred(x.pageId, x.id));
      return { ...c, cards };
    });

    // 셔플
    if (state.shuffle) {
      const rnd = mulberry32(state.seed);
      cats = cats.map((c) => {
        const arr = c.cards.slice();
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(rnd() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return { ...c, cards: arr };
      });
    }

    // 날짜 구분선 표시
    cats = cats.map((c) => {
      let prev = null;
      const cards = c.cards.map((card) => {
        const isDayStart = card.date !== prev;
        prev = card.date;
        return { ...card, isDayStart };
      });
      return { ...c, cards };
    });

    if (state.starredOnly || state.dateFilter !== 'all') {
      cats = cats.filter((c) => c.cards.length > 0);
    }
    return cats;
  }

  /* ─────────────── 렌더 ─────────────── */
  function render() {
    state.cats = buildCats();
    const keepCat = clamp(state.activeCat, 0, Math.max(0, state.cats.length - 1));
    state.activeCat = keepCat;

    el.track.innerHTML = '';
    state.cats.forEach((cat, i) => {
      el.track.appendChild(makePane(cat, i));
    });

    if (!state.cats.length) {
      el.track.appendChild(makeEmptyPane());
      state.activeCat = 0;
    }

    buildChips();
    updateHudLabels();
    syncGlow();
    measureHud();

    // 첫 카테고리로 이동 (스크롤 복원)
    const paneW = el.track.clientWidth;
    el.track.scrollTo({ left: state.activeCat * paneW, behavior: 'auto' });
    requestAnimationFrame(() => {
      activatePane(state.activeCat, { animate: false });
      restorePos();
      updateScrub();
    });
  }

  function makePane(cat, i) {
    const pane = document.createElement('section');
    pane.className = 'pane';
    pane.dataset.cat = cat.id;
    pane.dataset.index = String(i);
    const reel = document.createElement('div');
    reel.className = 'reel';
    reel.dataset.cat = cat.id;
    if (cat.glow) reel.style.setProperty('--glow', cat.glow);

    cat.cards.forEach((card, idx) => {
      reel.appendChild(makeCard(card, cat, idx));
    });

    const end = document.createElement('div');
    end.className = 'reel-end';
    end.innerHTML = '<div class="reel-end-card">여기까지 읽었어요</div>';
    reel.appendChild(end);

    reel.addEventListener(
      'scroll',
      () => {
        updateNextHint(reel);
      },
      { passive: true }
    );

    pane.appendChild(reel);
    observeCards(reel);
    observeEnd(reel);
    return pane;
  }

  function makeEmptyPane() {
    const pane = document.createElement('section');
    pane.className = 'pane';
    const reel = document.createElement('div');
    reel.className = 'reel';
    const card = document.createElement('article');
    card.className = 'card';
    card.innerHTML = `<div class="card-inner"><div class="card-body" style="display:flex;align-items:center;justify-content:center;text-align:center">
      <div><div style="font-size:34px;margin-bottom:10px">🔍</div>
      <h2 style="font-size:19px;margin:0 0 8px">조건에 맞는 카드가 없어요</h2>
      <p style="font-size:13.5px;color:rgba(255,255,255,.55);line-height:1.6;margin:0">
      상단 <b>📅 날짜</b> 또는 <b>☆ 별표</b> 필터를 꺼 보세요.</p></div>
    </div></div>`;
    reel.appendChild(card);
    pane.appendChild(reel);
    return pane;
  }

  function makeCard(card, cat, idx) {
    const art = document.createElement('article');
    art.className = 'card';
    art.dataset.cardId = card.id;
    art.dataset.pageId = card.pageId || '';
    art.dataset.date = card.date || '';
    art.dataset.cat = cat.id;
    art.style.setProperty('--glow', cat.glow || '255, 184, 107');

    const isToday = (card.date || '') >= todayISO();
    const star = isStarred(card.pageId, card.id);

    const inner = document.createElement('div');
    inner.className = 'card-inner';

    const top = document.createElement('div');
    top.className = 'card-top';
    top.innerHTML = `
      <span class="date-chip${isToday ? ' today' : ''}">${esc(shortDate(card.date))} ${esc(
      card.weekday ? WEEK[new Date(card.date + 'T00:00:00Z').getUTCDay()] : ''
    )}</span>
      <span class="cat-label">${esc(cat.emoji + ' ' + cat.title)}</span>
      <span class="spacer"></span>
      <button class="star-btn${star ? ' on' : ''}" type="button" aria-label="${
      star ? '별표 해제' : '별표'
    }" aria-pressed="${star ? 'true' : 'false'}">${star ? '★' : '☆'}</button>`;
    inner.appendChild(top);

    top.querySelector('.star-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      toggleStar(card, cat, e.currentTarget);
    });

    const body = document.createElement('div');
    body.className = 'card-body';

    let animI = 0;
    if (card.isDayStart && card.date) {
      const brk = document.createElement('div');
      brk.className = 'day-break anim';
      brk.style.setProperty('--i', String(animI++));
      brk.textContent = `${dateLabel(card.date, true)} 브리핑`;
      body.appendChild(brk);
    }

    const h = document.createElement('h2');
    h.className = 'anim';
    h.style.setProperty('--i', String(animI++));
    h.textContent = (card.emoji ? card.emoji + ' ' : '') + card.title;
    body.appendChild(h);

    if (card.meta) {
      const meta = document.createElement('p');
      meta.className = 'card-meta anim';
      meta.style.setProperty('--i', String(animI++));
      meta.textContent = card.meta;
      body.appendChild(meta);
    }

    const blocks = document.createElement('div');
    blocks.className = 'card-blocks anim';
    blocks.style.setProperty('--i', String(animI++));
    for (const b of card.blocks || []) {
      blocks.appendChild(makeBlockEl(b, card, 0));
    }
    body.appendChild(blocks);

    if (card.links && card.links.length) {
      const links = document.createElement('div');
      links.className = 'card-links anim';
      links.style.setProperty('--i', String(animI++));
      const seen = new Set();
      for (const l of card.links) {
        if (!l || !l.url || seen.has(l.url)) continue;
        seen.add(l.url);
        const a = document.createElement('a');
        a.href = l.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = l.label || '원문';
        links.appendChild(a);
      }
      if (links.children.length) body.appendChild(links);
    }

    const hint = document.createElement('button');
    hint.className = 'next-hint';
    hint.type = 'button';
    hint.innerHTML = '<span>다음 카드</span><span aria-hidden="true">↓</span>';
    hint.addEventListener('click', () => scrollToCard(state.activeCat, idx + 1));

    inner.appendChild(body);
    inner.appendChild(hint);
    art.appendChild(inner);

    art._card = card;
    art._cat = cat;
    art._idx = idx;
    return art;
  }

  function makeBlockEl(block, card, depth) {
    const p = document.createElement('p');
    p.className = 'block' + (depth ? ' sub' : '');
    p.dataset.blockId = block.id;
    p.dataset.pageId = card.pageId || '';
    p.dataset.cardId = card.id;
    p.dataset.cardTitle = card.title || '';
    p.dataset.date = card.date || '';
    p._block = block;
    p._card = card;

    if (block.lead) {
      const lead = document.createElement('span');
      lead.className = 'lead';
      lead.textContent = block.lead;
      p.appendChild(lead);
    }

    const runs = document.createElement('span');
    runs.className = 'runs';
    for (const r of block.runs || []) {
      let node;
      if (r.href) {
        node = document.createElement('a');
        node.href = r.href;
        node.target = '_blank';
        node.rel = 'noopener noreferrer';
        node.textContent = displayLink(r.t, r.href);
      } else if (r.b) {
        node = document.createElement('b');
        node.textContent = r.t;
      } else if (r.c) {
        node = document.createElement('code');
        node.textContent = r.t;
      } else if (r.i) {
        node = document.createElement('em');
        node.textContent = r.t;
      } else {
        node = document.createTextNode(r.t);
      }
      runs.appendChild(node);
    }
    p.appendChild(runs);

    if (block.checked) {
      const mark = document.createElement('span');
      mark.className = 'checked-mark';
      mark.textContent = '✓';
      p.insertBefore(mark, p.firstChild);
    }

    if (block.sub && block.sub.length) {
      const wrap = document.createElement('div');
      wrap.style.marginTop = '6px';
      for (const s of block.sub) wrap.appendChild(makeBlockEl(s, card, depth + 1));
      p.appendChild(wrap);
    }

    attachLongPress(p, block, card);
    return p;
  }

  function displayLink(text, href) {
    const t = String(text || '');
    if (!/^https?:\/\//i.test(t)) return t;
    try {
      const u = new URL(href);
      const path = u.pathname.replace(/\/$/, '');
      const short = path.length > 24 ? path.slice(0, 24) + '…' : path;
      return (u.hostname.replace(/^www\./, '') + short) || href;
    } catch (e) {
      return t;
    }
  }

  /* ─────────────── 칩 ─────────────── */
  function buildChips() {
    el.chips.innerHTML = '';
    state.cats.forEach((cat, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip' + (i === state.activeCat ? ' active' : '');
      b.dataset.index = String(i);
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', i === state.activeCat ? 'true' : 'false');
      b.innerHTML = `<span>${esc(cat.emoji)}</span><span>${esc(cat.title)}</span><span class="chip-count">${cat.cards.length}</span>`;
      b.addEventListener('click', () => {
        if (chipsDragged) return;
        goCat(i);
      });
      el.chips.appendChild(b);
    });
    requestAnimationFrame(() => centerChip(state.activeCat, false));
  }

  function centerChip(i, animate = true) {
    const chip = el.chips.children[i];
    if (!chip) return;
    const target = chip.offsetLeft - (el.chips.clientWidth - chip.offsetWidth) / 2;
    el.chips.scrollTo({ left: Math.max(0, target), behavior: animate ? 'smooth' : 'auto' });
  }

  function activatePane(i, { animate = true } = {}) {
    state.activeCat = i;
    const cat = state.cats[i];
    Array.from(el.chips.children).forEach((c, ci) => {
      c.classList.toggle('active', ci === i);
      c.setAttribute('aria-selected', ci === i ? 'true' : 'false');
    });
    centerChip(i, animate);
    if (cat) {
      document.documentElement.style.setProperty('--glow', cat.glow || '255, 184, 107');
      const next = state.cats[(i + 1) % state.cats.length];
      document.documentElement.style.setProperty('--glow-2', (next && next.glow) || cat.glow);
    }
    syncGlow();
    updateScrub();
    const reel = reelOf(i);
    if (reel) updateNextHint(reel);
  }

  function syncGlow() {
    el.aurora.classList.add('swap');
    setTimeout(() => el.aurora.classList.remove('swap'), 150);
  }

  function goCat(i) {
    if (!state.cats.length) return;
    i = clamp(i, 0, state.cats.length - 1);
    const w = el.track.clientWidth;
    el.track.scrollTo({ left: i * w, behavior: 'smooth' });
    activatePane(i);
  }

  function reelOf(i) {
    const pane = el.track.children[i];
    return pane ? pane.querySelector('.reel') : null;
  }

  function cardElsOf(i) {
    const reel = reelOf(i);
    if (!reel) return [];
    return Array.from(reel.querySelectorAll('.card')).filter(
      (c) => c.dataset.cardId && !c.closest('.reel-end')
    );
  }

  function scrollToCard(catIdx, cardIdx, smooth = false) {
    const reel = reelOf(catIdx);
    const cards = cardElsOf(catIdx);
    if (!reel || !cards.length) return;
    const target = cards[clamp(cardIdx, 0, cards.length - 1)];
    reel.scrollTo({ top: target.offsetTop, behavior: smooth ? 'smooth' : 'auto' });
  }

  /* ─────────────── 카드 관찰 / 위치 ─────────────── */
  function observeCards(reel) {
    if (!('IntersectionObserver' in window)) return;
    if (reel._io) reel._io.disconnect();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const cardEl = e.target;
          if (e.isIntersecting && e.intersectionRatio > 0.55) {
            cardEl.classList.add('is-active');
            const paneIdx = Number(cardEl.closest('.pane').dataset.index);
            if (paneIdx === state.activeCat) {
              state.pos[state.cats[paneIdx] && state.cats[paneIdx].id] = cardEl._idx;
              updateTicks(cardEl._idx);
              updateNextHint(reel);
            }
          } else if (e.intersectionRatio < 0.3) {
            cardEl.classList.remove('is-active');
          }
        }
      },
      { root: reel, threshold: [0, 0.3, 0.55, 0.9] }
    );
    reel.querySelectorAll('.card').forEach((c) => io.observe(c));
    reel._io = io;
  }

  function observeEnd(reel) {
    if (!('IntersectionObserver' in window)) return;
    const end = reel.querySelector('.reel-end');
    if (!end) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) loadOlder();
      },
      { root: reel, rootMargin: '0px 0px 600px 0px' }
    );
    io.observe(end);
  }

  function updateNextHint(reel) {
    const cards = Array.from(reel.querySelectorAll('.card'));
    if (!cards.length) return;
    const active = reel.querySelector('.card.is-active') || cards[0];
    const body = active.querySelector('.card-body');
    const hint = active.querySelector('.next-hint');
    if (!body || !hint) return;
    const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
    hint.classList.toggle('show', atEnd);
  }

  function restorePos() {
    const cat = state.cats[state.activeCat];
    if (!cat) return;
    const pos = state.pos[cat.id];
    if (pos > 0) scrollToCard(state.activeCat, pos);
  }

  /* ─────────────── HUD / 필터 상태 ─────────────── */
  function updateHudLabels() {
    el.dateLabel.textContent =
      state.dateFilter === 'all' ? '전체 이어보기' : shortDate(state.dateFilter);
    el.btnDate.classList.toggle('on', state.dateFilter !== 'all');
    el.btnStar.classList.toggle('on', state.starredOnly);
    el.btnStar.setAttribute('aria-pressed', state.starredOnly ? 'true' : 'false');
    el.btnShuffle.classList.toggle('on', state.shuffle);
    el.btnShuffle.setAttribute('aria-pressed', state.shuffle ? 'true' : 'false');
    const n = totalHighlights();
    el.savedCount.textContent = String(n);
    el.btnSaved.classList.toggle('on', false);
    el.savedCount.parentElement.classList.toggle('has', n > 0);

    if (state.source === 'notion') {
      el.src.textContent = '노션 연결';
      el.src.className = 'src live';
      el.src.title = '노션에서 실시간으로 불러온 브리핑';
    } else {
      el.src.textContent = state.source === 'sample' ? '내장 브리핑' : '샘플';
      el.src.className = 'src warn';
      el.src.title =
        '노션 토큰이 없어 내장된 2026-12-01 브리핑을 보여줍니다' + (state.reason ? ' · ' + state.reason : '');
    }
  }

  function measureHud() {
    const h = el.hud.getBoundingClientRect().height;
    document.documentElement.style.setProperty('--hud-h', Math.round(h) + 'px');
  }

  /* ─────────────── 별표 ─────────────── */
  function toggleStar(card, cat, btn) {
    const pid = card.pageId;
    const arr = starsFor(pid);
    const i = arr.findIndex((s) => s.cardId === card.id);
    let on;
    if (i >= 0) {
      arr.splice(i, 1);
      on = false;
      toast('별표를 뺐어요');
    } else {
      arr.push({
        cardId: card.id,
        title: card.title,
        date: card.date,
        catId: cat.id,
        pageId: pid,
        at: Date.now(),
      });
      on = true;
      toast('⭐ 별표 · 상단 ☆ 별표에서 모아 볼 수 있어요');
    }
    lsSet(LS.star + pid, arr);
    btn.classList.toggle('on', on);
    btn.textContent = on ? '★' : '☆';
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('aria-label', on ? '별표 해제' : '별표');
    if (!on) btn.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.25)' }, { transform: 'scale(1)' }],
      { duration: 260, easing: 'cubic-bezier(.34,1.32,.44,1)' }
    );
    else
      btn.animate(
        [{ transform: 'scale(.8)' }, { transform: 'scale(1.3)' }, { transform: 'scale(1)' }],
        { duration: 320, easing: 'cubic-bezier(.34,1.32,.44,1)' }
      );

    if (state.starredOnly) {
      // 별표 보기 중이면 목록에서 사라져야 하므로 다시 그림
      const catId = state.cats[state.activeCat] && state.cats[state.activeCat].id;
      render();
      const ni = state.cats.findIndex((c) => c.id === catId);
      if (ni >= 0) goCat(ni);
    }
    syncStar(card, cat, on);
  }

  async function syncStar(card, cat, on) {
    if (STATIC_HOST) return;
    try {
      const payload = {
        kind: 'star',
        action: on ? 'add' : 'remove',
        pageId: card.pageId,
        date: card.date,
        cardTitle: card.title,
        catTitle: cat.title,
        cardId: card.id,
        starId: card.pageId + ':' + card.id,
      };
      const r = await api('/api/annotate', {
        method: 'POST',
        body: JSON.stringify(payload),
        keepalive: true,
      });
      if (r && r.mode === 'notion') {
        // 노션에 남긴 블록 id 기억 (해제 시 삭제용)
        const store = lsGet('br.v1.starBlock', {});
        store[payload.starId] = r.blockId || null;
        lsSet('br.v1.starBlock', store);
      }
    } catch (e) {
      /* 오프라인: 로컬만 */
    }
  }

  /* ─────────────── 하이라이트 ─────────────── */
  function offsetsIn(blockEl) {
    const runs = blockEl.querySelector('.runs');
    return runs;
  }

  function textOffset(runsEl, node, offset) {
    const walker = document.createTreeWalker(runsEl, NodeFilter.SHOW_TEXT, null);
    let total = 0;
    let n;
    while ((n = walker.nextNode())) {
      if (n === node) return total + offset;
      total += n.nodeValue.length;
    }
    // 노드가 텍스트가 아니면(요소 경계) 근사치
    if (node.nodeType !== 3) {
      total = 0;
      const range = document.createRange();
      range.selectNodeContents(runsEl);
      range.setEnd(node, offset);
      return range.toString().length;
    }
    return total;
  }

  function blockText(blockEl) {
    const runs = offsetsIn(blockEl);
    return runs ? runs.textContent : blockEl.textContent;
  }

  function pendingSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const a = blockFromNode(range.startContainer);
    const b = blockFromNode(range.endContainer);
    if (!a || a !== b) return null;
    const quote = sel.toString().replace(/\s+/g, ' ').trim();
    if (quote.length < 2) return null;
    const runs = offsetsIn(a);
    if (!runs) return null;
    const start = textOffset(runs, range.startContainer, range.startOffset);
    const end = textOffset(runs, range.endContainer, range.endOffset);
    if (end <= start) return null;
    return { blockEl: a, start, end, quote, range };
  }

  function blockFromNode(node) {
    let n = node;
    while (n && n !== document.body) {
      if (n.nodeType === 1 && n.classList && n.classList.contains('block')) return n;
      n = n.parentNode;
    }
    return null;
  }

  function applyHighlightRange(blockEl, hl) {
    const runs = offsetsIn(blockEl);
    if (!runs) return;
    const walker = document.createTreeWalker(runs, NodeFilter.SHOW_TEXT, null);
    let pos = 0;
    let startNode = null;
    let startOff = 0;
    let endNode = null;
    let endOff = 0;
    let n;
    while ((n = walker.nextNode())) {
      const len = n.nodeValue.length;
      if (!startNode && hl.start >= pos && hl.start < pos + len) {
        startNode = n;
        startOff = hl.start - pos;
      }
      if (hl.end > pos && hl.end <= pos + len) {
        endNode = n;
        endOff = hl.end - pos;
      }
      pos += len;
    }
    if (!startNode) {
      // 블록 끝을 넘는 경우 클램프
      const total = runs.textContent.length;
      if (hl.start >= total) return;
      startNode = runs.lastChild;
      startOff = 0;
      if (startNode && startNode.nodeType !== 3) return;
      endNode = startNode;
      endOff = startNode ? startNode.nodeValue.length : 0;
    }
    if (!endNode) {
      endNode = startNode;
      endOff = startNode.nodeValue.length;
    }
    const range = document.createRange();
    try {
      range.setStart(startNode, clamp(startOff, 0, startNode.nodeValue.length));
      range.setEnd(endNode, clamp(endOff, 0, endNode.nodeValue.length));
    } catch (e) {
      return;
    }
    const frag = range.extractContents();
    const mark = document.createElement('mark');
    mark.className = 'hl hl--' + (hl.color || 'yellow');
    mark.dataset.hl = hl.id;
    mark.appendChild(frag);
    range.insertNode(mark);

    if (hl.note) {
      const badge = document.createElement('button');
      badge.className = 'hl-badge';
      badge.type = 'button';
      badge.dataset.hl = hl.id;
      badge.textContent = '💬';
      badge.setAttribute('aria-label', '메모 보기');
      badge.addEventListener('click', (e) => {
        e.stopPropagation();
        openNoteSheet({ mode: 'edit', hl });
      });
      mark.after(badge);
    }
  }

  function applyBlockHighlights(blockEl) {
    const pid = blockEl.dataset.pageId;
    const blockId = blockEl.dataset.blockId;
    const list = hlFor(pid)
      .filter((h) => h.blockId === blockId)
      .sort((a, b) => b.start - a.start);
    for (const h of list) applyHighlightRange(blockEl, h);
  }

  function applyAllHighlights() {
    document.querySelectorAll('.block[data-block-id]').forEach((p) => applyBlockHighlights(p));
  }

  function refreshBlock(blockId) {
    const els = Array.from(document.querySelectorAll('.block[data-block-id="' + cssEsc(blockId) + '"]'));
    for (const old of els) {
      const block = old._block;
      const card = old._card;
      if (!block || !card) continue;
      const fresh = makeBlockEl(block, card, old.classList.contains('sub') ? 1 : 0);
      old.replaceWith(fresh);
      applyBlockHighlights(fresh);
    }
  }

  function cssEsc(s) {
    return String(s).replace(/["\\]/g, '\\$&');
  }

  function addHighlight({ blockEl, start, end, quote, color, note }) {
    const card = blockEl._card || {};
    const hl = {
      id: 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      pageId: blockEl.dataset.pageId,
      date: blockEl.dataset.date,
      cardId: blockEl.dataset.cardId,
      cardTitle: blockEl.dataset.cardTitle,
      blockId: blockEl.dataset.blockId,
      start,
      end,
      quote,
      color: color || 'yellow',
      note: note || '',
      createdAt: new Date().toISOString(),
    };
    hlFor(hl.pageId).push(hl);
    lsSet(LS.hl + hl.pageId, hlFor(hl.pageId));
    refreshBlock(hl.blockId);
    updateHudLabels();
    syncHighlight(hl, 'add');
    return hl;
  }

  function removeHighlight(hl) {
    const arr = hlFor(hl.pageId);
    const i = arr.findIndex((h) => h.id === hl.id);
    if (i >= 0) arr.splice(i, 1);
    lsSet(LS.hl + hl.pageId, arr);
    refreshBlock(hl.blockId);
    updateHudLabels();
    syncHighlight(hl, 'remove');
  }

  function updateHighlight(hl) {
    lsSet(LS.hl + hl.pageId, hlFor(hl.pageId));
    refreshBlock(hl.blockId);
    updateHudLabels();
    syncHighlight(hl, 'add');
  }

  async function syncHighlight(hl, action) {
    if (STATIC_HOST) {
      toast('이 기기에 저장했어요');
      return;
    }
    try {
      const r = await api('/api/annotate', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'highlight',
          action,
          pageId: hl.pageId,
          date: hl.date,
          cardTitle: hl.cardTitle,
          quote: hl.quote,
          note: hl.note,
          color: hl.color,
          blockId: hl.blockId,
          notionBlockId: hl.notionBlockId || null,
        }),
        keepalive: true,
      });
      if (r && r.mode === 'notion') {
        if (action === 'add' && r.blockId) {
          hl.notionBlockId = r.blockId;
          lsSet(LS.hl + hl.pageId, hlFor(hl.pageId));
        }
        toast('노션에도 저장했어요');
      } else if (r && r.mode === 'local') {
        toast('이 기기에 저장했어요');
      }
    } catch (e) {
      toast('이 기기에 저장했어요 (오프라인)');
    }
  }

  async function syncAnnotations() {
    if (STATIC_HOST) return;
    // 노션에 저장된 하이라이트를 끌어와 병합 (있는 경우만)
    for (const day of state.days.slice(0, 3)) {
      if (!day.pageId || day.pageId.startsWith('sample-')) continue;
      try {
        const r = await api(
          '/api/annotate?pageId=' + encodeURIComponent(day.pageId) + '&date=' + day.date,
          { timeout: 8000 }
        );
        if (!r || !r.items || !r.items.length) continue;
        let changed = false;
        for (const item of r.items) {
          const arr = hlFor(day.pageId);
          if (arr.some((h) => h.quote === item.quote && h.cardTitle === item.cardTitle)) continue;
          // 카드/블록 찾기
          const blockEl = findBlockByQuote(day.pageId, item.cardTitle, item.quote);
          if (!blockEl) continue;
          arr.push({
            id: item.id || 'h' + Math.random().toString(36).slice(2, 9),
            pageId: day.pageId,
            date: day.date,
            cardId: blockEl.dataset.cardId,
            cardTitle: item.cardTitle,
            blockId: blockEl.dataset.blockId,
            start: item.start != null ? item.start : 0,
            end: item.end != null ? item.end : blockText(blockEl).length,
            quote: item.quote,
            color: item.color || 'yellow',
            note: item.note || '',
            fromNotion: true,
          });
          changed = true;
        }
        if (changed) {
          lsSet(LS.hl + day.pageId, hlFor(day.pageId));
          applyAllHighlights();
          updateHudLabels();
        }
      } catch (e) {
        /* 무시 */
      }
    }
  }

  function findBlockByQuote(pageId, cardTitle, quote) {
    const cards = Array.from(document.querySelectorAll('.card'));
    for (const card of cards) {
      if (card.dataset.pageId !== pageId) continue;
      for (const p of card.querySelectorAll('.block[data-block-id]')) {
        const t = blockText(p);
        if (!quote) return p;
        if (t.includes(quote.slice(0, 24))) return p;
      }
    }
    return null;
  }

  /* ─────────────── 길게 눌러 빠른 하이라이트 ─────────────── */
  function attachLongPress(blockEl, block, card) {
    let timer = null;
    let startX = 0;
    let startY = 0;
    let moved = false;

    const clear = () => {
      clearTimeout(timer);
      timer = null;
    };

    blockEl.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        moved = false;
        startX = e.clientX;
        startY = e.clientY;
        clear();
        timer = setTimeout(() => {
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed) return; // 드래그 선택 중이면 양보
          if (moved) return;
          quickHighlight(blockEl);
        }, 470);
      },
      { passive: true }
    );
    blockEl.addEventListener(
      'pointermove',
      (e) => {
        if (Math.abs(e.clientX - startX) > 8 || Math.abs(e.clientY - startY) > 8) {
          moved = true;
          clear();
        }
      },
      { passive: true }
    );
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) =>
      blockEl.addEventListener(ev, clear, { passive: true })
    );
  }

  function quickHighlight(blockEl) {
    const pid = blockEl.dataset.pageId;
    const blockId = blockEl.dataset.blockId;
    const existing = hlFor(pid).find(
      (h) => h.blockId === blockId && h.start === 0 && h.end >= blockText(blockEl).trim().length
    );
    if (existing) {
      removeHighlight(existing);
      toast('하이라이트를 지웠어요');
      return;
    }
    const total = blockText(blockEl).length;
    let end = total;
    // 앞쪽 공백 제외
    let start = blockText(blockEl).length - blockText(blockEl).replace(/^\s+/, '').length;
    addHighlight({
      blockEl,
      start,
      end,
      quote: blockText(blockEl).slice(start, end).trim(),
      color: state.lastColor,
    });
    if (navigator.vibrate) navigator.vibrate(8);
    toast(`${COLOR_NAME[state.lastColor]} 형광펜 · 다시 길게 누르면 지워져요`);
  }

  /* ─────────────── 선택 메뉴 ─────────────── */
  let toolbar;
  let pending = null;

  function ensureToolbar() {
    if (toolbar) return toolbar;
    toolbar = document.createElement('div');
    toolbar.className = 'sel-toolbar';
    toolbar.innerHTML = `
      ${COLORS.map(
        (c) =>
          `<button class="sw" data-color="${c}" type="button" aria-label="${COLOR_NAME[c]} 형광펜"></button>`
      ).join('')}
      <span class="tb-sep"></span>
      <button class="tb-btn" data-act="note" type="button">💬 주석</button>`;
    document.body.appendChild(toolbar);
    toolbar.addEventListener('pointerdown', (e) => e.preventDefault());
    toolbar.addEventListener('click', (e) => {
      const sw = e.target.closest('[data-color]');
      const act = e.target.closest('[data-act]');
      if (!pending) return;
      if (sw) {
        const color = sw.dataset.color;
        state.lastColor = color;
        applyFromSelection(color, '');
      } else if (act && act.dataset.act === 'note') {
        openNoteSheet({
          mode: 'new',
          blockEl: pending.blockEl,
          start: pending.start,
          end: pending.end,
          quote: pending.quote,
          color: state.lastColor,
        });
        hideToolbar();
      }
    });
    return toolbar;
  }

  function showToolbar(rect) {
    const tb = ensureToolbar();
    const left = clamp(rect.left + rect.width / 2, 90, window.innerWidth - 90);
    tb.style.left = left + 'px';
    const above = rect.top > 110;
    tb.classList.toggle('below', !above);
    tb.style.top = (above ? rect.top - 10 : rect.bottom + 10) + 'px';
    tb.classList.add('show');
  }

  function hideToolbar() {
    if (toolbar) toolbar.classList.remove('show');
    pending = null;
  }

  const onSelectionChange = debounce(() => {
    if (sheetOpen) return;
    const sel = pendingSelection();
    if (!sel) {
      hideToolbar();
      return;
    }
    pending = sel;
    const rects = sel.range.getClientRects();
    const rect = rects.length ? rects[rects.length - 1] : sel.range.getBoundingClientRect();
    showToolbar(rect);
  }, 90);

  function applyFromSelection(color, note, target) {
    const t = target || pending;
    if (!t) return;
    const { blockEl, start, end, quote } = t;
    state.lastColor = color;
    addHighlight({ blockEl, start, end, quote, color, note });
    const s = window.getSelection();
    if (s) s.removeAllRanges();
    pending = null;
    hideToolbar();
    toast(`${COLOR_NAME[color]} 형광펜 · ${note ? '메모도 저장했어요' : '기기에 저장했어요'}`);
  }

  /* ─────────────── 시트 ─────────────── */
  let sheetOpen = false;

  function openSheet(html, { onMount, title } = {}) {
    el.sheetRoot.innerHTML = `
      <div class="sheet-backdrop" data-close="1"></div>
      <div class="sheet" role="dialog" aria-modal="true">
        <div class="grabber"></div>
        ${html}
      </div>`;
    el.sheetRoot.hidden = false;
    sheetOpen = true;
    requestAnimationFrame(() => el.sheetRoot.classList.add('open'));
    el.sheetRoot.querySelectorAll('[data-close]').forEach((n) =>
      n.addEventListener('click', closeSheet)
    );
    if (onMount) onMount(el.sheetRoot.querySelector('.sheet'));
    attachSheetDrag(el.sheetRoot.querySelector('.sheet'));
  }

  function closeSheet() {
    if (!sheetOpen) return;
    sheetOpen = false;
    el.sheetRoot.classList.remove('open');
    setTimeout(() => {
      el.sheetRoot.hidden = true;
      el.sheetRoot.innerHTML = '';
    }, 320);
    const s = window.getSelection();
    if (s) s.removeAllRanges();
    hideToolbar();
  }

  function attachSheetDrag(sheet) {
    let startY = 0;
    let dy = 0;
    let dragging = false;
    sheet.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.sheet-body, .note-input, button')) return;
      startY = e.clientY;
      dy = 0;
      dragging = true;
      sheet.classList.add('dragging');
    });
    sheet.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      dy = Math.max(0, e.clientY - startY);
      sheet.style.transform = `translateY(${dy}px)`;
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      sheet.classList.remove('dragging');
      sheet.style.transform = '';
      if (dy > 110) closeSheet();
    };
    sheet.addEventListener('pointerup', end);
    sheet.addEventListener('pointercancel', end);
  }

  /* ── 주석 시트 ── */
  function openNoteSheet(opts) {
    const { mode, hl } = opts;
    const isEdit = mode === 'edit' && hl;
    const quote = isEdit ? hl.quote : opts.quote;
    const color = isEdit ? hl.color : opts.color || state.lastColor;

    openSheet(
      `<h2 class="sheet-title">${isEdit ? '메모 고치기' : '주석 달기'}</h2>
       <p class="sheet-sub">${isEdit ? '메모나 형광펜 색을 바꿀 수 있어요' : '한 줄만 적어 두면 나중에 이 문장으로 바로 돌아옵니다'}</p>
       <div class="sheet-body">
         <div class="quote-box"><span class="q-mark">“</span>${esc(quote)}</div>
         <textarea class="note-input" id="noteInput" placeholder="예: 면접 답변에 쓸 사례 · 금요일까지 확인" maxlength="280"></textarea>
         <div class="color-row">
           ${COLORS.map(
             (c) =>
               `<button class="color-opt${c === color ? ' on' : ''}" data-color="${c}" type="button" aria-label="${COLOR_NAME[c]}"><i></i></button>`
           ).join('')}
         </div>
       </div>
       <div class="sheet-actions">
         ${isEdit ? '<button class="btn-ghost btn-danger" id="noteDel" type="button">삭제</button>' : ''}
         <button class="btn-primary" id="noteSave" type="button">저장</button>
       </div>`,
      {
        onMount(sheet) {
          const ta = sheet.querySelector('#noteInput');
          if (isEdit && hl.note) ta.value = hl.note;
          let picked = color;
          sheet.querySelectorAll('.color-opt').forEach((b) =>
            b.addEventListener('click', () => {
              picked = b.dataset.color;
              sheet.querySelectorAll('.color-opt').forEach((x) => x.classList.toggle('on', x === b));
            })
          );
          setTimeout(() => ta.focus({ preventScroll: true }), 260);
          sheet.querySelector('#noteSave').addEventListener('click', () => {
            const note = ta.value.trim();
            if (isEdit) {
              hl.note = note;
              hl.color = picked;
              updateHighlight(hl);
              toast('메모를 저장했어요');
            } else {
              applyFromSelection(picked, note, {
                blockEl: opts.blockEl,
                start: opts.start,
                end: opts.end,
                quote: opts.quote,
              });
            }
            closeSheet();
          });
          const del = sheet.querySelector('#noteDel');
          if (del)
            del.addEventListener('click', () => {
              removeHighlight(hl);
              closeSheet();
              toast('하이라이트를 삭제했어요');
            });
        },
      }
    );
  }

  /* ── 날짜 시트 ── */
  function openDateSheet() {
    const days = state.days;
    const rows = days
      .map((d) => {
        const count = (d.categories || []).reduce((n, c) => n + (c.cards || []).length, 0);
        const on = state.dateFilter === d.date;
        return `<button class="row${on ? ' on' : ''}" data-date="${d.date}" type="button">
          <span class="check">✓</span>
          <span class="row-main">
            <span class="row-t">${esc(dateLabel(d.date, true))}</span>
            <span class="row-s">${esc(d.title || '☀️ 아침 브리핑')}</span>
          </span>
          <span class="row-side">${count}장</span>
        </button>`;
      })
      .join('');

    const total = state.days.reduce(
      (n, d) => n + (d.categories || []).reduce((m, c) => m + (c.cards || []).length, 0),
      0
    );

    openSheet(
      `<h2 class="sheet-title">날짜 선택</h2>
       <p class="sheet-sub">읽던 자리에서 그 날짜의 첫 카드로 이동해요 · 불러온 날짜 ${days.length}일</p>
       <div class="sheet-body"><div class="row-list">
         <button class="row${state.dateFilter === 'all' ? ' on' : ''}" data-date="all" type="button">
           <span class="check">✓</span>
           <span class="row-main"><span class="row-t">전체 이어보기</span><span class="row-s">최신 날짜부터 세로로 쭉</span></span>
           <span class="row-side">${total}장</span>
         </button>
         ${rows}
       </div></div>`,
      {
        onMount(sheet) {
          sheet.querySelectorAll('[data-date]').forEach((b) =>
            b.addEventListener('click', () => {
              const v = b.dataset.date;
              state.dateFilter = v;
              const catId = state.cats[state.activeCat] && state.cats[state.activeCat].id;
              closeSheet();
              render();
              const ni = state.cats.findIndex((c) => c.id === catId);
              if (ni >= 0) goCat(ni);
              if (v !== 'all') toast(`${dateLabel(v)} 브리핑으로 이동했어요`);
            })
          );
        },
      }
    );
  }

  /* ── 하이라이트 모아보기 ── */
  function openSavedSheet() {
    const items = [];
    for (const day of state.days) {
      const arr = hlFor(day.pageId) || [];
      for (const h of arr) items.push({ ...h, dayDate: day.date });
    }
    items.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

    const html = items.length
      ? items
          .map(
            (h) => `<button class="row" data-hl="${h.id}" data-page="${esc(h.pageId)}" type="button">
        <span class="dot ${h.color}"></span>
        <span class="row-main">
          <span class="row-t">${esc(h.quote)}</span>
          <span class="row-s">${esc(shortDate(h.date))} · ${esc(h.cardTitle)}${h.note ? ' · ' + esc(h.note) : ''}</span>
        </span>
      </button>`
          )
          .join('')
      : '<div class="empty">아직 하이라이트가 없어요.<br>문장을 길게 눌러 선택하면 형광펜을 칠할 수 있어요.</div>';

    openSheet(
      `<h2 class="sheet-title">하이라이트 · 메모 ${items.length ? items.length : ''}</h2>
       <p class="sheet-sub">탭하면 그 문장으로 돌아갑니다</p>
       <div class="sheet-body"><div class="row-list">${html}</div></div>`,
      {
        onMount(sheet) {
          sheet.querySelectorAll('[data-hl]').forEach((b) =>
            b.addEventListener('click', () => {
              const pageId = b.dataset.page;
              const h = (hlFor(pageId) || []).find((x) => x.id === b.dataset.hl);
              closeSheet();
              if (h) jumpToHighlight(h);
            })
          );
        },
      }
    );
  }

  function jumpToHighlight(h) {
    const catIdx = state.cats.findIndex((c) => c.id === h.catId) >= 0
      ? state.cats.findIndex((c) => c.id === h.catId)
      : state.cats.findIndex((c) => c.cards.some((x) => x.id === h.cardId));
    if (catIdx < 0) {
      toast('그 카드는 지금 필터에 없어요');
      return;
    }
    goCat(catIdx);
    setTimeout(() => {
      const cards = cardElsOf(catIdx);
      const ci = cards.findIndex(
        (c) => c.dataset.cardId === h.cardId && c.dataset.pageId === h.pageId
      );
      if (ci >= 0) scrollToCard(catIdx, ci);
      setTimeout(() => {
        const mark = document.querySelector(`mark.hl[data-hl="${h.id}"]`);
        if (mark) {
          mark.classList.add('flash');
          mark.scrollIntoView({ block: 'center', behavior: 'smooth' });
          setTimeout(() => mark.classList.remove('flash'), 1200);
        }
      }, 320);
    }, 380);
  }

  /* ── 별표 모아보기 ── */
  function openStarSheet() {
    const items = [];
    for (const day of state.days) {
      for (const s of starsFor(day.pageId) || []) items.push({ ...s, dayDate: day.date });
    }
    items.sort((a, b) => (b.at || 0) - (a.at || 0));

    const html = items.length
      ? items
          .map(
            (s) => `<button class="row" data-card="${esc(s.cardId)}" data-page="${esc(s.pageId)}" type="button">
        <span class="dot yellow"></span>
        <span class="row-main">
          <span class="row-t">${esc(s.title)}</span>
          <span class="row-s">${esc(shortDate(s.date))} · ${esc(s.catId)}</span>
        </span>
      </button>`
          )
          .join('')
      : '<div class="empty">별표한 카드가 없어요.<br>카드 오른쪽 위 ☆ 를 눌러 모아 두세요.</div>';

    openSheet(
      `<h2 class="sheet-title">별표한 카드 ${items.length ? items.length : ''}</h2>
       <p class="sheet-sub">별표를 모아서 다시 보기</p>
       <div class="sheet-body"><div class="row-list">${html}</div></div>`,
      {
        onMount(sheet) {
          sheet.querySelectorAll('[data-card]').forEach((b) =>
            b.addEventListener('click', () => {
              const catId = b.querySelector('.row-s').textContent.split('·').pop().trim();
              closeSheet();
              const ci = state.cats.findIndex((c) => c.id === catId);
              if (ci >= 0) {
                goCat(ci);
                setTimeout(() => {
                  const cards = cardElsOf(ci);
                  const idx = cards.findIndex((c) => c.dataset.cardId === b.dataset.card);
                  if (idx >= 0) scrollToCard(ci, idx);
                }, 380);
              } else {
                toast('그 카드는 지금 필터에 없어요');
              }
            })
          );
        },
      }
    );
  }

  /* ─────────────── 세로 스크러버 ─────────────── */
  let scrubbing = false;
  let scrubStartY = 0;
  let scrubIndex = 0;

  function updateScrub() {
    const cards = cardElsOf(state.activeCat);
    const ticks = el.scrubTicks;
    ticks.innerHTML = '';
    const n = cards.length;
    if (!n) return;
    const maxTicks = 140;
    const count = Math.min(n, maxTicks);
    for (let i = 0; i < count; i++) {
      const t = document.createElement('i');
      if (n > maxTicks) t.classList.add('few');
      ticks.appendChild(t);
    }
    updateTicks(state.pos[state.cats[state.activeCat] && state.cats[state.activeCat].id] || 0);
  }

  function updateTicks(activeIdx) {
    const cards = cardElsOf(state.activeCat);
    const n = cards.length;
    const ticks = el.scrubTicks.children;
    const count = ticks.length;
    if (!count || !n) return;
    for (let i = 0; i < count; i++) {
      const cardPos = Math.round((i / Math.max(1, count - 1)) * (n - 1));
      ticks[i].classList.toggle('done', cardPos <= activeIdx);
    }
  }

  function railMetrics() {
    const rail = el.scrub.querySelector('.scrub-rail');
    return rail.getBoundingClientRect();
  }

  function idxFromY(y) {
    const r = railMetrics();
    const n = cardElsOf(state.activeCat).length;
    if (!n) return 0;
    const ratio = clamp((y - r.top) / r.height, 0, 1);
    return Math.round(ratio * (n - 1));
  }

  function showPreview(i, clientY) {
    const cards = cardElsOf(state.activeCat);
    const card = cards[i] && cards[i]._card;
    if (!card) return;
    const p = el.preview;
    p.querySelector('.preview-idx').textContent = '#' + (i + 1);
    p.querySelector('.preview-date').textContent = shortDate(card.date);
    p.querySelector('.preview-title').textContent = card.title;
    p.classList.add('show');
    const rail = railMetrics();
    const y = clamp(clientY, rail.top, rail.bottom);
    el.scrubThumb.style.top = y - el.scrub.getBoundingClientRect().top + 'px';
    p.style.top = y + 'px';
  }

  function startScrub(e) {
    const cards = cardElsOf(state.activeCat);
    if (!cards.length) return;
    scrubbing = true;
    el.scrub.classList.add('active');
    const reel = reelOf(state.activeCat);
    if (reel) reel.classList.add('is-scrubbing');
    scrubIndex = idxFromY(e.clientY);
    showPreview(scrubIndex, e.clientY);
    updateTicks(scrubIndex);
  }

  function moveScrub(e) {
    if (!scrubbing) return;
    const i = idxFromY(e.clientY);
    if (i !== scrubIndex) {
      scrubIndex = i;
      if (navigator.vibrate) navigator.vibrate(4);
    }
    showPreview(scrubIndex, e.clientY);
    updateTicks(scrubIndex);
  }

  function endScrub() {
    if (!scrubbing) return;
    scrubbing = false;
    el.scrub.classList.remove('active');
    el.preview.classList.remove('show');
    const reel = reelOf(state.activeCat);
    if (reel) reel.classList.remove('is-scrubbing');
    scrollToCard(state.activeCat, scrubIndex);
    const active = cardElsOf(state.activeCat)[scrubIndex];
    if (active) {
      active.classList.add('is-active');
      const inner = active.querySelector('.card-inner');
      if (inner)
        inner.animate(
          [{ transform: 'scale(0.985)' }, { transform: 'scale(1)' }],
          { duration: 320, easing: 'cubic-bezier(.32,.72,0,1)' }
        );
    }
    state.pos[state.cats[state.activeCat] && state.cats[state.activeCat].id] = scrubIndex;
    updateNextHint(reel);
  }

  function bindScrub() {
    el.scrub.addEventListener('pointerdown', (e) => {
      try {
        el.scrub.setPointerCapture(e.pointerId);
      } catch (err) {
        /* 합성 이벤트 등 캡처가 불가한 경우 무시 */
      }
      scrubStartY = e.clientY;
      startScrub(e);
      e.preventDefault();
    });
    el.scrub.addEventListener('pointermove', (e) => {
      if (!scrubbing) return;
      moveScrub(e);
      e.preventDefault();
    });
    el.scrub.addEventListener('pointerup', (e) => {
      endScrub();
      e.preventDefault();
    });
    el.scrub.addEventListener('pointercancel', () => endScrub());
    // 스크러버가 아닌 곳을 눌렀을 때는 아무 일도 없음
    el.scrub.addEventListener('click', (e) => e.stopPropagation());
  }

  /* ─────────────── 칩 고속 스크러빙 ─────────────── */
  let chipsDragging = false;
  let chipsDragged = false;
  let chipsStartX = 0;
  let chipsStartY = 0;
  let chipsIdx = 0;

  function bindChipsScrub() {
    el.chips.addEventListener('pointerdown', (e) => {
      if (!state.cats.length) return;
      chipsDragging = true;
      chipsDragged = false;
      chipsStartX = e.clientX;
      chipsStartY = e.clientY;
      chipsIdx = state.activeCat;
    });
    el.chips.addEventListener('pointermove', (e) => {
      if (!chipsDragging) return;
      const dx = e.clientX - chipsStartX;
      const dy = e.clientY - chipsStartY;
      if (!chipsDragged) {
        if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
          chipsDragged = true;
          try {
            el.chips.setPointerCapture(e.pointerId);
          } catch (err) {
            /* 합성 이벤트 등 캡처가 불가한 경우 무시 */
          }
        } else if (Math.abs(dy) > 12) {
          chipsDragging = false;
          return;
        }
      }
      if (!chipsDragged) return;
      const i = catFromX(e.clientX);
      if (i !== chipsIdx) {
        chipsIdx = i;
        if (navigator.vibrate) navigator.vibrate(4);
        highlightChipScrub(i);
      }
    });
    const end = () => {
      if (!chipsDragging) return;
      chipsDragging = false;
      if (chipsDragged) {
        chipsDragged = true; // click 억제는 다음 tick 까지
        Array.from(el.chips.children).forEach((c) => c.classList.remove('scrubbing'));
        goCat(chipsIdx);
        setTimeout(() => {
          chipsDragged = false;
        }, 60);
      }
    };
    el.chips.addEventListener('pointerup', end);
    el.chips.addEventListener('pointercancel', end);
  }

  function catFromX(x) {
    const chips = Array.from(el.chips.children);
    if (!chips.length) return 0;
    let best = 0;
    let bestD = Infinity;
    chips.forEach((c, i) => {
      const r = c.getBoundingClientRect();
      const d = Math.abs(r.left + r.width / 2 - x);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  function highlightChipScrub(i) {
    Array.from(el.chips.children).forEach((c, ci) => {
      c.classList.toggle('scrubbing', ci === i);
    });
    const cat = state.cats[i];
    if (!cat) return;
    el.preview.querySelector('.preview-idx').textContent = String(i + 1) + '/' + state.cats.length;
    el.preview.querySelector('.preview-date').textContent = cat.emoji;
    el.preview.querySelector('.preview-title').textContent = cat.title + ' · ' + cat.cards.length + '장';
    el.preview.classList.add('show');
    el.preview.style.top = el.chips.getBoundingClientRect().bottom + 26 + 'px';
    el.preview.style.right = 'auto';
    el.preview.style.left = '50%';
    el.preview.style.transform = 'translate(-50%, 0) scale(1)';
    el.scrubThumb.style.top = '';
  }

  function resetPreviewStyle() {
    el.preview.style.left = '';
    el.preview.style.right = '';
    el.preview.style.top = '';
    el.preview.style.transform = '';
  }

  /* ─────────────── 이벤트 바인딩 ─────────────── */
  function bindUI() {
    el.btnDate.addEventListener('click', openDateSheet);
    el.btnSaved.addEventListener('click', openSavedSheet);
    el.btnStar.addEventListener('click', () => {
      state.starredOnly = !state.starredOnly;
      const catId = state.cats[state.activeCat] && state.cats[state.activeCat].id;
      render();
      const ni = state.cats.findIndex((c) => c.id === catId);
      if (ni >= 0) goCat(ni);
      if (state.starredOnly) toast('별표한 카드만 보고 있어요');
    });
    el.btnShuffle.addEventListener('click', () => {
      state.shuffle = !state.shuffle;
      state.seed = Math.floor(Math.random() * 1e6);
      const catId = state.cats[state.activeCat] && state.cats[state.activeCat].id;
      render();
      const ni = state.cats.findIndex((c) => c.id === catId);
      if (ni >= 0) goCat(ni);
      toast(state.shuffle ? '🎲 무작위 순서로 섞었어요' : '원래 순서로 돌아왔어요');
    });
    el.btnRefresh.addEventListener('click', async () => {
      toast('새로 불러오는 중…', 1200);
      await loadData({ refresh: true });
    });

    // 트랙 스크롤 → 카테고리 판정
    let raf = 0;
    el.track.addEventListener(
      'scroll',
      () => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          const w = el.track.clientWidth || 1;
          const i = Math.round(el.track.scrollLeft / w);
          if (i !== state.activeCat) activatePane(i, { animate: false });
        });
      },
      { passive: true }
    );

    // 카드 본문 스크롤 → 다음 카드 힌트
    document.addEventListener(
      'scroll',
      (e) => {
        const t = e.target;
        if (t && t.classList && t.classList.contains('card-body')) {
          const card = t.closest('.card');
          const hint = card && card.querySelector('.next-hint');
          if (hint) {
            const atEnd = t.scrollHeight - t.scrollTop - t.clientHeight < 24;
            hint.classList.toggle('show', atEnd);
          }
        }
      },
      true
    );

    document.addEventListener('selectionchange', onSelectionChange);

    document.addEventListener('pointerdown', (e) => {
      if (toolbar && toolbar.classList.contains('show')) {
        if (!e.target.closest('.sel-toolbar')) hideToolbar();
      }
    });

    window.addEventListener('resize', debounce(() => {
      measureHud();
      updateScrub();
      const w = el.track.clientWidth;
      el.track.scrollTo({ left: state.activeCat * w, behavior: 'auto' });
    }, 200));

    window.addEventListener('orientationchange', () => {
      setTimeout(() => {
        measureHud();
        const w = el.track.clientWidth;
        el.track.scrollTo({ left: state.activeCat * w, behavior: 'auto' });
      }, 300);
    });

    // 키보드 (데스크톱 미리보기용)
    document.addEventListener('keydown', (e) => {
      if (sheetOpen) {
        if (e.key === 'Escape') closeSheet();
        return;
      }
      if (e.key === 'ArrowRight') goCat(state.activeCat + 1);
      else if (e.key === 'ArrowLeft') goCat(state.activeCat - 1);
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const reel = reelOf(state.activeCat);
        if (!reel) return;
        const idx = state.pos[state.cats[state.activeCat].id] || 0;
        scrollToCard(state.activeCat, idx + (e.key === 'ArrowDown' ? 1 : -1), true);
        e.preventDefault();
      }
    });

    // 첫 방문 안내
    const seen = lsGet(LS.coach, false);
    if (!seen) {
      setTimeout(() => {
        el.coach.hidden = false;
        requestAnimationFrame(() => el.coach.classList.add('show'));
      }, 700);
      $('coachOk').addEventListener('click', () => {
        lsSet(LS.coach, true);
        el.coach.classList.remove('show');
        setTimeout(() => (el.coach.hidden = true), 320);
      });
    }
    bindScrub();
    bindChipsScrub();
  }

  /* ─────────────── 종료 카드 ─────────────── */
  function updateEndCards() {
    document.querySelectorAll('.reel-end').forEach((end) => {
      const card = end.querySelector('.reel-end-card');
      if (!card) return;
      const last = state.days[state.days.length - 1];
      const daysN = state.days.length;
      card.innerHTML = state.hasMore
        ? '<span class="end-spin"></span> 이전 브리핑을 불러오는 중…'
        : `${daysN}일치 브리핑의 끝이에요${last ? ' · ' + shortDate(last.date) + '까지' : ''}<br><span class="end-sub">${
            state.source === 'notion'
              ? '아래로 더 내리면 이전 날짜를 이어서 불러옵니다'
              : '노션을 연결하면 최신 브리핑이 자동으로 이어집니다'
          }</span>`;
    });
  }

  function appendDays(days) {
    // 각 pane 의 reel 끝에 새 날짜 카드들을 추가
    days.forEach((day) => {
      for (const c of day.categories || []) {
        const paneIdx = state.cats.findIndex((x) => x.id === c.id);
        if (paneIdx < 0) continue;
        const reel = reelOf(paneIdx);
        if (!reel) continue;
        const end = reel.querySelector('.reel-end');
        const cat = state.cats[paneIdx];
        const startIdx = cat.cards.length;
        for (const card of c.cards || []) {
          const view = {
            ...card,
            date: day.date,
            weekday: day.weekday,
            pageId: day.pageId,
            pageUrl: day.pageUrl,
            catId: c.id,
            catTitle: cat.title,
            glow: cat.glow,
            isDayStart: card === c.cards[0],
          };
          cat.cards.push(view);
          const node = makeCard(view, cat, cat.cards.length - 1);
          reel.insertBefore(node, end);
          reel._io && reel._io.observe(node);
        }
        // 칩 카운트 갱신
        const chip = el.chips.children[paneIdx];
        if (chip) {
          const cnt = chip.querySelector('.chip-count');
          if (cnt) cnt.textContent = String(cat.cards.length);
        }
        applyPaneHighlights(reel);
        void startIdx;
      }
    });
    updateScrub();
    updateHudLabels();
    updateEndCards();
  }

  function applyPaneHighlights(reel) {
    reel.querySelectorAll('.block[data-block-id]').forEach((p) => {
      if (!p.querySelector('mark.hl')) applyBlockHighlights(p);
    });
  }

  /* ─────────────── 부트 ─────────────── */
  function boot() {
    // 스켈레톤
    el.track.innerHTML =
      '<section class="pane"><div class="skeleton"><div class="sk-card"></div></div></section>';
    measureHud();
    bindUI();
    updateEndCards();
    loadData().then(() => {
      applyAllHighlights();
      updateEndCards();
      setTimeout(measureHud, 120);
    });
    // 폰트/레이아웃 안정화 후 HUD 높이 재측정
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(measureHud);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  // 디버그용 (콘솔에서 상태 확인)
  window.__br = { state, render, loadData };
})();
