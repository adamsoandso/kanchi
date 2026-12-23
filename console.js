/* Console theme: the moving parts. Loaded before app.js and used through window.KanchiConsole.
   If this file is missing or fails, the app still works; it just has no extras. */
window.KanchiConsole = (() => {
  'use strict';
  const root = document.documentElement;
  const $1 = s => document.querySelector(s);
  const on = () => root.dataset.theme === 'console';
  const mq = matchMedia('(prefers-reduced-motion: reduce)');
  const still = () => mq.matches || 'calm' in root.dataset;

  /* ---------- segment digits, drawn from the text the app puts in #hud-days ---------- */
  const SEG = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' };
  function digits(str) {
    const H = (x, y) => `M${x + 1} ${y}l3.500-3.500h19l3.500 3.500l-3.500 3.500h-19z`;
    const V = (x, y) => `M${x} ${y + 1}l3.500 3.500v17l-3.500 3.500l-3.500-3.500v-17z`;
    let x = 0, lit = '', dim = '';
    for (const c of String(str)) {
      if (c === ':') { lit += `M${x - 1} 14h6v6h-6zM${x - 1} 32h6v6h-6z`; x += 15; continue; }
      if (!SEG[c]) continue;
      const g = { a: H(x, 0), b: V(x + 28, 0), c: V(x + 28, 26), d: H(x, 52), e: V(x, 26), f: V(x, 0), g: H(x, 26) };
      for (const k in g) SEG[c].includes(k) ? (lit += g[k]) : (dim += g[k]);
      x += 40;
    }
    return `<svg viewBox="0 0 ${x + 4} 60"><g transform="translate(9 4) skewX(-6)"><path d="${dim}" fill="var(--ink)" opacity=".07"/><path d="${lit}" fill="var(--hud)"/></g></svg>`;
  }
  let seg, field, pulse, doorsEl;
  function drawDigits() { if (seg && on()) seg.innerHTML = digits($1('#hud-days').textContent); }

  /* ---------- header: hex field and pulse line ---------- */
  let raf = 0, last = 0, phase = 0, kick = 0, trace = [], ripples = [], urgent = false, visible = true, look = {};
  const readLook = () => { const s = getComputedStyle(root); look = { glow: s.getPropertyValue('--glow').trim(), pulse: s.getPropertyValue('--pulse').trim(), red: s.getPropertyValue('--red').trim() }; };
  function fit(c) {
    const w = c.clientWidth, h = c.clientHeight, d = Math.min(2, devicePixelRatio || 1);
    if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
    const g = c.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, w, h);
    return [g, w, h];
  }
  const wave = p => Math.exp(-(((p - .3) * 45) ** 2)) - .35 * Math.exp(-(((p - .345) * 45) ** 2)) - .18 * Math.exp(-(((p - .262) * 55) ** 2)) + .16 * Math.exp(-(((p - .55) * 16) ** 2));
  function paint(dt, frozen, t) {
    phase = (phase + dt * (urgent ? .55 : .36)) % 1; // a beat about every 2 or 3 seconds
    const tn = performance.now(), R = 12, cw = R * Math.sqrt(3), quiet = root.dataset.conMode === 'trip' ? .6 : 1;
    ripples = ripples.filter(r => tn - r.t < 1900);
    let [g, w, h] = fit(field);
    for (let row = 0, y = 0; y < h + R; row++, y += R * 1.5)
      for (let x = row % 2 ? cw / 2 : 0; x < w + cw; x += cw) {
        const dist = Math.hypot(x - w * .82, y - h * .55), rnd = Math.abs(Math.sin(x * 12.9 + y * 78.2) * 43758.5) % 1;
        let e = Math.max(0, 1 - dist / 210) * (.2 + .16 * Math.sin(t / 2400 + rnd * 6.3));
        if (!frozen) e += Math.max(0, 1 - Math.abs(dist - phase * 260) / 34) * .3 * (1 - phase);
        for (const r of ripples) { const a = (tn - r.t) / 1900; e += Math.max(0, 1 - Math.abs(Math.hypot(x - r.x, y - r.y) - a * 260) / 24) * (1 - a) * .7; }
        e *= Math.min(1, .25 + x / w) * quiet;
        g.beginPath();
        for (let i = 0; i < 6; i++) { const a = Math.PI / 3 * i - Math.PI / 2; g[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * R * .9, y + Math.sin(a) * R * .9); }
        g.closePath();
        if (e > .05) { g.fillStyle = `rgba(${look.glow},${Math.min(.55, e)})`; g.fill(); }
        g.strokeStyle = `rgba(${look.glow},.08)`; g.stroke();
      }
    [g, w, h] = fit(pulse);
    const N = 130;
    if (frozen) trace = Array.from({ length: N }, (_, i) => wave((i / 65) % 1));
    else {
      while (trace.length < N) trace.push(0);
      trace.push(wave(phase) + kick * (Math.random() - .5) * 1.3); trace.shift(); kick *= .8;
    }
    g.beginPath();
    trace.forEach((v, i) => g[i ? 'lineTo' : 'moveTo'](i / (N - 1) * w, h * .66 - v * h * .52));
    g.strokeStyle = urgent ? look.red : look.pulse; g.lineWidth = 1.8; g.lineJoin = 'round'; g.stroke();
  }
  /* Runs only when it can be seen: this theme, app in front, header on screen, no card or form over it. */
  function wake() {
    cancelAnimationFrame(raf); raf = 0;
    if (!on() || !field) return;
    readLook();
    if (still()) { paint(0, true, 0); return; }
    if (document.hidden || !visible) return;
    last = 0;
    const loop = t => {
      raf = requestAnimationFrame(loop);
      if (t - last < 40 || !$1('#show').hidden || $1('#sheet').open) return;
      const dt = last ? Math.min(.1, (t - last) / 1000) : .04; last = t; paint(dt, false, t);
    };
    raf = requestAnimationFrame(loop);
  }

  /* ---------- sound: off unless turned on in Setup ---------- */
  let ac;
  function beep(list) {
    if (!on() || !root.dataset.sfx) return;
    try {
      ac = ac || new (window.AudioContext || window.webkitAudioContext)(); ac.resume();
      list.forEach(([f, at, len]) => { const o = ac.createOscillator(), g = ac.createGain(), s = ac.currentTime + at; o.type = 'square'; o.frequency.value = f; g.gain.setValueAtTime(.03, s); g.gain.exponentialRampToValueAtTime(.0001, s + len); o.connect(g).connect(ac.destination); o.start(s); o.stop(s + len); });
    } catch { /* no sound on this device */ }
  }

  /* ---------- section doors ---------- */
  let doorTimer;
  function doors(kanji) {
    if (!on() || still() || !doorsEl) return;
    const hud = $1('#hud'), top = hud.offsetTop + hud.offsetHeight;
    doorsEl.style.top = top + 'px';
    doorsEl.style.height = Math.max(0, innerHeight - top - $1('#keys').offsetHeight) + 'px';
    doorsEl.innerHTML = `<i><span>${kanji}</span></i><i><span>${kanji}</span></i>`;
    doorsEl.classList.add('on');
    clearTimeout(doorTimer); doorTimer = setTimeout(() => doorsEl.classList.remove('on'), 720);
    beep([[520, 0, .05], [780, .06, .07]]);
  }

  /* ---------- Plan: route map ---------- */
  const JA = { Tokyo: '東京', Osaka: '大阪', Kyoto: '京都', Nara: '奈良', Nagoya: '名古屋', Sapporo: '札幌', Hokkaido: '北海道', Hiroshima: '広島', Fukuoka: '福岡', Kanazawa: '金沢', Kobe: '神戸', Yokohama: '横浜' };
  function routeMap(stops) { // [{ city, nights }] in travel order; city names must already be escaped
    if (!on() || !stops.length) return '';
    const n = stops.length, at = stops.map((_, i) => [n === 1 ? 50 : 14 + i * 72 / (n - 1), n === 1 ? 94 : i % 2 ? 50 : 138]);
    return `<div class="con-route"><div style="min-width:${n * 80}px"><svg viewBox="0 0 100 188" preserveAspectRatio="none" aria-hidden="true"><path d="${at.map((p, i) => (i ? 'L' : 'M') + p.join(' ')).join('')}"/></svg>${stops.map((s, i) =>
      `<button type="button" data-con-stop="${i}" aria-label="${s.city}, ${s.nights} night${s.nights === 1 ? '' : 's'}. Jump to its days" style="left:${at[i][0]}%;top:${at[i][1]}px"><span>${JA[s.city] ? `<b lang="ja">${JA[s.city]}</b>` : ''}${s.city}<small>${s.nights} night${s.nights === 1 ? '' : 's'}</small></span></button>`).join('')}</div></div>`;
  }

  /* ---------- Book: fare graph ---------- */
  const money = n => '$' + Math.round(n).toLocaleString('en-US');
  const dayOf = t => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const timeOf = t => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric' });
  let fare = null;
  function fareGraph(trend) { // trend(route) -> [{ t, usd }], oldest first
    fare = null;
    if (!on()) return '';
    const pts = trend(activeRoute());
    if (!pts.length) return '';
    const end = pts[pts.length - 1], before = pts[pts.length - 2], diff = before ? end.usd - before.usd : 0;
    const top = `<div class="fare-top"><div><p>Cheapest way to book</p><div class="fare-now">${money(end.usd)}</div></div>${before ? `<span class="tag ${diff < 0 ? 'down' : diff > 0 ? 'up' : ''}">${diff ? `${diff < 0 ? 'Down' : 'Up'} ${money(Math.abs(diff))}` : 'No change'}</span>` : ''}</div>`;
    if (!before) return `<article class="card con-fare">${top}<div class="fare-foot"><span>The graph starts after one more price check.</span></div></article>`;
    const lo = Math.min(...pts.map(p => p.usd)), hi = Math.max(...pts.map(p => p.usd)), flat = hi === lo;
    const xy = pts.map((p, i) => [i / (pts.length - 1) * 100, flat ? 60 : 14 + (hi - p.usd) / (hi - lo) * 88]);
    const line = xy.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(1)).join('');
    fare = { pts, xy };
    const mark = (y, v, side) => `<em style="top:${y - 17}px;${side}">${v}</em>`;
    return `<article class="card con-fare">${top}<div class="plot"><svg viewBox="0 0 100 120" preserveAspectRatio="none" role="img" aria-label="Cheapest total over the last ${pts.length} price checks, from ${money(pts[0].usd)} to ${money(end.usd)}. Lowest ${money(lo)}, highest ${money(hi)}.">
      <path class="grid" d="${flat ? 'M0 60H100' : 'M0 14H100M0 102H100'}"/><path class="area" d="${line}L100 118L0 118Z"/><path class="line" d="${line}"/></svg>
      ${flat ? '' : mark(14, 'High ' + money(hi), xy[xy.length - 1][1] > 58 ? 'right:0' : 'left:0;right:auto') + mark(121, 'Low ' + money(lo), xy[xy.length - 1][1] > 58 ? 'left:0;right:auto' : 'right:0')}<i style="left:100%;top:${xy[xy.length - 1][1]}px"></i></div>
      <div class="fare-foot"><span>${dayOf(pts[0].t)}</span><span class="fare-read">Slide along the line for each check</span><span>${dayOf(end.t)}</span></div></article>`;
  }
  function readFare(e) {
    const svg = e.target.closest?.('.con-fare svg'); if (!svg || !fare) return;
    const r = svg.getBoundingClientRect(), i = Math.max(0, Math.min(fare.pts.length - 1, Math.round((e.clientX - r.left) / r.width * (fare.pts.length - 1))));
    const box = svg.closest('.con-fare'), dot = box.querySelector('.plot > i'), p = fare.pts[i];
    dot.style.left = fare.xy[i][0] + '%'; dot.style.top = fare.xy[i][1] + 'px';
    box.querySelector('.fare-read').innerHTML = `<b>${money(p.usd)}</b>, ${timeOf(p.t)}`;
  }

  /* ---------- hooks the app calls ---------- */
  function theme() { wake(); drawDigits(); }
  const TITLE = { dates: 'Dates', plan: 'Plan', book: 'Book', wish: 'Ideas', wallet: 'Wallet', today: 'Today', map: 'Map', phrases: 'Japanese', settings: 'Setup' };
  function rendered(main, tab, note) {
    if (!on()) return;
    if (TITLE[tab]) {
      const head = document.createElement('div'); head.className = 'con-head';
      head.innerHTML = `<h1>${TITLE[tab]}</h1><span></span>`; head.lastChild.textContent = note ? note(tab) : '';
      main.prepend(head);
    }
    if (tab === 'wallet') main.querySelectorAll('.card').forEach(card => { // each card's first code gets the big button
      const b = card.querySelector('[data-show-code]'); if (!b) return;
      b.textContent = 'Show code to staff'; b.classList.remove('small'); b.classList.add('code-show');
      if (!main.querySelector('.code-show.primary')) b.classList.add('primary');
      b.closest('.code').after(b);
    });
    const hero = tab === 'dates' && main.querySelector('.card.hero'), left = hero && (hero.querySelector('.chip')?.getAttribute('aria-label') || '').match(/^(\d+) (hours|day)/);
    urgent = root.dataset.conMode === 'prep' && !!nextIsClose();
    if (left) { // time left: two bars an hour-pair in the last two days, else out of 60 days
      const k = Math.max(1, Math.min(24, Math.round(left[2] === 'hours' ? left[1] / 2 : left[1] / 60 * 24)));
      const bars = document.createElement('div'); bars.className = 'con-bars'; bars.setAttribute('aria-hidden', 'true');
      bars.innerHTML = Array.from({ length: 24 }, (_, i) => `<i${i < k ? ' class="on"' : ''}></i>`).join('');
      hero.append(bars);
    }
    if (still()) wake(); else readLook();
  }
  let nextIsClose = () => false;

  addEventListener('DOMContentLoaded', () => {
    const scr = $1('.hud-screen');
    field = document.createElement('canvas'); field.className = 'con-field';
    pulse = document.createElement('canvas'); pulse.className = 'con-pulse';
    [field, pulse].forEach(c => c.setAttribute('aria-hidden', 'true'));
    scr.prepend(field, pulse);
    seg = document.createElement('span'); seg.className = 'con-seg'; seg.setAttribute('aria-hidden', 'true');
    $1('#hud-days').before(seg);
    doorsEl = document.createElement('div'); doorsEl.className = 'con-doors'; doorsEl.setAttribute('aria-hidden', 'true');
    document.body.append(doorsEl);
    new MutationObserver(drawDigits).observe($1('#hud-days'), { childList: true, characterData: true, subtree: true });
    if ('IntersectionObserver' in window) new IntersectionObserver(e => { visible = e[e.length - 1].isIntersecting; wake(); }).observe(scr);
    if ('ResizeObserver' in window) new ResizeObserver(() => { if (on() && still()) wake(); }).observe(scr);
    document.addEventListener('pointerdown', readFare, { passive: true });
    document.addEventListener('pointermove', readFare, { passive: true });
    document.addEventListener('visibilitychange', wake);
    mq.addEventListener?.('change', wake);
    document.addEventListener('pointerdown', e => {
      if (!on()) return;
      kick = 1;
      const r = scr.getBoundingClientRect();
      if (!still()) { ripples.push({ x: e.clientX - r.left, y: Math.min(r.height, e.clientY - r.top), t: performance.now() }); if (ripples.length > 5) ripples.shift(); }
    }, { passive: true });
    document.addEventListener('click', e => {
      const b = e.target.closest('[data-con-stop]');
      if (b) { document.querySelectorAll('ol.days .bhead')[+b.dataset.conStop]?.scrollIntoView({ behavior: still() ? 'auto' : 'smooth', block: 'start' }); beep([[640, 0, .04]]); }
      else if (e.target.closest('button') && !e.target.closest('[data-tab], [data-mode]')) beep([[640, 0, .04]]);
    });
    theme();
  });
  return { theme, rendered, doors, routeMap, fareGraph, isOn: on, setNext: fn => { nextIsClose = fn; } };
})();
