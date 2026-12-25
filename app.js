/* Kanchi: offline trip companion. Plain JS, no build step, no trackers. */
'use strict';

let walletAdding = false, wishAdding = false; // fold-away add boxes (Wallet always, Ideas in Trip)
const STORE = 'kanchi.data.v1';
const SETTINGS = 'kanchi.settings.v1';
const COLLECTIONS = ['deadlines', 'tickets', 'flights', 'prices', 'hotels', 'pins', 'gear', 'plan', 'bookings', 'follows', 'routes', 'guides', 'hotelPrices', 'profile', 'priceChecks'];
/* Personal details (home city, work meetings, days off, the big event) live in the private data as profile item 'me',
   so this public code carries none of them. Anything missing falls back to neutral defaults. */
const DEVICE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
function P() {
  const me = (state && live(state.profile).find(x => x.id === 'me')) || {};
  return {
    home: me.home || 'home', homeJa: me.homeJa || '家', tz: me.tz || DEVICE_TZ, airport: me.airport || '',
    meeting: /^\d{1,2}:\d{2}$/.test(me.meeting || '') ? me.meeting : '', pto: me.pto || null,
    start: me.start || '', stay: me.stay || null, event: me.event && me.event.at ? me.event : null,
  };
}
const tripStart = () => settings.tripStart || P().start;

let state = null;
let settings = Object.assign({ repo: '', token: '', path: 'data.json', rate: 160, lastSync: 0, mode: 'auto', theme: 'auto', calm: false, sfx: false, tripStart: '' }, JSON.parse(localStorage.getItem(SETTINGS) || '{}'));
let tab = localStorage.getItem('kanchi.tab') || 'dates';

/* ---------- helpers ---------- */
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = p => p + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const now = () => Date.now();
const live = arr => (arr || []).filter(x => !x.del);
const DAY = 86400000;

function fmtLocal(iso, withTime = true) {
  if (!iso) return '';
  const d = new Date(iso);
  const o = { weekday: 'short', month: 'short', day: 'numeric' };
  if (withTime) Object.assign(o, { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleString(undefined, o);
}
function fmtJST(iso) {
  return new Date(iso).toLocaleString('en-US', { timeZone: 'Asia/Tokyo', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' in Japan';
}
function fmtDay(ymd) {
  if (!ymd) return '';
  return new Date(ymd + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
function untilParts(iso) {
  const ms = new Date(iso).getTime() - now();
  if (ms < 0) return { n: '済', u: 'past', cls: 'past', ms };
  if (ms < 48 * 3600000) return { n: Math.max(1, Math.round(ms / 3600000)), u: 'hours', cls: 'now', ms };
  const d = Math.ceil(ms / DAY);
  return { n: d, u: d === 1 ? 'day' : 'days', cls: d <= 14 ? 'soon' : '', ms };
}
/* open = still needs doing after its moment: a sale that has opened, a deadline not ticked off */
function chip(iso, open) {
  let p = untilParts(iso);
  if (open && p.ms < 0) p = open === 'sale' ? { n: '開', u: 'on sale', cls: 'open', ms: 1 } : { n: '未', u: 'to do', cls: 'open', ms: 1 };
  return `<div class="chip ${p.cls}" aria-label="${p.ms < 0 ? 'passed' : p.n + ' ' + p.u + ' left'}"><b>${p.n}</b><span>${p.u}</span></div>`;
}
function yen(n) { return '¥' + Math.round(n).toLocaleString('en-US'); }
function usd(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
function money(amount, cur) {
  const a = Number(amount);
  if (!a) return '';
  const r = Number(settings.rate) || 160;
  return cur === 'JPY' ? `${yen(a)} (about ${usd(a / r)})` : `${usd(a)} (about ${yen(a * r)})`;
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('on'), 2200);
}
/* Only web links: a javascript: or data: link saved in the data could read the sync token. */
const safeUrl = u => /^https?:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '';
const safeImg = u => /^(https?:\/\/|data:image\/(png|jpe?g|webp|gif);base64,|\.?\/?[\w-]+\/[\w./-]+$)/i.test(String(u || '').trim()) ? String(u).trim() : '';
function linkBtn(href, label) {
  href = safeUrl(href);
  return href ? `<a class="btn small" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : '';
}

/* ---------- storage ---------- */
function blank() { const s = { v: 1 }; COLLECTIONS.forEach(c => (s[c] = [])); return s; }
function saveLocal() { localStorage.setItem(STORE, JSON.stringify(state)); }
function saveSettings() { localStorage.setItem(SETTINGS, JSON.stringify(settings)); }
function commit() { saveLocal(); render(); queueSync(); }

function upsert(coll, item) {
  item.u = now();
  const arr = state[coll] || (state[coll] = []);
  const i = arr.findIndex(x => x.id === item.id);
  if (i >= 0) arr[i] = item; else arr.push(item);
  commit();
}
function remove(coll, id) {
  const it = (state[coll] || []).find(x => x.id === id);
  if (!it) return;
  Object.keys(it).forEach(k => { if (k !== 'id') delete it[k]; });
  it.del = true; it.u = now();
  commit();
}

function merge(a, b) {
  const out = { v: 1 };
  // keep lists this version doesn't know about, so an older copy of the app never drops newer data
  const lists = new Set([...COLLECTIONS, ...[a, b].flatMap(o => Object.keys(o || {}).filter(k => Array.isArray(o[k])))]);
  lists.forEach(c => {
    const m = new Map();
    [...(a?.[c] || []), ...(b?.[c] || [])].forEach(x => {
      const cur = m.get(x.id);
      if (!cur || (x.u || 0) > (cur.u || 0)) m.set(x.id, x);
    });
    out[c] = [...m.values()].sort((x, y) => (x.id < y.id ? -1 : 1));
  });
  return out;
}

/* ---------- GitHub sync (private data repo) ---------- */
const b64e = s => { const b = new TextEncoder().encode(s); let bin = ''; for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]); return btoa(bin); };
const b64d = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));
let syncing = false, syncTimer = null;

function setSync(kind, text, full) {
  $('#sync-dot').className = 'dot ' + kind;
  $('#sync-text').textContent = text;
  $('#sync-btn').title = full || text;
  $('#sync-btn').setAttribute('aria-label', full || text);
}
function syncLabel() {
  // short label for the HUD; the full sentence goes to screen readers and the tooltip
  if (!settings.token) return setSync('', 'Local', 'Saved on this device only. Set up sync in Setup.');
  if (!navigator.onLine) return setSync('', 'Offline', 'Offline. Changes sync when you\'re back online.');
  if (settings.lastSync) {
    const m = Math.round((now() - settings.lastSync) / 60000);
    const t = m < 1 ? 'Now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : new Date(settings.lastSync).toLocaleDateString([], { month: 'short', day: 'numeric' });
    return setSync('ok', t, `Synced ${m < 1 ? 'just now' : t + ' ago'}. Tap to sync again.`);
  }
  setSync('', 'Sync', 'Not synced yet. Tap to sync.');
}
function queueSync() { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 1500); }

async function gh(method, body, blob) {
  const url = `https://api.github.com/repos/${settings.repo}/` + (blob ? 'git/blobs/' + blob : `contents/${encodeURIComponent(settings.path || 'data.json')}`);
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 20000); // a weak signal shouldn't leave sync stuck
  const res = await fetch(url + (method === 'GET' ? `?t=${now()}` : ''), {
    method, cache: 'no-store', signal: ctl.signal,
    headers: { Authorization: 'Bearer ' + settings.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(e => { throw new Error(e.name === 'AbortError' ? 'GitHub didn\'t answer in time' : 'Couldn\'t reach GitHub'); }).finally(() => clearTimeout(t));
  return res;
}

async function sync(manual) {
  if (!settings.token || !settings.repo) { if (manual) toast('Add your data repo in Setup to sync'); syncLabel(); return; }
  if (!navigator.onLine) { syncLabel(); if (manual) toast('Offline. Changes are saved on this device.'); return; }
  if (syncing) return;
  syncing = true; setSync('busy', 'Sync…', 'Syncing');
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await gh('GET');
      let remote = null, sha;
      if (res.status === 200) {
        let j = await res.json(); sha = j.sha;
        if (j.encoding === 'none') { // over 1 MB GitHub leaves the text out, so ask for the file itself
          const big = await gh('GET', null, sha);
          if (!big.ok) throw new Error('GitHub said ' + big.status);
          j = await big.json();
        }
        remote = JSON.parse(b64d(j.content));
      }
      else if (res.status !== 404) throw new Error(res.status === 401 ? 'Token rejected' : res.status === 403 ? 'Token can\'t read that repo' : 'GitHub said ' + res.status);
      const merged = merge(state, remote);
      const text = JSON.stringify(merged, null, 1) + '\n';
      state = merged; saveLocal();
      if (!remote || JSON.stringify(merge(remote, null), null, 1) + '\n' !== text) {
        const put = await gh('PUT', { message: 'Update from ' + (/iPhone|Android/.test(navigator.userAgent) ? 'phone' : 'laptop'), content: b64e(text), sha });
        if (put.status === 409 || put.status === 422) continue; // someone else wrote first: re-read and merge again
        if (!put.ok) throw new Error('Save failed (' + put.status + ')');
      }
      break;
    }
    settings.lastSync = now(); saveSettings();
    syncLabel(); render();
    if (manual) toast('Synced');
  } catch (e) {
    setSync('err', 'Error', 'Sync failed. Tap to try again.');
    if (manual) toast(e.message);
  } finally { syncing = false; }
}

/* ---------- forms ---------- */
function openForm({ title, fields, value = {}, onSave, onDelete, saveLabel = 'Save' }) {
  const f = $('#sheet-form');
  f.innerHTML = `<h2>${esc(title)}</h2>` + fields.map(fd => {
    const v = value[fd.k] ?? fd.def ?? '';
    const id = 'f_' + fd.k;
    if (fd.type === 'check') return `<label class="check"><input type="checkbox" id="${id}" ${v ? 'checked' : ''}> ${esc(fd.label)}</label>`;
    if (fd.type === 'select') return `<label class="field" for="${id}">${esc(fd.label)}<select id="${id}">${fd.options.map(([ov, ol]) => `<option value="${esc(ov)}" ${String(v) === String(ov) ? 'selected' : ''}>${esc(ol)}</option>`).join('')}</select></label>`;
    if (fd.type === 'textarea') return `<label class="field" for="${id}">${esc(fd.label)}<textarea id="${id}">${esc(v)}</textarea></label>`;
    return `<label class="field" for="${id}">${esc(fd.label)}<input id="${id}" type="${fd.type || 'text'}" value="${esc(v)}" ${fd.req ? 'required' : ''} ${fd.ph ? `placeholder="${esc(fd.ph)}"` : ''} ${fd.type === 'number' ? 'inputmode="decimal" step="any"' : ''}></label>`;
  }).join('') + `<div class="sheet-actions">
      ${onDelete ? '<button type="button" class="btn danger" data-act="del">Delete</button>' : '<span></span>'}
      <span style="display:flex;gap:8px"><button type="button" class="btn" data-act="cancel">Cancel</button><button type="submit" class="btn primary" value="ok">${esc(saveLabel)}</button></span>
    </div>`;
  const dlg = $('#sheet');
  f.onsubmit = e => {
    e.preventDefault();
    const out = {};
    fields.forEach(fd => { const el = $('#f_' + fd.k, f); out[fd.k] = fd.type === 'check' ? el.checked : el.value.trim(); });
    dlg.close(); onSave(out);
  };
  f.onclick = e => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'cancel') dlg.close();
    if (a === 'del' && confirm('Delete this?')) { dlg.close(); onDelete(); }
  };
  dlg.showModal();
  const first = $('input,select,textarea', f); if (first && !value.id) first.focus();
}

/* datetime helpers for forms: edit in Japan time or local time */
function isoToInput(iso, zone) {
  if (!iso) return '';
  const d = new Date(iso);
  if (zone === 'JST') { const j = new Date(d.getTime() + 9 * 3600000); return j.toISOString().slice(0, 16); }
  const off = d.getTimezoneOffset() * 60000; return new Date(d.getTime() - off).toISOString().slice(0, 16);
}
function inputToIso(v, zone) {
  if (!v) return '';
  if (zone === 'JST') return v + ':00+09:00';
  return new Date(v).toISOString();
}
function zoneOf(iso) { return /\+09:00$/.test(iso || '') ? 'JST' : 'local'; }
const zoneField = (def) => ({ k: 'zone', label: 'That time is', type: 'select', def, options: [['JST', 'Japan time'], ['local', 'My time here']] });

/* ---------- Dates ---------- */
function enteredLine(t) {
  const picks = (t.picks || []).map(d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' }) + ' ' + shortDay(d)).join(' or ');
  return [picks ? `Entered for ${picks}.` : 'Entered.', t.resultAt ? `Results ${fmtLocal(t.resultAt)} your time.` : 'Watch your email for the results.', t.payBy ? `If you win, pay by ${fmtLocal(t.payBy)} your time.` : ''].filter(Boolean).join(' ');
}
/* Lottery entered: ask which days and when results come, then it waits on Dates for the results */
function markEntered(id) {
  const t = state.tickets.find(x => x.id === id);
  openForm({
    title: 'Entered ' + t.name,
    value: { picks: (t.picks || []).join(', '), result: isoToInput(t.resultAt, 'JST'), pay: isoToInput(t.payBy, 'JST') },
    fields: [
      { k: 'picks', label: 'Days you entered for (optional)', ph: '2027-03-26, 2027-03-27' },
      { k: 'result', label: 'Results come out (Japan time, if you know)', type: 'datetime-local' },
      { k: 'pay', label: 'Pay by, if you win (Japan time)', type: 'datetime-local' },
    ],
    onSave: v => upsert('tickets', { ...t, status: 'entered', picks: String(v.picks || '').match(/\d{4}-\d{2}-\d{2}/g) || [], resultAt: inputToIso(v.result, 'JST') || undefined, payBy: inputToIso(v.pay, 'JST') || undefined }),
  });
}
function saleLine(t) {
  const what = t.saleKind === 'lottery' ? 'Lottery entry' : t.saleKind === 'presale' ? 'Presale' : 'On sale';
  if (t.saleEnd && new Date(t.saleAt) < now() && new Date(t.saleEnd) > now()) return `${what} open now. Closes ${fmtLocal(t.saleEnd)} your time`;
  if (!t.saleEnd && new Date(t.saleAt) < now()) return `${what} since ${fmtLocal(t.saleAt)} your time`;
  return t.saleEnd ? `${what} ${fmtLocal(t.saleAt)} to ${fmtLocal(t.saleEnd)}, your time` : `${what} ${fmtLocal(t.saleAt)} your time`;
}
function allDates() {
  const items = [];
  live(state.deadlines).forEach(d => items.push({ src: 'deadline', id: d.id, title: d.title, at: d.at, done: d.done, kind: d.kind, verify: d.verify, note: d.note, link: d.link }));
  live(state.tickets).filter(t => t.status === 'entered').forEach(t => {
    if (t.resultAt) items.push({ src: 'ticket', id: t.id, title: t.name + ' lottery results', at: t.resultAt, kind: 'event', note: enteredLine(t), link: t.link, done: false, linked: true, act: 'result', until: t.payBy });
    if (t.payBy) items.push({ src: 'ticket', id: t.id, title: 'Pay for ' + t.name + ' if you won', at: t.payBy, kind: 'book', note: 'Skip this if you didn\'t win.', link: t.link, done: false, linked: true });
  });
  live(state.tickets).filter(t => t.saleAt && !['have', 'skip', 'entered'].includes(t.status) && !(t.saleEnd && new Date(t.saleAt) < now() && new Date(t.saleEnd) > now())).forEach(t =>
    items.push({ src: 'ticket', id: t.id, title: t.name + (t.saleKind === 'lottery' ? ' lottery opens' : t.saleKind === 'presale' ? ' presale' : ' sale'), at: t.saleAt, kind: 'sale', note: t.saleEnd ? `Closes ${fmtLocal(t.saleEnd)} your time. ${t.where || ''}`.trim() : t.where, link: t.link, done: false, linked: true, act: 'sale', status: t.status, until: t.when }));
  live(state.tickets).filter(t => t.saleEnd && !['have', 'skip', 'entered'].includes(t.status)).forEach(t =>
    items.push({ src: 'ticket', id: t.id, title: t.name + (t.saleKind === 'lottery' ? ' lottery closes' : ' sale ends'), at: t.saleEnd, kind: 'sale', note: [t.city ? 'In ' + t.city + '.' : '', new Date(t.saleAt) < now() ? 'Open now.' : '', 'Last chance to get in. Details in Book > Tickets.'].filter(Boolean).join(' '), link: t.link, done: false, linked: true, act: 'sale', status: t.status }));
  live(state.hotels).filter(h => h.cancelBy && h.status === 'booked').forEach(h =>
    items.push({ src: 'hotel', id: h.id, title: 'Cancel by: ' + h.name, at: h.cancelBy, kind: 'book', note: 'Check the price once more before this.', link: h.link, done: false, linked: true }));
  // a ticket sale already listed as its own deadline (same moment) shows once
  const seen = new Set();
  return items.filter(i => { const k = i.at + '|' + (i.link || i.title); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => new Date(a.at) - new Date(b.at));
}

/* still needs doing even though its moment has passed (until the show or pay-by date is gone) */
function isOpen(i) {
  if (i.done || new Date(i.at).getTime() > now()) return false;
  if (i.until && new Date(i.until).getTime() < now()) return false;
  if (i.act === 'sale') return !/ends$|closes$/.test(i.title);
  if (i.act === 'result') return true;
  return i.src === 'deadline' && i.kind !== 'event';
}
function dateActs(i) {
  if (i.act === 'result') return !isOpen(i) ? '' : `<button class="btn small primary" data-won="${i.id}">I won</button><button class="btn small" data-lost="${i.id}">Didn't win</button>`;
  if (i.act !== 'sale') return '';
  if (i.status === 'lottery') return `<button class="btn small primary" data-entered="${i.id}">I entered</button><button class="btn small" data-tskip="${i.id}">Skip it</button>`;
  return `<button class="btn small primary" data-got="${i.id}">Got tickets</button><button class="btn small" data-tskip="${i.id}">Skip it</button>`;
}
function viewDates() {
  const showDone = localStorage.getItem('kanchi.showDone') === '1';
  const list = allDates();
  // an opened sale, a lottery result or an unticked to-do stays up next until it's dealt with
  const isUp = i => !i.done && (new Date(i.at).getTime() > now() - DAY || isOpen(i));
  const upcoming = list.filter(isUp);
  const rest = list.filter(i => !isUp(i));
  const card = i => `
    <article class="card ${i.done ? 'done' : ''}">
      <div class="row">
        ${chip(i.at, isOpen(i) && (i.act || 'todo'))}
        <div class="grow">
          <h3>${esc(i.title)}${i.act === 'sale' && !/ends$|closes$/.test(i.title) && new Date(i.at) < now() ? ': open now' : ''}</h3>
          <div class="meta">${esc(fmtLocal(i.at))}${zoneOf(i.at) === 'JST' ? ' your time. ' + esc(fmtJST(i.at)) : ''}</div>
          <div>${i.verify ? '<span class="tag verify">needs checking</span>' : ''}${i.linked ? `<span class="tag">from ${i.src === 'ticket' ? 'Tickets' : 'Hotels'}</span>` : ''}</div>
          ${i.note ? `<p class="note">${esc(i.note)}</p>` : ''}
          <div class="actions">
            ${linkBtn(i.link, 'Open site')}
            ${i.src === 'deadline' ? `<button class="btn small" data-done="${i.id}">${i.done ? 'Not done' : 'Done'}</button><button class="btn small" data-edit-d="${i.id}">Edit</button>` : `${dateActs(i)}<button class="btn small" data-goto="book" data-seg-go="${i.src === 'ticket' ? 'tickets' : 'hotels'}">View</button>`}
          </div>
        </div>
      </div>
    </article>`;
  return `
    <div class="toolbar">
      <button class="btn" data-ics>Add all to calendar</button>
      <button class="btn primary" data-add-d>Add a date</button>
    </div>
    ${upcoming.length ? '<p class="eyebrowless">Up next</p>' + card(upcoming[0]).replace('class="card ', 'class="card hero ') + (upcoming.length > 1 ? '<p class="eyebrowless">After that</p>' + upcoming.slice(1).map(card).join('') : '') : '<div class="empty">Nothing coming up. Add a sale date or a booking deadline.</div>'}
    ${rest.length ? `<button class="btn small" data-toggle-done style="margin:4px 4px 10px">${showDone ? 'Hide' : 'Show'} done and past (${rest.length})</button>${showDone ? rest.map(card).join('') : ''}` : ''}`;
}

function editDeadline(id) {
  const d = id ? state.deadlines.find(x => x.id === id) : { id: uid('d'), kind: 'todo', at: '' };
  const zone = d.at ? zoneOf(d.at) : 'local';
  openForm({
    title: id ? 'Edit date' : 'Add a date',
    value: { ...d, when: isoToInput(d.at, zone) },
    fields: [
      { k: 'title', label: 'What', req: true },
      { k: 'when', label: 'When', type: 'datetime-local', req: true },
      zoneField(zone),
      { k: 'kind', label: 'Type', type: 'select', options: [['sale', 'Tickets go on sale'], ['book', 'Book by'], ['todo', 'To do'], ['event', 'Event']] },
      { k: 'link', label: 'Link', type: 'url', ph: 'https://' },
      { k: 'note', label: 'Notes', type: 'textarea' },
      { k: 'verify', label: 'Still needs checking', type: 'check' },
    ],
    onSave: v => upsert('deadlines', { ...d, title: v.title, at: inputToIso(v.when, v.zone), kind: v.kind, link: v.link, note: v.note, verify: v.verify }),
    onDelete: id ? () => remove('deadlines', id) : null,
  });
}

function icsExport() {
  const pad = n => String(n).padStart(2, '0');
  const stamp = d => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
  const fold = s => s.replace(/[\\,;]/g, m => '\\' + m).replace(/\n/g, '\\n');
  const items = allDates().filter(i => !i.done && new Date(i.at).getTime() > now());
  const ev = items.map(i => {
    const s = new Date(i.at), e = new Date(s.getTime() + 30 * 60000);
    return ['BEGIN:VEVENT', `UID:${i.id}@kanchi`, `DTSTAMP:${stamp(new Date())}`, `DTSTART:${stamp(s)}`, `DTEND:${stamp(e)}`,
      `SUMMARY:${fold(i.title)}`, `DESCRIPTION:${fold([i.note, i.link].filter(Boolean).join('\n'))}`, i.link ? `URL:${i.link}` : '',
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${fold(i.title)}`, 'TRIGGER:-P1D', 'END:VALARM',
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${fold(i.title)}`, 'TRIGGER:-PT30M', 'END:VALARM', 'END:VEVENT'].filter(Boolean).join('\r\n');
  });
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Kanchi//EN', 'CALSCALE:GREGORIAN', ...ev, 'END:VCALENDAR'].join('\r\n');
  download('japan-trip-dates.ics', ics, 'text/calendar');
  toast(`${items.length} dates exported, each with a reminder a day and 30 minutes before`);
}
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/* ---------- Flights ---------- */
const FLIGHT_TIPS = [
  'Turn on price tracking in Google Flights for your exact dates. It emails you when the price moves. Log the good ones here so you can see the trend on your phone.',
  'Compare a plain round trip to Tokyo with an open-jaw (into Tokyo, home from Osaka). Use Multi-city in Google Flights. Open-jaw is often close in price and saves a day of backtracking.',
  'Use Matrix (ITA) to see which fares allow changes and what they cost, then book on the airline\'s own site. Changes and refunds are far easier than through a third-party agent.',
  'For flights leaving the US, you can cancel for free within 24 hours if you book at least 7 days out. Use that to grab a good fare while you think.',
  'Check the fare class before paying. Basic economy on long-haul usually means no changes and no seat choice, which matters if your dates may shift.',
  'Pay in dollars, and decline any offer to convert currency at checkout. Use a card with no foreign transaction fee.',
];
function gfUrl(legs) {
  const [a, b] = legs;
  if (legs.length === 2 && a[0] === b[1] && a[1] === b[0]) return `https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights from ${a[0]} to ${a[1]} on ${a[2]} through ${b[2]}`)}`;
  return null;
}
const gfLeg = l => `https://www.google.com/travel/flights?q=${encodeURIComponent(`One way flights from ${l[0]} to ${l[1]} on ${l[2]}`)}`;
function ssUrl(legs) {
  const d = s => s.slice(2).replace(/-/g, '');
  const [a, b] = legs;
  if (legs.length === 2 && a[0] === b[1] && a[1] === b[0]) return `https://www.skyscanner.com/transport/flights/${a[0].toLowerCase()}/${a[1].toLowerCase()}/${d(a[2])}/${d(b[2])}/`;
  return null;
}

function windowDays(f) {
  if (!f.window) return [];
  const out = [], end = new Date(f.window[1] + 'T12:00:00');
  for (let d = new Date(f.window[0] + 'T12:00:00'); d <= end; d.setDate(d.getDate() + 1)) out.push(d.toLocaleDateString('en-CA'));
  return out;
}
// Latest known fare for each departure day of a window watch.
function dayFares(f) {
  const best = {};
  for (const p of live(state.prices)) {
    if (p.flight !== f.id || !p.day) continue;
    if (!best[p.day] || p.u > best[p.day].u) best[p.day] = p;
  }
  const tried = {}; // the checker's last try per day: 'ok', 'none' (nothing fits the rules) or 'failed' (Google refused)
  for (const c of live(state.priceChecks || [])) if (c.flight === f.id && c.day) tried[c.day] = c;
  return windowDays(f).map(d => {
    const c = tried[d], p = best[d] || null;
    // a newer "nothing fits" outranks an older price, which may be a fare that no longer exists
    return c && c.result === 'none' && (!p || c.u > p.u) ? { day: d, p: null, check: c } : { day: d, p, check: c };
  });
}
const waitLabel = c => !c ? 'waiting' : c.result === 'none' ? 'no fare fits (1 stop, layovers under 4h)' : c.result === 'failed' ? 'Google refused, trying again next run' : 'waiting';
function cheapestDay(f) {
  const got = dayFares(f).filter(x => x.p);
  return got.length ? got.reduce((a, b) => (b.p.price < a.p.price ? b : a)) : null;
}
function viewCombo(watches) {
  const outs = watches.filter(f => f.window && f.leg === 'out').map(f => [f, cheapestDay(f)]).filter(x => x[1]);
  const backs = watches.filter(f => f.window && f.leg === 'back').map(f => [f, cheapestDay(f)]).filter(x => x[1]);
  if (!outs.length || !backs.length) return '';
  const [of, od] = outs.reduce((a, b) => (b[1].p.price < a[1].p.price ? b : a));
  const rows = backs.map(([bf, bd]) => `<li><span>${esc(bf.name)} <span class="meta">${esc(fmtDay(od.day))} to ${esc(fmtDay(bd.day))}</span></span><b>${usd(od.p.price + bd.p.price)}</b></li>`).join('');
  const rts = watches.filter(f => !f.window).map(f => {
    const last = live(state.prices).filter(p => p.flight === f.id).sort((a, b) => b.u - a.u)[0];
    const t = planTrips(activeRoute()).find(x => x.f.id === f.id);
    if (f.auto === 'plan' && !t) return ''; // another draft's dates
    const train = t && t.trains.length ? `, plus train ${t.trains.map(x => `${x.from} to ${x.to} ${usdText(x.yen)}`).join(', ')}` : '';
    return last ? `<li><span>${esc(f.name)} <span class="meta">one ticket, ${esc(fmtDay(f.legs[0][2]))} to ${esc(fmtDay(f.legs[1] ? f.legs[1][2] : ''))}${esc(train)}</span></span><b>${usd(t ? t.total : last.price)}</b></li>` : '';
  }).join('');
  return `<article class="card hero"><h3>Best pair now</h3>
    <div class="meta">Cheapest way out: ${esc(fmtDay(od.day))}, ${usd(od.p.price)}${od.p.airline ? ', ' + esc(od.p.airline) : ''}. Add a way home:</div>
    <ul class="prices">${rows}${rts}</ul></article>`;
}
function viewWindow(f) {
  const days = dayFares(f), low = cheapestDay(f);
  const leg = f.legs[0];
  const max = Math.max(...days.filter(x => x.p).map(x => x.p.price), 1);
  return `<article class="card">
    <h3>${esc(f.name)}</h3>
    <div class="meta">${esc(leg[0])} to ${esc(leg[1])}, any day ${esc(fmtDay(f.window[0]))} to ${esc(fmtDay(f.window[1]))}${lastChecked(f.id) ? `<br>${esc(checkedLine(f.id))}` : ''}</div>
    <div class="row" style="margin-top:8px">
      <div class="grow"><div class="meta">Cheapest day</div><div class="big-price">${low ? usd(low.p.price) : '—'}</div><div class="meta">${low ? esc(fmtDay(low.day)) : 'Not checked yet'}</div></div>
      <div class="grow"><div class="meta">Budget</div><div class="big-price">${f.target ? usd(f.target) : '—'}</div></div>
    </div>
    <ol class="days">${days.map(({ day, p, check }) => `<li class="${p && low && p.price === low.p.price ? 'best' : ''}${p && f.target && p.price <= f.target ? ' under' : ''}">
      <a href="${p ? esc(p.link || gfLeg([leg[0], leg[1], day])) : esc(gfLeg([leg[0], leg[1], day]))}" target="_blank" rel="noopener">
        <span class="d">${esc(fmtDay(day))}</span>
        <span class="bar"><i style="width:${p ? Math.round(p.price / max * 100) : 0}%"></i></span>
        <b>${p ? usd(p.price) : '—'}</b>
        <span class="meta">${p ? esc((p.airline || '') + (p.note ? ', ' + p.note.replace(/^auto, /, '') : '')) : esc(waitLabel(check))}${p ? altLines({ ...p, stops: p.stops ?? 1 }) : ''}</span>
      </a></li>`).join('')}</ol>
    ${f.note ? `<p class="note">${esc(f.note)}</p>` : ''}
    <div class="actions"><button class="btn small" data-edit-f="${f.id}">Edit</button></div>
  </article>`;
}
// Faster or preferred options the checker saw beside the cheapest fare: nonstop, and ANA/JAL (Adam's preference).
const altLines = p => [p.nonstop && p.stops ? `Nonstop ${usd(p.nonstop.price)} (+${usd(p.nonstop.price - p.price)}), ${esc(p.nonstop.airline)}${p.nonstop.hours ? ', ' + p.nonstop.hours + 'h' : ''}` : '',
  p.japan ? `ANA/JAL ${usd(p.japan.price)} (+${usd(p.japan.price - p.price)}), ${esc(p.japan.airline)}, ${p.japan.stops ? p.japan.stops + ' stop' : 'nonstop'}${p.japan.hours ? ', ' + p.japan.hours + 'h' : ''}` : ''].filter(Boolean).map(t => '<br>' + t).join('');
// When the price checker last looked: every lookup (found a fare or not) leaves a priceChecks item.
function lastChecked(fid) {
  const us = live(state.priceChecks || []).filter(c => !fid || c.flight === fid).map(c => c.u || 0);
  return us.length ? Math.max(...us) : 0;
}
function agoText(ms) {
  const m = Math.round((now() - ms) / 60000);
  if (m < 60) return m <= 1 ? 'just now' : `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 36 ? `${h}h ago` : `${Math.round(h / 24)} days ago`;
}
function checkedLine(fid) {
  const t = lastChecked(fid);
  if (!t) return 'Not checked yet';
  const when = new Date(t).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return `Last checked ${when} (${agoText(t)})` + (now() - t > 20 * 3600000 ? '. That\'s overdue: the Mac that runs the checks may be off or asleep.' : '');
}
/* "Ways to book" for the active draft (Adam, Dec 22): what to book, what it costs in all, who flies each way.
   Grouped ANA/JAL first, then other airlines, then United (kept, as last choice). */
const TIERS = ['ANA / JAL', 'Other airlines', 'United'];
const tierOf = names => { const n = String(names || '').split(/,\s*/).filter(Boolean); if (n.length && n.every(x => /^(ANA|JAL|All Nippon Airways|Japan Airlines)$/.test(x))) return 0; return n.some(x => /United/.test(x)) ? 2 : 1; };
const legText = l => l ? `${l.airline || '?'}, ${l.stops ? l.stops + ' stop' + (l.via && l.via.length ? ' in ' + l.via.join(', ') : '') : 'nonstop'}${l.hours ? ', ' + l.hours + 'h' : ''}` : 'see Google';
function priceOptions(p) {
  // every airline-tier option saved with a price, falling back to the one cheapest fare for older prices
  const opts = p.options && p.options.length ? p.options : [{ tier: tierOf(p.airline), price: p.price, airline: p.airline, stops: p.stops, hours: p.hours, note: (p.note || '').replace(/^auto, /, '') },
    ...(p.japan ? [{ ...p.japan, tier: tierOf(p.japan.airline) }] : [])];
  return opts.map(o => ({ ...o, tier: o.tier ?? tierOf(o.airline) }));
}
function waysToBook(r) {
  if (!r) return [];
  const bs = sortedBlocks(r), leave = r.leave || (bs[0] && ymdAdd(bs[0].from, -1)), end = bs.length ? bs[bs.length - 1].to : null;
  const ways = [];
  for (const t of planTrips(r)) {
    const train = t.trains.map(x => ({ text: `Train ${x.from} to ${x.to}`, usd: usdOf(x.yen) }));
    for (const o of priceOptions(t.p)) {
      const legs = o.legs || [];
      ways.push({ kind: t.oj ? `Open-jaw, ${t.port}` : `Round trip ${PORT_CITY[t.f.legs[0][1]] || t.f.legs[0][1]}`, tier: o.tier, fare: o.price,
        total: o.price + train.reduce((a, x) => a + x.usd, 0),
        out: legs[0] ? legText(legs[0]) : /; home /.test(o.note || '') ? o.note.split('; home ')[0].replace(/^out /, '') : `${o.airline}, ${o.stops ? o.stops + ' stop' : 'nonstop'}`,
        home: legs[1] ? legText(legs[1]) : /; home /.test(o.note || '') ? o.note.split('; home ')[1] : 'not read yet: pick it on Google after the way out', train, link: t.p.link, at: t.p.u });
    }
  }
  // two one-ways on the draft's own days
  const day = (leg, d) => live(state.flights).filter(f => f.leg === leg && f.window && f.window[0] <= d && d <= f.window[1])
    .map(f => dayFares(f).find(x => x.day === d && x.p)).filter(Boolean).map(x => x.p);
  const outs = leave ? day('out', leave) : [], homes = end ? day('back', end) : [];
  for (const po of outs) for (const ph of homes) {
    const pairs = {};
    for (const a of priceOptions(po)) for (const b of priceOptions(ph)) {
      const t = Math.max(a.tier, b.tier);
      if (!pairs[t] || a.price + b.price < pairs[t].fare) pairs[t] = { a, b, fare: a.price + b.price };
    }
    const hf = live(state.flights).find(f => f.id === ph.flight), city = hf ? PORT_CITY[hf.legs[0][0]] : null;
    const train = [trainTo(bs[bs.length - 1].city, city)].filter(Boolean).map(x => ({ text: `Train ${x.from} to ${x.to}`, usd: usdOf(x.yen) }));
    for (const [t, x] of Object.entries(pairs)) ways.push({ kind: `Two one-ways, home from ${city || '?'}`, tier: +t, fare: x.fare, total: x.fare + train.reduce((a, y) => a + y.usd, 0),
      out: `${x.a.airline}, ${x.a.note || (x.a.stops ? x.a.stops + ' stop' : 'nonstop')}`, home: `${x.b.airline}, ${x.b.note || (x.b.stops ? x.b.stops + ' stop' : 'nonstop')}`, train, link: null, at: Math.min(po.u, ph.u) });
  }
  // keep the cheapest of each kind per tier
  const seen = {};
  return ways.sort((a, b) => a.total - b.total).filter(w => { const k = w.tier + '|' + w.kind; if (seen[k]) return false; seen[k] = 1; return true; });
}
/* The cheapest way to book this draft after each price check, oldest first. It replays the saved prices
   through waysToBook, so the last point always matches the card below it. */
let trendCache = { key: '', pts: [] };
function fareTrend(r, most = 16) {
  if (!r) return [];
  const prices = state.prices, checks = state.priceChecks, all = live(prices).filter(p => p.u).map(p => p.u).sort((a, b) => a - b);
  const key = [r.id, r.u, all.length, all[all.length - 1], live(state.flights).length, settings.rate].join('|');
  if (trendCache.key === key) return trendCache.pts;
  const ends = all.filter((u, i) => i === all.length - 1 || all[i + 1] - u > 2 * 3600000); // one check = a burst of lookups
  const pts = [];
  try {
    for (const t of ends.slice(-most)) {
      state.prices = prices.filter(p => (p.u || 0) <= t);
      if (checks) state.priceChecks = checks.filter(c => (c.u || 0) <= t);
      const w = waysToBook(r)[0];
      if (w) pts.push({ t, usd: Math.round(w.total) });
    }
  } finally { state.prices = prices; if (checks) state.priceChecks = checks; }
  trendCache = { key, pts };
  return pts;
}
function viewWays(r) {
  const ways = waysToBook(r);
  if (!r) return '';
  if (!ways.length) return `<article class="card hero"><h3>Ways to book</h3><div class="meta">No prices yet for the ${esc(r.name)} draft's dates. The next check adds them.</div></article>`;
  const cheapest = Math.min(...ways.map(w => w.total));
  const group = t => {
    const ws = ways.filter(w => w.tier === t).slice(0, 2);
    if (!ws.length) return '';
    return `<h4 class="tier">${esc(TIERS[t])}</h4><ul class="ways">${ws.map(w => `<li>
      <div class="way-top"><span>${esc(w.kind)}</span><b>${usd(w.total)}</b></div>
      <div class="meta">Out: ${esc(w.out)}<br>Home: ${esc(w.home)}${w.train.map(x => `<br>${esc(x.text)}: about ${usd(x.usd)} (in the total)`).join('')}${w.total > cheapest ? `<br>+${usd(w.total - cheapest)} over the cheapest way` : '<br>Cheapest way'}</div>
      ${w.link ? `<a class="btn small" href="${esc(w.link)}" target="_blank" rel="noopener">Open on Google</a>` : ''}
    </li>`).join('')}</ul>`;
  };
  return `<article class="card hero"><h3>Ways to book: ${esc(r.name)}</h3>
    <div class="meta">Out ${esc(fmtDay(r.leave || ''))}, home ${esc(fmtDay(sortedBlocks(r).slice(-1)[0]?.to || ''))}. Totals are for one adult, economy, with any train you'd need to get back to the airport.</div>
    ${[0, 1, 2].map(group).join('')}</article>`;
}
function viewFlights() {
  const watches = live(state.flights);
  const card = f => {
    if (f.window) return viewWindow(f);
    const legs = f.legs || [];
    const log = live(state.prices).filter(p => p.flight === f.id).sort((a, b) => b.date.localeCompare(a.date) || (b.u - a.u));
    const low = log.length ? Math.min(...log.map(p => +p.price)) : null;
    const last = log[0];
    const gf = gfUrl(legs), ss = ssUrl(legs);
    return `<article class="card">
      <h3>${esc(f.name)}</h3>
      <div class="meta">${legs.map(l => `${esc(l[0])} to ${esc(l[1])}, ${esc(fmtDay(l[2]))}`).join('<br>')}${lastChecked(f.id) ? `<br>${esc(checkedLine(f.id))}` : ''}</div>
      <div class="row" style="margin-top:8px">
        <div class="grow"><div class="meta">Latest</div><div class="big-price">${last ? usd(last.price) : '—'}</div></div>
        <div class="grow"><div class="meta">Lowest seen</div><div class="big-price">${low != null ? usd(low) : '—'}</div></div>
        <div class="grow"><div class="meta">Budget</div><div class="big-price">${f.target ? usd(f.target) : '—'}</div></div>
      </div>
      ${f.note ? `<p class="note">${esc(f.note)}</p>` : ''}
      ${log.length ? `<ul class="prices">${log.slice(0, 6).map((p, i) => {
        const prev = log[i + 1]; const diff = prev ? p.price - prev.price : 0;
        return `<li><span>${esc(fmtDay(p.date))}${p.airline ? ', ' + esc(p.airline) : ''}${p.note ? ` <span class="meta">${esc(p.note)}${altLines(p)}</span>` : ''}</span><span><b>${usd(p.price)}</b> ${diff ? `<span class="${diff > 0 ? 'up' : 'down'}">${diff > 0 ? '+' : '−'}${usd(Math.abs(diff))}</span>` : ''} <button class="btn small" data-edit-p="${p.id}" aria-label="Edit price">✎</button></span></li>`;
      }).join('')}</ul>` : ''}
      <div class="actions">
        <button class="btn small primary" data-log="${f.id}">Log a price</button>
        ${gf ? linkBtn(gf, 'Google Flights') : legs.map((l, i) => linkBtn(gfLeg(l), `Leg ${i + 1} on Google`)).join('')}
        ${ss ? linkBtn(ss, 'Skyscanner') : ''}
        <button class="btn small" data-edit-f="${f.id}">Edit</button>
      </div>
    </article>`;
  };
  return `
    <p class="intro"><b class="${now() - lastChecked() > 20 * 3600000 ? 'warn' : ''}">${esc(checkedLine())}.</b> Checked for you every 8 hours. Tap a day to open that search. You get an email when a fare hits a new low under budget.</p>
    ${window.KanchiConsole?.fareGraph(fareTrend) || ''}
    ${viewWays(activeRoute())}
    <details class="tips"><summary>Every date and route</summary><div class="fold-body">
    ${viewCombo(watches)}
    ${watches.map(card).join('') || '<div class="empty">No routes yet.</div>'}
    </div></details>
    <div class="toolbar"><button class="btn primary" data-add-f>Watch a route</button></div>
    <div class="linkrow">${linkBtn('https://matrix.itasoftware.com/', 'Matrix (fare rules)')}${linkBtn('https://www.google.com/travel/flights', 'Google Flights')}${linkBtn('https://www.aerolopa.com/', 'AeroLOPA seat maps')}</div>
    <details class="tips"><summary>Ways to pay less</summary><ol>${FLIGHT_TIPS.map(t => `<li>${esc(t)}</li>`).join('')}</ol></details>`;
}

function editFlight(id) {
  const f = id ? state.flights.find(x => x.id === id) : { id: uid('f'), legs: [[P().airport, 'HND', ''], ['HND', P().airport, '']] };
  const [a = ['', '', ''], b = ['', '', '']] = f.legs || [];
  openForm({
    title: id ? 'Edit route' : 'Watch a route',
    value: { name: f.name, target: f.target, note: f.note, a0: a[0], a1: a[1], a2: a[2], w1: f.window ? f.window[1] : '', b0: b[0], b1: b[1], b2: b[2] },
    fields: [
      { k: 'name', label: 'Name', req: true, ph: 'Round trip Tokyo' },
      { k: 'a0', label: 'Going: from (airport code)', req: true, ph: 'LAX' }, { k: 'a1', label: 'Going: to', req: true, ph: 'HND' }, { k: 'a2', label: 'Going: date (or first day of a range)', type: 'date', req: true },
      { k: 'w1', label: 'Last day of the range (leave empty for one date)', type: 'date' },
      { k: 'b0', label: 'Coming home: from (leave empty for one way)', ph: 'HND or KIX' }, { k: 'b1', label: 'Coming home: to', ph: 'LAX' }, { k: 'b2', label: 'Coming home: date', type: 'date' },
      { k: 'target', label: 'Budget in dollars', type: 'number' },
      { k: 'note', label: 'Notes', type: 'textarea' },
    ],
    onSave: v => {
      const legs = [[v.a0.toUpperCase(), v.a1.toUpperCase(), v.a2]];
      const win = v.w1 && v.w1 > v.a2 ? [v.a2, v.w1] : null;
      if (!win && v.b0 && v.b1 && v.b2) legs.push([v.b0.toUpperCase(), v.b1.toUpperCase(), v.b2]);
      const g = { ...f, name: v.name, legs, target: Number(v.target) || null, note: v.note };
      if (win) g.window = win; else delete g.window;
      upsert('flights', g);
    },
    onDelete: id ? () => remove('flights', id) : null,
  });
}
function editPrice(flightId, priceId) {
  const p = priceId ? state.prices.find(x => x.id === priceId) : { id: uid('pr'), flight: flightId, date: new Date().toLocaleDateString('en-CA') };
  openForm({
    title: priceId ? 'Edit price' : 'Log a price',
    value: p,
    fields: [
      { k: 'price', label: 'Price in dollars', type: 'number', req: true },
      { k: 'date', label: 'Seen on', type: 'date', req: true },
      { k: 'airline', label: 'Airline', ph: 'ANA, JAL, United…' },
      { k: 'note', label: 'Notes', ph: 'Nonstop, basic economy, via Google Flights…' },
    ],
    onSave: v => upsert('prices', { ...p, price: Number(v.price), date: v.date, airline: v.airline, note: v.note }),
    onDelete: priceId ? () => remove('prices', priceId) : null,
  });
}

/* ---------- Hotels ---------- */
const HOTEL_TIPS = [
  'Book a free-cancellation room now for the Mar 20–22 holiday weekend, then keep checking. If the price drops, book the cheaper one and cancel the first. Booked rooms with a cancel-by date show up on your Dates list.',
  'Compare on Google Hotels or CozyCozy, then check the hotel\'s own site. Japanese chains often price their own site the same or lower, and member rates are usually free to join.',
  'Japanese sites often quote per person, not per room. Make sure the search is set to 1 guest so prices line up.',
  'Business hotel chains with a real desk: APA, Toyoko Inn, Dormy Inn (public bath and free late-night ramen), Sotetsu Fresa Inn, Super Hotel. Check room size in square meters before booking a work base.',
  'Stations on the yellow JR Chūō-Sōbu line (Akihabara, Asakusabashi, Iidabashi) reach most of your Tokyo list without transfers and usually cost less than Shinjuku or Shibuya.',
  'Pay in yen when a site offers to convert to dollars. The site\'s exchange rate is almost always worse than your card\'s.',
];
const stayDefault = () => P().stay || [tripStart(), tripStart() && ymdAdd(tripStart(), 2)];
/* Where you'd sleep in a city, per the draft you're using: unbooked hotels follow it */
function planStay(city = 'Tokyo') {
  const r = activeRoute(), b = r && sortedBlocks(r).find(x => x.city === city);
  return b ? [b.from, b.to] : stayDefault();
}
function syncHotelDates() {
  const [a, b] = planStay('Tokyo'); let n = 0;
  live(state.hotels).forEach(h => {
    if (h.status === 'booked' || h.ownDates || (h.city && h.city !== 'Tokyo')) return;
    if (h.checkIn !== a || h.checkOut !== b) { h.checkIn = a; h.checkOut = b; h.u = now(); n++; }
  });
  return n;
}
function cozyUrl(q, h = {}) {
  const [sa, sb] = planStay('Tokyo');
  const a = h.checkIn || sa, b = h.checkOut || sb;
  return `https://www.cozycozy.com/us/search/${encodeURIComponent(q)}/${a}/${b}/1-1-0/results?filters=t:$hotel`;
}
function researchText() {
  const list = live(state.hotels).filter(h => h.research === 'pending');
  return 'Research these hotels for my Kanchi list:\n' + list.map(h => `- ${h.name}${h.link && h.link !== h.name ? ' (' + h.link + ')' : ''}${h.checkIn ? `, ${h.checkIn} to ${h.checkOut}` : ''}`).join('\n');
}
function hotelInfo(h) {
  const i = h.info;
  if (!i) return '';
  const list = (t, xs) => xs && xs.length ? `<div class="meta">${t}</div><ul class="plain">${xs.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
  const row = (t, x) => x ? `<p class="note"><b>${t}</b> ${esc(x)}</p>` : '';
  return `${i.summary ? `<p class="note">${esc(i.summary)}</p>` : ''}
    ${i.fit ? `<p class="note"><b>Verdict:</b> ${esc(i.fit)}</p>` : ''}
    ${i.price ? `<div class="stat"><div><div class="meta">Per night, ${esc(i.price.dates || 'Mar 20–22 weekend')} rate</div><div class="big-price">${i.price.low ? (i.price.currency === 'USD' ? usd(i.price.low) : yen(i.price.low)) : '—'}</div></div>
      <div><div class="meta">Guest score</div><div class="val">${esc(i.rating || '—')}</div></div></div>` : ''}
    <details class="more"><summary>More about this hotel</summary>
    ${i.price && i.price.note ? `<p class="meta">${esc(i.price.note)}</p>` : ''}
    ${row('Getting there:', (i.stations || []).map(s => `${s.name} ${s.walk} min walk${s.lines ? ' (' + s.lines + ')' : ''}`).join(', '))}
    ${row('To the event:', i.toArena)}
    ${row('Work setup:', i.work)}${row('Room:', i.room)}${row('Extras:', i.bath)}${row('Cancelling:', i.cancel)}
    ${list('Guests like', i.pros)}${list('Guests complain about', i.cons)}
    ${h.researchedAt ? `<p class="meta">Checked ${esc(fmtDay(new Date(h.researchedAt).toLocaleDateString('en-CA')))}</p>` : ''}</details>`;
}
/* Daily Rakuten Travel price for a saved or booked hotel's dates, and whether rebooking would save money */
function hotelWatch(h) {
  const w = live(state.hotelPrices).find(x => x.hotel === h.id);
  if (!w) return h.saved || h.status === 'booked' ? '<p class="meta">Price watch: starts once the Rakuten key is set up.</p>' : '';
  if (w.error) return `<p class="meta">Price watch: ${esc(w.error)}</p>`;
  const nights = (w.stay && w.stay[0] === h.checkIn && w.stay[1] === h.checkOut) ? '' : ' (for the old dates; updates tomorrow)';
  if (!w.total) return `<p class="meta">Price watch: ${w.soldOut?.length ? 'no rooms left on Rakuten for ' + w.soldOut.map(fmtDay).join(', ') : 'no price yet'}${nights}.</p>`;
  const n = Math.max(1, (w.nights || []).length);
  const paid = h.status === 'booked' && h.price && (h.cur || 'JPY') === 'JPY' ? Number(h.price) * n : 0;
  const save = paid ? paid - w.total : 0;
  const hist = (w.history || []).map(x => x[1]);
  const trend = hist.length > 1 ? (w.total < hist[hist.length - 2] ? ' ▼' : w.total > hist[hist.length - 2] ? ' ▲' : '') : '';
  return `<div class="watch ${save >= 2000 ? 'deal' : ''}">
    <div><span class="meta">Rakuten today, ${n} night${n > 1 ? 's' : ''}</span><b>${yen(w.total)}${trend}</b></div>
    ${w.low ? `<div><span class="meta">Lowest seen</span><b>${yen(w.low)}</b></div>` : ''}
    ${paid ? `<div><span class="meta">You paid</span><b>${yen(paid)}</b></div>` : ''}
    ${save >= 2000 ? `<p class="note"><b>Rebook and save ${yen(save)}.</b> Book the new rate first, then cancel the old one${h.cancelBy ? ' before ' + esc(fmtLocal(h.cancelBy)) : ''}.</p>` : ''}
    ${linkBtn(`https://travel.rakuten.co.jp/HOTEL/${w.rakutenNo}/`, 'Rakuten page')}
    <span class="meta">${esc(w.rakutenName || '')}${w.checkedAt ? '. Checked ' + esc(fmtLocal(w.checkedAt)) : ''}</span>
  </div>`;
}
function viewHotels() {
  const hs = live(state.hotels).sort((a, b) => (a.status === 'booked' ? -1 : 0) - (b.status === 'booked' ? -1 : 0) || (a.info?.price?.low || 1e9) - (b.info?.price?.low || 1e9));
  const pending = hs.filter(h => h.research === 'pending');
  const filt = localStorage.getItem('kanchi.hotelFilter') || 'all', only = filt === 'saved';
  const passed = hs.filter(h => h.passed);
  const bookedN = hs.filter(h => h.status === 'booked').length;
  const shown = filt === 'passed' ? passed : hs.filter(h => !h.passed && h.status !== 'booked' && (!only || h.saved));
  const card = h => {
    const nights = h.checkIn && h.checkOut ? Math.round((new Date(h.checkOut) - new Date(h.checkIn)) / DAY) : 0;
    const total = nights && h.price ? Number(h.price) * nights : 0;
    const fixed = h.status === 'booked' ? ['have', 'Booked'] : h.status === 'cancelled' ? ['', 'Cancelled'] : null;
    return `<article class="card">
      <div class="row"><div class="grow"><h3>${esc(h.name)}</h3>
        <div class="meta">${esc(h.area || '')}${h.checkIn ? `${h.area ? '. ' : ''}${esc(fmtDay(h.checkIn))} to ${esc(fmtDay(h.checkOut))}, ${nights} night${nights === 1 ? '' : 's'}` : ''}</div></div>
        ${fixed ? `<span class="tag ${fixed[0]}">${fixed[1]}</span>` : h.saved ? '<span class="tag saved">★ Saved</span>' : ''}</div>
      ${h.research === 'pending' ? '<span class="tag verify">Waiting for research</span>' : ''}
      ${hotelInfo(h)}
      ${hotelWatch(h)}
      ${h.price ? `<p class="note">You pay ${money(h.price, h.cur)} a night${total ? `. Total ${money(total, h.cur)}` : ''}</p>` : ''}
      ${h.cancelBy ? `<p class="note">Free cancellation until ${esc(fmtLocal(h.cancelBy))}</p>` : ''}
      ${h.note ? `<p class="note">${esc(h.note)}</p>` : ''}
      <div class="picks">${fixed ? '' : h.passed ? `<button class="save" data-pass-h="${h.id}">Bring back</button>` : `<button class="save ${h.saved ? 'on' : ''}" data-save-h="${h.id}" aria-pressed="${!!h.saved}">${h.saved ? '★ Saved' : '+ Save'}</button><button class="save pass" data-pass-h="${h.id}" aria-label="Pass on ${esc(h.name)}">✕ Pass</button>`}</div>
      <div class="actions">${linkBtn(h.official, 'Official site')}${linkBtn(cozyUrl(h.info?.name || h.name, h), 'CozyCozy')}${linkBtn(`https://www.booking.com/searchresults.html?ss=${encodeURIComponent(h.info?.name || h.name)}${h.checkIn ? `&checkin=${h.checkIn}&checkout=${h.checkOut}` : ''}&group_adults=1&no_rooms=1`, 'Booking.com')}${linkBtn(h.link, 'Saved listing')}
        ${h.research !== 'pending' && h.info?.full ? `<button class="btn small" data-research="${h.id}">Research again</button>` : ''}
        <button class="btn small" data-edit-h="${h.id}">Edit</button></div>
    </article>`;
  };
  return `
    ${bookedN ? `<p class="intro"><button class="linklike" data-goto="wallet">${bookedN} booked hotel${bookedN > 1 ? 's are' : ' is'} in Wallet</button></p>` : ''}
    <form class="card quickadd" data-quick-h>
      <label class="meta" for="qh">Add a hotel to research: paste a name or a link</label>
      <div class="row"><input id="qh" class="grow" name="q" autocomplete="off" placeholder="Dormy Inn Akihabara, or https://…"><button class="btn primary" type="submit">Add</button></div>
    </form>
    ${pending.length ? `<article class="card hero"><h3>${pending.length} waiting for research</h3>
      <p class="note">Tell Claude "research my hotels" (your list syncs), or copy it and paste it in.</p>
      <div class="actions"><button class="btn small primary" data-copy-research>Copy list</button></div></article>` : ''}
    <div class="filters"><button data-hfilter="all" aria-pressed="${filt === 'all'}">All ${hs.length - passed.length}</button><button data-hfilter="saved" aria-pressed="${only}">★ Saved ${hs.filter(h => h.saved && !h.passed).length}</button>${passed.length ? `<button data-hfilter="passed" aria-pressed="${filt === 'passed'}">Passed ${passed.length}</button>` : ''}</div>
    ${shown.map(card).join('') || `<div class="empty">${only ? 'Nothing saved yet. Tap ☆ Save on a hotel you like and Claude will research it.' : 'No hotels yet. Add one above.'}</div>`}
    <div class="toolbar"><button class="btn" data-add-h>Add with all details</button></div>
    <div class="linkrow">
      ${linkBtn(cozyUrl('Akihabara, Tokyo, Japan'), 'CozyCozy: Akihabara')}
      ${linkBtn(cozyUrl('Asakusabashi, Tokyo, Japan'), 'CozyCozy: Asakusabashi')}
      ${linkBtn(cozyUrl('Iidabashi, Tokyo, Japan'), 'CozyCozy: Iidabashi')}
      ${linkBtn('https://www.google.com/travel/search?q=' + encodeURIComponent('hotels near Asakusabashi Station Tokyo'), 'Google Hotels')}
    </div>
    <details class="tips"><summary>Ways to pay less</summary><ol>${HOTEL_TIPS.map(t => `<li>${esc(t)}</li>`).join('')}</ol></details>`;
}
function editHotel(id) {
  const h = id ? state.hotels.find(x => x.id === id) : { id: uid('h'), status: 'option', cur: 'JPY' };
  openForm({
    title: id ? 'Edit hotel' : 'Add a hotel',
    value: { ...h, cancel: isoToInput(h.cancelBy, 'JST') },
    fields: [
      { k: 'name', label: 'Name', req: true },
      { k: 'area', label: 'Area or station', ph: 'Asakusabashi' },
      { k: 'checkIn', label: 'Check in', type: 'date' }, { k: 'checkOut', label: 'Check out', type: 'date' },
      { k: 'price', label: 'Price per night', type: 'number' },
      { k: 'cur', label: 'Currency', type: 'select', options: [['JPY', 'Yen'], ['USD', 'Dollars']] },
      { k: 'status', label: 'Status', type: 'select', options: [['option', 'Option'], ['booked', 'Booked'], ['cancelled', 'Cancelled']] },
      { k: 'cancel', label: 'Free cancellation until (Japan time)', type: 'datetime-local' },
      { k: 'link', label: 'Link', type: 'url', ph: 'https://' },
      { k: 'rakutenNo', label: 'Rakuten Travel hotel number (only if the watch picked the wrong hotel)', ph: 'from travel.rakuten.co.jp/HOTEL/12345/' },
      { k: 'note', label: 'Notes', type: 'textarea', ph: 'Desk? Room size? Breakfast?' },
    ],
    onSave: v => upsert('hotels', { ...h, ownDates: h.ownDates || (!!id && (v.checkIn !== h.checkIn || v.checkOut !== h.checkOut)), rakutenNo: (String(v.rakutenNo || '').match(/\d{3,}/) || [])[0] || undefined, name: v.name, area: v.area, checkIn: v.checkIn, checkOut: v.checkOut, price: Number(v.price) || null, cur: v.cur, status: v.status, cancelBy: inputToIso(v.cancel, 'JST'), link: v.link, note: v.note }),
    onDelete: id ? () => remove('hotels', id) : null,
  });
}

/* ---------- Tickets ---------- */
const T_STATUS = [['new', 'Just found'], ['buy', 'To buy'], ['lottery', 'Lottery'], ['entered', 'Entered, waiting for results'], ['watch', 'Watching for dates'], ['maybe', 'Maybe'], ['have', 'Got it'], ['skip', 'Skipping']];
const T_KINDS = [['show', 'Shows'], ['place', 'Museums & parks'], ['other', 'Other']];
const ticketKind = t => t.kind || (/wrestl|princess|chocopro|musical|takarazuka|live|band|sumo|concert/i.test(t.name) ? 'show' : /ghibli|museum|park|tour|walk/i.test(t.name) ? 'place' : 'other');
const fmtShowDay = iso => new Date(iso).toLocaleDateString('en-US', { timeZone: 'Asia/Tokyo', weekday: 'short', month: 'short', day: 'numeric' });
// City and venue in one line; the venue is left off when the city or the title already says it
const showWhere = t => {
  const said = [t.city, t.name].join(' ').toLowerCase(), extra = t.place && !said.includes(t.place.toLowerCase()) ? t.place : '';
  return [t.city, extra].filter(Boolean).join(', ') || (t.when && ticketKind(t) === 'show' && !t.where ? 'Location not announced on the page yet' : '');
};
function viewTickets() {
  const kind = localStorage.getItem('kanchi.tkind') || 'all';
  const allT = live(state.tickets).filter(t => kind === 'all' || ticketKind(t) === kind);
  const ts = allT.filter(t => t.status !== 'have');
  const owned = allT.length - ts.length;
  const order = T_STATUS.map(s => s[0]);
  const by = st => ts.filter(t => (t.status || 'maybe') === st).sort((a, b) => st === 'new' ? (a.priority === 'low') - (b.priority === 'low') || (a.when || '').localeCompare(b.when || '') : (a.saleAt || a.when || '9').localeCompare(b.saleAt || b.when || '9'));
  const groups = order.map(st => [st, by(st)]).filter(g => g[1].length);
  const card = t => {
    const when = t.when ? (t.dateOnly || /T00:00:00/.test(t.when) ? fmtShowDay(t.when) : fmtShowDay(t.when) + ', ' + new Date(t.when).toLocaleTimeString('en-US', { timeZone: 'Asia/Tokyo', hour: 'numeric', minute: '2-digit' }) + ' Japan time') : '';
    const found = t.status === 'new';
    return `<article class="card ${t.status === 'skip' ? 'done' : ''}">
      <div class="row">
        ${t.saleAt && t.status !== 'have' && t.status !== 'entered' ? (t.saleEnd && new Date(t.saleAt) < now() ? chip(t.saleEnd) : chip(t.saleAt, t.status !== 'skip' && !(t.when && new Date(t.when) < now()) && 'sale')) : ''}
        <div class="grow"><h3>${esc(t.name)}</h3>
          <div class="meta">${[when || t.run || '', showWhere(t), t.saleAt && t.status !== 'have' && t.status !== 'entered' ? saleLine(t) : '', t.foundDates?.length && t.status !== 'new' ? 'Dates found: ' + t.foundDates.map(d => shortDay(d)).join(', ') : '', t.price || '', t.where || ''].filter(Boolean).map(esc).join('<br>')}</div>
          ${!t.when && !t.run && t.city && !['have', 'skip', 'entered'].includes(t.status) ? `<p class="note near">${esc(nearDates(t.city, t.closed || []))}</p>` : ''}
        </div>${found && t.priority === 'low' ? '<span class="tag">Low priority</span>' : ''}
      </div>
      ${found && t.snippet ? `<p class="note snippet" lang="ja">${esc(t.snippet)}</p><p class="meta">Spotted on ${esc(hostOf(t.source))}. The page may list several dates; check it says ${esc(t.name)}.</p>` : ''}
      ${t.news?.text ? `<p class="note snippet" lang="ja"><b>Ticket news, ${fmtLocal(t.news.at)}:</b> ${esc(t.news.text)}</p>` : ''}
      ${t.note ? `<p class="note">${esc(t.note)}</p>` : ''}
      ${found ? `<div class="picks"><button class="save" data-tpick="${t.id}:maybe">★ Interested</button><button class="save pass" data-tpick="${t.id}:skip">✕ Pass</button></div>` : ''}
      ${t.status === 'entered' ? `<p class="note near">${esc(enteredLine(t))}</p>` : ''}
      <div class="actions">${t.status === 'lottery' ? `<button class="btn small primary" data-entered="${t.id}">I entered</button>` : ''}${['buy', 'maybe'].includes(t.status || 'maybe') ? `<button class="btn small${t.status === 'buy' ? ' primary' : ''}" data-got="${t.id}">Got tickets</button>` : ''}${t.status === 'entered' ? `<button class="btn small primary" data-won="${t.id}">I won</button><button class="btn small" data-lost="${t.id}">Didn't win</button>` : ''}${linkBtn(t.link, found ? 'Open the page' : 'Where to buy')}<button class="btn small" data-edit-t="${t.id}">Edit</button></div>
    </article>`;
  };
  const kinds = [['all', 'All'], ...T_KINDS];
  return `
    <p class="intro">Everything that still needs a ticket, a lottery entry or an eye on the schedule.${owned ? ` <button class="linklike" data-goto="wallet">${owned} you already have ${owned === 1 ? 'is' : 'are'} in Wallet</button>` : ''}</p>
    <div class="filters scroll">${kinds.map(([v, l]) => `<button data-tkind="${v}" aria-pressed="${kind === v}">${l}</button>`).join('')}</div>
    ${groups.map(([st, list]) => `<h2 class="sec-title">${esc(T_STATUS.find(s => s[0] === st)[1])} <small>${list.length}</small></h2>${list.map(card).join('')}`).join('') || '<div class="empty">Nothing here yet.</div>'}
    <div class="toolbar"><button class="btn primary" data-add-t>Add a ticket</button></div>
    ${kind === 'all' || kind === 'show' ? viewFollows() : ''}`;
}
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'a page'; } };
function viewFollows() {
  const fs = live(state.follows).sort((a, b) => (a.priority === 'low') - (b.priority === 'low') || (a.kind || '').localeCompare(b.kind || '') || a.name.localeCompare(b.name));
  const last = fs.map(f => f.checkedAt).filter(Boolean).sort().pop();
  const row = f => `<li><button class="follow" data-edit-fo="${f.id}"><b>${esc(f.name)}</b><span class="meta">${f.kind === 'promotion' ? 'Wrestling' : f.kind === 'venue' ? 'Venue' : f.kind === 'stage' ? 'Stage shows' : 'Band'}${f.priority === 'low' ? ', low priority' : ''}${f.checkedAt ? (f.lastErrors?.length ? `, ${f.lastErrors.length} page${f.lastErrors.length > 1 ? 's' : ''} wouldn't load` : '') : ', not checked yet'}</span></button></li>`;
  return `<h2 class="sec-title">Following <small>${fs.length}</small></h2>
    <p class="note">Checked every morning, Japan time, for dates from Mar 10 to Apr 15. New finds show up above as "Just found" and GitHub emails you. Bands' X accounts can't be checked automatically: tell Claude "check my shows" for those.${last ? ` Last check ${esc(fmtLocal(last))}.` : ''}</p>
    <ul class="follows">${fs.map(row).join('')}</ul>
    <div class="toolbar"><button class="btn" data-add-fo>Follow a band, promotion or venue</button></div>`;
}
function editFollow(id) {
  const f = id ? state.follows.find(x => x.id === id) : { id: uid('fo'), kind: 'band', priority: 'high', sources: [] };
  openForm({
    title: id ? 'Edit' : 'Follow',
    value: { ...f, src: (f.sources || []).map(s => s.url || s).join('\n') },
    fields: [
      { k: 'name', label: 'Name', req: true },
      { k: 'kind', label: 'Type', type: 'select', options: [['band', 'Band'], ['promotion', 'Wrestling promotion'], ['venue', 'Venue'], ['stage', 'Stage shows']] },
      { k: 'priority', label: 'Priority', type: 'select', options: [['high', 'High'], ['low', 'Low']] },
      { k: 'src', label: 'Pages to check, one per line (leave empty and Claude will find them)', type: 'textarea' },
    ],
    onSave: v => {
      const urls = (v.src || '').split('\n').map(x => x.trim()).filter(x => /^https?:\/\//.test(x));
      upsert('follows', { ...f, name: v.name, kind: v.kind, priority: v.priority, sources: urls.map(url => (f.sources || []).find(s => (s.url || s) === url) || { url }), needsSources: !urls.length });
    },
    onDelete: id ? () => remove('follows', id) : null,
  });
}
function editTicket(id) {
  const t = id ? state.tickets.find(x => x.id === id) : { id: uid('t'), status: 'buy' };
  openForm({
    title: id ? 'Edit ticket' : 'Add a ticket',
    value: { ...t, kind: ticketKind(t), sale: isoToInput(t.saleAt, 'JST'), saleEndIn: isoToInput(t.saleEnd, 'JST'), saleKind: t.saleKind || 'sale', whenIn: isoToInput(t.when, 'JST') },
    fields: [
      { k: 'name', label: 'What', req: true },
      { k: 'kind', label: 'Type', type: 'select', options: T_KINDS },
      { k: 'status', label: 'Status', type: 'select', options: T_STATUS },
      { k: 'saleKind', label: 'How it sells', type: 'select', options: [['sale', 'First come, first served'], ['presale', 'Presale'], ['lottery', 'Lottery']] },
      { k: 'sale', label: 'Sale or entry opens (Japan time)', type: 'datetime-local' },
      { k: 'saleEndIn', label: 'Closes, if there is a window (Japan time)', type: 'datetime-local' },
      { k: 'whenIn', label: 'Show or visit time (Japan time)', type: 'datetime-local' },
      { k: 'price', label: 'Price', ph: '¥3,000' },
      { k: 'where', label: 'Where to buy or venue' },
      { k: 'link', label: 'Link', type: 'url', ph: 'https://' },
      { k: 'note', label: 'Notes, seat, confirmation number', type: 'textarea' },
    ],
    onSave: v => upsert('tickets', { ...t, name: v.name, kind: v.kind, status: v.status, dateOnly: v.whenIn && t.dateOnly && v.whenIn.endsWith('T00:00') ? true : undefined, saleAt: inputToIso(v.sale, 'JST'), saleEnd: inputToIso(v.saleEndIn, 'JST') || undefined, saleKind: v.saleKind === 'sale' ? undefined : v.saleKind, when: inputToIso(v.whenIn, 'JST'), price: v.price, where: v.where, link: v.link, note: v.note }),
    onDelete: id ? () => remove('tickets', id) : null,
  });
}

/* ---------- Setup ---------- */
function viewSettings() {
  const counts = COLLECTIONS.map(c => `${live(state[c]).length} ${c}`).join(', ');
  return `
    <h2 class="sec-title">Sync</h2>
    <p class="intro">Your trip data lives in your own private GitHub repo. Each device keeps a full copy, so everything works offline and syncs when you're back online.</p>
    <div class="card">
      <label class="field">Data repo<input id="s-repo" value="${esc(settings.repo)}" placeholder="you/your-data-repo" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
      <label class="field" style="margin-top:10px">Access token<input id="s-token" type="password" value="${esc(settings.token)}" placeholder="github_pat_…" autocomplete="off"></label>
      <p class="meta">Use a fine-grained token that can read and write contents of that one repo only. It stays on this device.</p>
      <div class="actions"><button class="btn primary" data-save-sync>Save and sync</button>${settings.token ? '<button class="btn" data-forget>Forget token</button>' : ''}</div>
    </div>
    <h2 class="sec-title">Look and mode</h2>
    <div class="card">
      <label class="field">Theme<select id="s-theme">${[['auto', 'Match my device'], ['light', 'Day'], ['dark', 'Night'], ['console', 'Console']].map(([v, l]) => `<option value="${v}" ${settings.theme === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field" style="margin-top:10px">Mode<select id="s-mode">${[['auto', 'Switch to Trip when I land'], ['prep', 'Always Prep'], ['trip', 'Always Trip']].map(([v, l]) => `<option value="${v}" ${settings.mode === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field" style="margin-top:10px">Landing day<input id="s-start" type="date" value="${esc(tripStart())}"></label>
      <label class="check" style="margin-top:12px"><input id="s-calm" type="checkbox" ${settings.calm ? 'checked' : ''}> Calm mode: no moving parts in Console</label>
      <label class="check" style="margin-top:8px"><input id="s-sfx" type="checkbox" ${settings.sfx ? 'checked' : ''}> Button sounds in Console</label>
      <div class="actions"><button class="btn primary" data-save-look>Save</button></div>
    </div>
    <h2 class="sec-title">Money</h2>
    <div class="card"><label class="field">Yen per dollar<input id="s-rate" type="number" inputmode="decimal" value="${esc(settings.rate)}"></label>
      <div class="actions"><button class="btn" data-save-rate>Save rate</button><button class="btn" data-converter>Yen to dollars converter</button></div></div>
    <h2 class="sec-title">Backup</h2>
    <div class="card"><p class="meta" style="margin-top:0">On this device: ${esc(counts)}.</p>
      <div class="actions"><button class="btn" data-export>Download a copy</button><label class="btn">Load a copy<input type="file" id="s-import" accept="application/json" hidden></label></div></div>
    <h2 class="sec-title">Put it on your phone</h2>
    <div class="card"><p class="note" style="margin-top:0">iPhone: open this page in Safari, tap Share, then Add to Home Screen. Android: open in Chrome, tap the menu, then Install app. After the first open it works with no signal.</p></div>`;
}

/* ---------- Trip: Today ---------- */
/* Furigana: write [漢字|かんじ] in Japanese text. rb() makes <ruby>, jaPlain() drops readings, jaKana() keeps only readings. */
const RB = /\[([^|\]]+)\|([^\]]+)\]/g;
const rb = s => esc(s).replace(RB, '<ruby>$1<rt>$2</rt></ruby>');
const jaPlain = s => String(s || '').replace(RB, '$1');
const jaKana = s => String(s || '').replace(RB, '$2');
const KANA = { きゃ:'kya',きゅ:'kyu',きょ:'kyo',しゃ:'sha',しゅ:'shu',しょ:'sho',ちゃ:'cha',ちゅ:'chu',ちょ:'cho',にゃ:'nya',にゅ:'nyu',にょ:'nyo',ひゃ:'hya',ひゅ:'hyu',ひょ:'hyo',みゃ:'mya',みゅ:'myu',みょ:'myo',りゃ:'rya',りゅ:'ryu',りょ:'ryo',ぎゃ:'gya',ぎゅ:'gyu',ぎょ:'gyo',じゃ:'ja',じゅ:'ju',じょ:'jo',びゃ:'bya',びゅ:'byu',びょ:'byo',ぴゃ:'pya',ぴゅ:'pyu',ぴょ:'pyo',うぃ:'wi',うぇ:'we',うぉ:'wo',ふぁ:'fa',ふぃ:'fi',ふぇ:'fe',ふぉ:'fo',てぃ:'ti',でぃ:'di',
  あ:'a',い:'i',う:'u',え:'e',お:'o',か:'ka',き:'ki',く:'ku',け:'ke',こ:'ko',さ:'sa',し:'shi',す:'su',せ:'se',そ:'so',た:'ta',ち:'chi',つ:'tsu',て:'te',と:'to',な:'na',に:'ni',ぬ:'nu',ね:'ne',の:'no',は:'ha',ひ:'hi',ふ:'fu',へ:'he',ほ:'ho',ま:'ma',み:'mi',む:'mu',め:'me',も:'mo',や:'ya',ゆ:'yu',よ:'yo',ら:'ra',り:'ri',る:'ru',れ:'re',ろ:'ro',わ:'wa',を:'o',ん:'n',
  が:'ga',ぎ:'gi',ぐ:'gu',げ:'ge',ご:'go',ざ:'za',じ:'ji',ず:'zu',ぜ:'ze',ぞ:'zo',だ:'da',ぢ:'ji',づ:'zu',で:'de',ど:'do',ば:'ba',び:'bi',ぶ:'bu',べ:'be',ぼ:'bo',ぱ:'pa',ぴ:'pi',ぷ:'pu',ぺ:'pe',ぽ:'po',ゔ:'vu',ぁ:'a',ぃ:'i',ぅ:'u',ぇ:'e',ぉ:'o',
  '。':'. ','、':', ','（':' (','）':') ','　':' ','・':' ','？':'?','！':'!' };
function romaji(text) {
  const h = jaKana(text).replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
  let out = '';
  for (let i = 0; i < h.length; i++) {
    const two = KANA[h.slice(i, i + 2)];
    if (h[i] === 'っ') { const nx = KANA[h.slice(i + 1, i + 3)] || KANA[h[i + 1]] || ''; out += nx.startsWith('ch') ? 't' : nx[0] || ''; continue; }
    if (h[i] === 'ー') { out += out.slice(-1); continue; }
    if (two) { out += two; i++; continue; }
    out += KANA[h[i]] ?? h[i];
  }
  return out.replace(/\s+/g, ' ').trim();
}
function speakJa(text) {
  if (!('speechSynthesis' in window)) return false;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(jaKana(text));
  u.lang = 'ja-JP'; u.rate = 0.85;
  const v = speechSynthesis.getVoices().find(x => /^ja/i.test(x.lang)); if (v) u.voice = v;
  speechSynthesis.speak(u);
  return true;
}
/* Full-screen card to show staff or a driver. Clean Japanese by default; "Show reading" adds furigana and romaji for me. */
function showCard(big, small, ro) {
  const el = $('#show');
  const hasKanji = /\[[^|\]]+\|/.test(big);
  ro = ro || romaji(big);
  el.classList.remove('read');
  // Each line is as big as fits; on a taxi card the destination comes first and the request sits smaller under it
  const lines = big.split('\n').map((l, i) => `<span style="display:block;font-size:max(26px, min(${i ? 38 : 88}px, calc(86vw / ${Math.max(1, jaPlain(l).length)})))">${rb(l)}</span>`);
  el.innerHTML = `<div class="show-body"><div class="big" lang="ja">${lines.join('')}</div><div class="show-ro">${esc(ro)}</div>${small ? `<div class="small">${esc(small)}</div>` : ''}
    <div class="show-tools"><button class="btn small" data-show-read>${hasKanji ? 'Show reading' : 'Show romaji'}</button>${'speechSynthesis' in window ? '<button class="btn small" data-show-say>Say it out loud</button>' : ''}</div>
    <div class="small">Tap anywhere else to close</div></div>`;
  el.hidden = false;
  el.onclick = e => {
    if (e.target.closest('[data-show-read]')) { const on = el.classList.toggle('read'); e.target.closest('button').textContent = on ? 'Hide reading' : (hasKanji ? 'Show reading' : 'Show romaji'); return; }
    if (e.target.closest('[data-show-say]')) { speakJa(big); return; }
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    el.hidden = true;
  };
}
/* A code or booking number, big, for the person at the counter */
function showCode(value, label) {
  const el = $('#show'), long = Math.max(...value.split(/\s+/).map(w => w.length), 1);
  el.classList.remove('read');
  el.innerHTML = `<div class="show-body"><div class="big" style="overflow-wrap:anywhere;line-height:1.25;font-size:max(28px, min(72px, calc(120vw / ${long})))">${esc(value)}</div><div class="small">${esc(label)}</div><div class="small">Tap anywhere to close</div></div>`;
  el.hidden = false;
  el.onclick = () => { el.hidden = true; };
}
const taxiSay = x => (x.placeKana ? `[${x.placeJa}|${x.placeKana}]` : x.placeJa) + '\nまでお[願|ねが]いします。';
const taxiRo = x => x.placeKana ? romaji(x.placeKana) + ' made onegaishimasu.' : (/[\u3400-\u9FFF]/.test(x.placeJa) ? 'Add how to read the place name (Edit) to see it here. ' : romaji(x.placeJa)) + ' made onegaishimasu.';
const mapsUrl = q => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
const tlState = (list, n) => { const t = now(), a = +new Date(list[n].at), b = list[n + 1] ? +new Date(list[n + 1].at) : a + 3 * 3600000; return t >= b ? 'past' : t >= a ? 'at' : ''; };
function viewToday() {
  const items = live(state.plan);
  const days = [...new Set(items.map(i => new Date(i.at).toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' })))].sort();
  const todayJ = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' });
  let day = localStorage.getItem('kanchi.day');
  if (!days.includes(day)) day = days.includes(todayJ) ? todayJ : days[0];
  const list = items.filter(i => new Date(i.at).toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' }) === day).sort((a, b) => a.at.localeCompare(b.at));
  const t = iso => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'Asia/Tokyo', hour: 'numeric', minute: '2-digit' }).replace(' ', '').toLowerCase();
  return `${todayRoute()}
    <div class="daybar">${days.map(d => `<button class="btn small" data-day="${d}" aria-pressed="${d === day}">${esc(fmtDay(d))}</button>`).join('')}</div>
    ${list.length ? `<div class="card"><ol class="tl">${list.map((i, n) => `<li class="${tlState(list, n)}">
      <time>${t(i.at)}</time>
      <div><h3>${esc(i.title)}</h3>${i.note ? `<p class="note">${esc(i.note)}</p>` : ''}
        <div class="actions">${i.place ? linkBtn(mapsUrl(i.placeJa || i.place), 'Directions') : ''}${i.placeJa ? `<button class="btn small" data-say="${esc(taxiSay(i))}" data-ro="${esc(taxiRo(i))}" data-sub="${esc(i.place)}">Taxi card</button>` : ''}</div></div>
    </li>`).join('')}</ol></div>` : (todayRoute() ? '' : '<div class="empty">Nothing planned yet. Days fill in from your itinerary, tickets and bookings.</div>')}
    ${todayExtras()}`;
}
function todayExtras() {
  const up = allDates().filter(i => !i.done && new Date(i.at).getTime() > now()).slice(0, 4);
  const left = live(state.tickets).filter(t => t.status === 'buy' || t.status === 'lottery' || t.status === 'new');
  return `${up.length ? `<h2 class="sec-title">Coming up</h2>${up.map(i => `<article class="card"><div class="row">${chip(i.at)}<div class="grow"><h3>${esc(i.title)}</h3><div class="meta">${esc(fmtLocal(i.at))}</div></div></div></article>`).join('')}` : ''}
    ${left.length ? `<article class="card"><h3>Still to book: ${left.length}</h3><p class="note">${esc(left.slice(0, 4).map(t => t.name).join(', '))}${left.length > 4 ? '…' : ''}</p>
      <div class="actions"><button class="btn small primary" data-goto="book" data-seg-go="tickets">Open Book</button></div></article>` : ''}`;
}
function viewMap() {
  const blocks = ['Tokyo', 'Tokyo day trip', 'Osaka', 'Kansai spoke', 'Hokkaido', 'Nagoya'];
  let pick = localStorage.getItem('kanchi.block') || 'Tokyo';
  const pins = live(state.pins).filter(p => p.block === pick);
  return `
    <p class="intro">Your saved places. Each one opens in Maps for walking or train directions. CoMaps works with no signal at all if you download Japan before you go.</p>
    <div class="daybar">${blocks.map(b => `<button class="btn small" data-block="${b}" aria-pressed="${b === pick}">${b}</button>`).join('')}</div>
    ${pins.map(p => `<article class="card"><div class="row"><div class="grow"><h3>${esc(p.name)}</h3><div class="meta">${esc([p.area, p.cat, p.when].filter(Boolean).join(', '))}</div>${p.note ? `<p class="note">${esc(p.note)}</p>` : ''}</div></div>
      <div class="actions">${linkBtn(mapsUrl(p.name + ' ' + p.area), 'Open in Maps')}</div></article>`).join('')}`;
}

/* ---------- Plan: the route, as drafts you can compare (Prep) ---------- */
const R_CITIES = ['Tokyo', 'Nagoya', 'Osaka', 'Kyoto', 'Hokkaido', 'Hiroshima', 'Fukuoka', 'Kanazawa', 'Other'];
const REGION = { tokyo: 'Tokyo', yokohama: 'Tokyo', kawasaki: 'Tokyo', chiba: 'Tokyo', saitama: 'Tokyo', osaka: 'Kansai', kyoto: 'Kansai', kobe: 'Kansai', nara: 'Kansai', uji: 'Kansai', hyogo: 'Kansai', himeji: 'Kansai', 'kōyasan': 'Kansai', arima: 'Kansai', 'arima onsen': 'Kansai', koyasan: 'Kansai', kinosaki: 'Kansai', 'kansai spoke': 'Kansai', gifu: 'Nagoya', aichi: 'Nagoya', kanagawa: 'Tokyo', 'tokyo day trip': 'Tokyo', nagoya: 'Nagoya', hokkaido: 'Hokkaido', sapporo: 'Hokkaido', otaru: 'Hokkaido' };
const regionOf = c => REGION[String(c || '').split(',')[0].trim().toLowerCase()] || String(c || '').split(',')[0].trim();
const CITY_PINS = { Tokyo: ['Tokyo', 'Tokyo day trip'], Osaka: ['Osaka', 'Kansai spoke'], Kyoto: ['Kansai spoke'], Hokkaido: ['Hokkaido'], Nagoya: ['Nagoya'], Nikko: ['Tokyo day trip'], Nara: ['Kansai spoke'], Kinosaki: ['Kansai spoke'], Himeji: ['Kansai spoke'], 'Kōyasan': ['Kansai spoke'], 'Arima Onsen': ['Kansai spoke'], Okayama: ['Far', 'Kansai spoke'] };
/* One line on what a stop is, for places you may not know. A block's own `about` (in the data) wins. */
const STOP_ABOUT = {
  Tokyo: 'The capital: dozens of neighbourhoods, live music and wrestling most nights, endless food.',
  Nikko: 'Mountain shrine town north of Tokyo: ornate Tōshōgū shrine in cedar forest, waterfalls, Edo Wonderland.',
  Kyoto: 'The old capital: temples, shrines, gardens and old wooden streets. Uji (Nintendo Museum, matcha) is 30 min south.',
  Osaka: 'Big, loud food city. Easy base for Nara, Kobe and Kyoto, and close to Kansai Airport.',
  Nagoya: 'Big city between Tokyo and Kyoto. Ghibli Park is 40 min out of town.',
  Okayama: 'Small, easy city on the bullet train west of Kobe. Gateway to Naoshima\'s art islands, Kurashiki\'s canal town and mountain onsen.',
  Kinosaki: 'Old onsen town on the Sea of Japan coast: stroll between seven public baths in a yukata, willow-lined canal, crab season.',
  'Kōyasan': 'Sacred mountain-top temple town south of Osaka: over 100 temples, many of them take overnight guests.',
  'Arima Onsen': 'One of Japan\'s oldest hot-spring towns, tucked behind Mt. Rokko above Kobe: rust-red "gold" and clear "silver" springs.',
  Himeji: 'Home of Himeji Castle, the best-kept original castle in Japan. An easy stop on the bullet train.',
  Nara: 'Old capital with the huge Buddha at Tōdai-ji and deer roaming the park.',
  Hokkaido: 'The far north: Sapporo, Otaru\'s canal, snow and seafood.',
};
const stopAbout = c => STOP_ABOUT[c] || '';
/* Small-town stops share an ideas area with bigger places: count only the ideas that name the town or its neighbours. */
const CITY_NEAR = { Nikko: /nikko|kinugawa|tochigi/i, Nara: /\bnara\b/i, Kinosaki: /kinosaki|izushi|toyooka|takeda|asago/i, Himeji: /himeji|shosha|tatsuno/i, 'Kōyasan': /k[oō]yasan|kudoyama|okunoin/i, 'Arima Onsen': /arima|rokko|nada|kobe/i, Okayama: /okayama|naoshima|kurashiki|maniwa|yubara/i };
const cityIdea = (c, p) => (CITY_PINS[c] || [c]).includes(p.block) && (!CITY_NEAR[c] || CITY_NEAR[c].test([p.name, p.area, p.city].join(' ')));
const JP_HOL = { '2027-03-20': 'Holiday weekend', '2027-03-21': 'Equinox Day', '2027-03-22': 'Japan holiday', '2027-04-29': 'Shōwa Day' };
const ymdAdd = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dowOf = ymd => new Date(ymd + 'T12:00:00Z').getUTCDay();
const nightsBetween = (a, b) => Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / DAY);
const jstDay = iso => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' });
const shortDay = ymd => new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const routes = () => live(state.routes).sort((a, b) => (a.order || 0) - (b.order || 0));
const activeRoute = () => routes().find(r => r.active) || null;
function shownRoute() {
  const rs = routes(), id = localStorage.getItem('kanchi.route');
  return rs.find(r => r.id === id) || activeRoute() || rs[0] || null;
}
const sortedBlocks = r => [...(r.blocks || [])].sort((a, b) => a.from.localeCompare(b.from));
/* Your daily home-time meeting (profile.meeting, e.g. "09:30"), as an instant on that date; moves when clocks change. */
function meetingAt(ymd) {
  const mt = P().meeting; if (!mt) return null;
  const [hh, mm] = mt.split(':').map(Number);
  const ch = +new Date(ymd + 'T12:00:00Z').toLocaleString('en-US', { timeZone: P().tz, hour: 'numeric', hourCycle: 'h23' });
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d, hh + (12 - ch), mm);
}
function meetingJst(ymd) {
  const at = meetingAt(ymd); if (at == null) return '';
  return new Date(at).toLocaleTimeString('en-US', { timeZone: 'Asia/Tokyo', hour: 'numeric', minute: '2-digit' }).replace(' ', '').toLowerCase();
}
/* Low priority = 'only if I'm free': a ticket marked low, or any show from a follow marked low. */
const isLow = t => t.priority === 'low' || (t.follow && live(state.follows).find(f => f.id === t.follow)?.priority === 'low');
/* Everything already pinned to a date: GP, plan items, dated tickets, booked hotels, dated bookings. */
function fixedByDay() {
  const out = {}, seen = new Set();
  const add = (day, it) => { const k = day + '|' + it.title.toLowerCase().slice(0, 12); if (seen.has(k)) return; seen.add(k); (out[day] = out[day] || []).push(it); };
  const tm = iso => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'Asia/Tokyo', hour: 'numeric', minute: '2-digit' }).replace(':00', '').replace(' ', '').toLowerCase();
  live(state.plan).forEach(p => add(jstDay(p.at), { title: p.title, time: tm(p.at), city: 'Tokyo', kind: 'plan' }));
  live(state.tickets).filter(t => t.when && t.status !== 'skip').forEach(t => {
    const timed = !t.dateOnly && !/T00:00:00/.test(t.when);
    add(jstDay(t.when), { title: t.name, time: timed ? tm(t.when) : '', city: t.city || t.where || '', status: t.status, kind: 'ticket', id: t.id, low: isLow(t) });
  });
  live(state.hotels).filter(h => h.status === 'booked' && h.checkIn).forEach(h => add(h.checkIn, { title: 'Check in: ' + h.name, city: h.area, kind: 'hotel' }));
  live(state.bookings).filter(b => b.at && /flight|train/.test(b.kind)).forEach(b => add(jstDay(b.at), { title: b.title, time: tm(b.at), kind: b.kind }));
  return out;
}
function routeDays(r) {
  const bs = sortedBlocks(r);
  if (!bs.length) return [];
  const leave = r.leave || ymdAdd(bs[0].from, -1), end = bs[bs.length - 1].to, off = new Set(r.off || []), focus = new Set(r.focus || []);
  const days = [];
  for (let d = leave; d <= end; d = ymdAdd(d, 1)) {
    const sleep = bs.find(b => b.from <= d && d < b.to), woke = bs.find(b => b.from < d && d <= b.to);
    const dw = dowOf(d), weekend = dw === 0 || dw === 6;
    let move = '';
    if (d < bs[0].from) move = 'Fly out';
    else if (d === bs[0].from) move = 'Arrive in ' + bs[0].city;
    else if (d === end) move = 'Fly home from ' + (woke?.city || '');
    else if (sleep && woke && sleep !== woke) move = woke.city === sleep.city ? '' : woke.city + ' → ' + sleep.city;
    days.push({ d, city: sleep?.city || woke?.city || '', block: sleep || woke, move, type: weekend ? 'weekend' : off.has(d) ? 'off' : focus.has(d) ? 'focus' : 'work', hol: JP_HOL[d] || '' });
  }
  return days;
}
/* Work days come in two kinds: 'work' = meeting day (online in the evening for home-time meetings),
   'focus' = Japan-daytime work, handed off async before home wakes up. */
const isWork = x => x.type === 'work' || x.type === 'focus';
function dayLabel(x) {
  if (x.type === 'work') return 'Meeting day' + (P().meeting ? '. Meetings from ' + meetingJst(x.d) : '');
  if (x.type === 'focus') return 'Focus day. Japan daytime, async';
  return x.type === 'off' ? 'Day off' : 'Weekend';
}
/* When the active draft puts you near a place: for picking lottery or timed-entry dates.
   closed = weekday numbers (0 Sun..6 Sat) the place is shut. */
function nearDates(city, closed = []) {
  const r = activeRoute(), R = regionOf(city);
  if (!r || !R) return '';
  const days = routeDays(r).filter(x => regionOf(x.city) === R && !/^Fly/.test(x.move || ''));
  if (!days.length) return `Your ${r.name} draft doesn't take you near ${String(city).split(',')[0]}.`;
  const ranges = []; days.forEach(x => { const last = ranges[ranges.length - 1]; if (last && ymdAdd(last[1], 1) === x.d) last[1] = x.d; else ranges.push([x.d, x.d]); });
  const span = ranges.map(([a, b]) => a === b ? shortDay(a) : `${shortDay(a)}–${shortDay(b).slice(0, 3) === shortDay(a).slice(0, 3) ? shortDay(b).slice(4) : shortDay(b)}`).join(', ');
  const ok = days.filter(x => !closed.includes(dowOf(x.d)));
  const free = ok.filter(x => !isWork(x) && !x.move);
  const wd = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' }) + ' ' + shortDay(d);
  const shut = days.filter(x => closed.includes(dowOf(x.d)));
  return `Your ${r.name} draft has you nearby ${span}.` + (free.length ? ` Best picks (not working, not moving): ${free.map(x => wd(x.d)).join(', ')}.` : ok.length ? ` All of those are work days; ${wd(ok[0].d)} is the first open one.` : '') + (shut.length ? ` Closed ${shut.map(x => wd(x.d)).join(', ')}.` : '');
}
function routeSummary(r) {
  const days = routeDays(r), fixed = fixedByDay(), bs = sortedBlocks(r);
  const pto = days.filter(x => x.type === 'off').length;
  const nights = {}; bs.forEach(b => (nights[b.city] = (nights[b.city] || 0) + nightsBetween(b.from, b.to)));
  const shows = {}, warn = [];
  days.forEach(x => (fixed[x.d] || []).forEach(it => {
    if (it.kind !== 'ticket') return;
    const where = regionOf(it.city);
    if (where === regionOf(x.city) || !where) shows[x.city] = (shows[x.city] || 0) + 1;

  }));
  // shows in the trip window that fall outside this draft's dates
  const first = days[0]?.d, last = days[days.length - 1]?.d;

  if (r.pto && pto > r.pto.max) warn.push(`This draft uses ${pto} days off, more than the ${r.pto.max} you could get at most.`);
  const home = last, homeWatch = live(state.flights).some(f => f.leg === 'back' && f.window && f.window[0] <= home && home <= f.window[1]);
  if (home && !homeWatch) warn.push(`No price watch covers a flight home on ${fmtDay(home)}. Say "watch flights for my plan" and I'll add one.`);
  const ideas = {}; Object.keys(nights).forEach(c => (ideas[c] = live(state.pins).filter(p => !p.passed && !p.done && cityIdea(c, p)).length));
  return { days, fixed, pto, nights, shows, ideas, warn, bs, total: bs.length ? nightsBetween(bs[0].from, bs[bs.length - 1].to) : 0 };
}
/* Train pass checker: shinkansen legs in a draft vs the JR Pass (prices checked Dec 2026) */
const FARES = { // one-way, adult, reserved ordinary seat on Nozomi; early = EX Hayatoku 21 on smartEX (book 21+ days ahead)
  'Nagoya|Tokyo': { std: 11300, early: 10370, mins: 100 },
  'Kyoto|Tokyo': { std: 14170, early: 12430, mins: 135 },
  'Okayama|Tokyo': { std: 17770, early: 14250, mins: 197 },
  'Osaka|Tokyo': { std: 14720, early: 12980, mins: 150 },
  'Nagoya|Osaka': { std: 6680, mins: 50 },
};
const JR_PASS = [[7, 50000], [14, 80000], [21, 100000]];
function routeLegs(r) {
  const bs = sortedBlocks(r), legs = [];
  for (let i = 1; i < bs.length; i++) if (bs[i].city !== bs[i - 1].city) legs.push({ from: bs[i - 1].city, to: bs[i].city, d: bs[i].from });
  return legs;
}
function passCheck(r) {
  const legs = routeLegs(r).map(l => {
    const key = [l.from, l.to].sort().join('|'), f = FARES[key];
    const fly = l.from === 'Hokkaido' || l.to === 'Hokkaido';
    return { ...l, f, fly };
  });
  const rail = legs.filter(l => l.f);
  if (!legs.length) return '';
  const std = rail.reduce((a, l) => a + l.f.std, 0), early = rail.reduce((a, l) => a + (l.f.early || l.f.std), 0);
  const span = rail.length ? nightsBetween(rail[0].d, rail[rail.length - 1].d) + 1 : 0;
  const pass = JR_PASS.find(([d]) => d >= span) || JR_PASS[JR_PASS.length - 1];
  const verdict = !rail.length ? 'No bullet-train trips in this draft.'
    : pass[1] > std ? `Skip the JR Pass. These trips cost ${yen(std)} as single tickets, or about ${yen(early)} booked early on smartEX. A ${pass[0]}-day pass is ${yen(pass[1])}, so it would cost you ${yen(pass[1] - early)} more.`
    : `A ${pass[0]}-day JR Pass (${yen(pass[1])}) beats single tickets (${yen(std)}) by ${yen(std - pass[1])}. Note it doesn't cover Nozomi trains, only Hikari.`;
  return `<article class="card"><h3>Trains: pass or pay as you go</h3>
    <ul class="legs">${legs.map(l => `<li><span>${esc(fmtDay(l.d))}</span><b>${esc(l.from)} → ${esc(l.to)}</b><span>${l.fly ? 'Fly, book separately' : l.f ? `${yen(l.f.std)}${l.f.early ? ` <small>or ${yen(l.f.early)} early</small>` : ''}` : 'Fare not listed'}</span></li>`).join('')}</ul>
    <p class="note">${esc(verdict)}</p>
    ${rail.some(l => l.f.early) ? '<p class="meta">Early fares are EX Hayatoku 21 on smartEX: open a month ahead and close 21 days before, Nozomi only, limited seats. smartEX works with overseas cards; register before you book.</p>' : ''}
    <div class="actions">${linkBtn('https://smart-ex.jp/en/', 'smartEX')}${linkBtn('https://japanrailpass.net/en/purchase/price', 'JR Pass prices')}</div>
  </article>`;
}
function viewPlan() {
  const rs = routes();
  if (!rs.length) return `<div class="empty">No route drafts yet. Ask Claude to "rework my route" and it will sketch some.</div><div class="toolbar"><button class="btn primary" data-add-route>Start a draft</button></div>`;
  const r = shownRoute(), s = routeSummary(r), act = activeRoute();
  const segs = `<div class="seg" style="--segs:${rs.length}" role="tablist">${rs.map(x => `<button role="tab" data-route="${x.id}" aria-selected="${x.id === r.id}"${x.active ? ` aria-label="${esc(x.name)}, used in Trip mode"` : ''}>${esc(x.name)}</button>`).join('')}</div>`;
  const cities = Object.keys(s.nights), tone = c => 'c' + (cities.indexOf(c) % 6 + 1); // each city keeps one colour, also when it comes back
  const bar = `<div class="routebar" aria-hidden="true">${s.bs.map(b => `<span style="flex:${nightsBetween(b.from, b.to)}" class="${tone(b.city)}" title="${esc(b.city)}">${nightsBetween(b.from, b.to) >= 4 ? esc(b.city) : ''}</span>`).join('')}</div>`;
  const ptoLine = r.pto ? `<b class="${s.pto > r.pto.have ? 'over' : ''}">${s.pto}</b> of ${r.pto.have} days off${s.pto > r.pto.have ? ` (${r.pto.max} at most)` : ''}` : `<b>${s.pto}</b> days off`;
  const summary = `<article class="card hero plan-sum">
      <h3>${esc(r.name)}: ${s.total} nights</h3>
      <div class="meta">${esc(fmtDay(s.days[0].d))} to ${esc(fmtDay(s.days[s.days.length - 1].d))}. ${ptoLine}.</div>
      ${r.note ? `<p class="note">${esc(r.note)}</p>` : ''}
      ${window.KanchiConsole?.routeMap(s.bs.map(b => ({ city: esc(b.city), nights: nightsBetween(b.from, b.to) }))) || ''}
      ${bar}
      <ul class="citylist">${cities.map(c => `<li><b><i class="sw ${tone(c)}"></i>${esc(c)}</b><span>${s.nights[c]} night${s.nights[c] === 1 ? '' : 's'}</span><span>${s.shows[c] ? s.shows[c] + ' show' + (s.shows[c] > 1 ? 's' : '') : ''}</span><button class="linklike" data-plan-ideas="${esc(c)}">${s.ideas[c] || 0} ideas</button></li>`).join('')}</ul>
      ${s.warn.length ? `<ul class="warn">${s.warn.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      ${changeNote(r)}
      <div class="actions">${act?.id === r.id ? '<span class="tag have">Today follows this one</span>' : `<button class="btn small primary" data-route-use="${r.id}">Use this one in Trip mode</button>`}<button class="btn small" data-route-edit="${r.id}">Days off and name</button><button class="btn small" data-goto="map">Map</button></div>
    </article>`;
  const typeTag = x => x.type === 'weekend' ? '<span class="dtag wk">Weekend</span>'
    : `<button class="dtag ${x.type}" data-rday="${r.id}:${x.d}" aria-label="${x.type === 'off' ? 'Day off. Tap to make it a meeting day' : x.type === 'focus' ? 'Focus day. Tap to take it off' : 'Meeting day. Tap to make it a focus day'}">${x.type === 'off' ? 'Off' : x.type === 'focus' ? 'Focus' : 'Meet'}</button>`;
  let lastBlock = null; const seenCity = new Set();
  const away = (it, x) => it.kind === 'ticket' && regionOf(it.city) && regionOf(it.city) !== regionOf(x.city);
  const fixRow = (it, x) => `<div class="fix ${it.status === 'new' ? 'new' : ''} ${away(it, x) ? 'clash' : ''}">${it.time ? `<time>${esc(it.time)}</time> ` : ''}${esc(it.title)}${it.status === 'new' ? ' <span class="tag">just found</span>' : it.status === 'maybe' ? ' <span class="tag">maybe</span>' : ''}${away(it, x) ? ` <span class="away">in ${esc(String(it.city).split(',')[0])}</span>` : ''}</div>`;
  const rows = s.days.map(x => {
    let head = '';
    if (x.block && x.block !== lastBlock && x.d >= x.block.from) {
      lastBlock = x.block;
      const n = nightsBetween(x.block.from, x.block.to), c = x.block.city;
      const ideas = live(state.pins).filter(p => !p.passed && !p.done && scopeOf(p) === 'place' && cityIdea(c, p)).sort((a, b) => placeRank(a) - placeRank(b) || a.name.localeCompare(b.name));
      const again = seenCity.has(c); seenCity.add(c);
      const about = again ? '' : x.block.about || stopAbout(c);
      head = `<li class="bhead"><div class="bh"><b>${esc(c)}</b><span>${n} night${n === 1 ? '' : 's'}, ${esc(shortDay(x.block.from))} to ${esc(shortDay(x.block.to))}</span><button class="pen linklike" data-block-edit="${r.id}:${x.block.from}">Edit</button></div>
        ${about ? `<p class="babout">${esc(about)}</p>` : ''}
        ${x.block.goal ? `<p class="bgoal"><span>Why here</span>${esc(x.block.goal)}</p>` : ''}
        ${x.block.note ? `<p class="bnote">${esc(x.block.note)}</p>` : ''}
        ${ideas.length && !again ? `<button class="bideas" data-plan-ideas="${esc(c)}"><span>Your ideas here</span>${ideas.slice(0, 4).map(p => esc(p.name)).join(' · ')}${ideas.length > 4 ? ` · <i>+${ideas.length - 4} more</i>` : ''}</button>` : ''}</li>`;
    }
    const its = s.fixed[x.d] || [];
    // Low-priority shows: only near you, and only as "if you're free"; elsewhere they're hidden
    const main = its.filter(it => !it.low), spare = its.filter(it => it.low && !away(it, x));
    const free = !main.length && !x.move;
    const wd = new Date(x.d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' });
    const work = x.type === 'work' && P().meeting ? `Meetings from ${meetingJst(x.d)}` : x.type === 'focus' ? 'Focus: Japan daytime' : '';
    return head + `<li class="dayrow ${x.type}">
      <div class="dd"><b>${new Date(x.d + 'T12:00:00Z').getUTCDate()}</b><span>${wd}</span></div>
      <div class="grow">
        ${x.move ? `<div class="move">${esc(x.move)}</div>` : ''}
        ${main.map(it => fixRow(it, x)).join('')}
        ${free ? '<div class="free">Free day</div>' : ''}
        ${spare.length ? `<div class="spare"><span>If you're free:</span> ${spare.map(it => `${it.time ? esc(it.time) + ' ' : ''}${esc(it.title)}`).join('; ')}</div>` : ''}
        ${work || x.hol ? `<div class="meta">${esc([work, x.hol].filter(Boolean).join('. '))}</div>` : ''}
      </div>
      <div class="dtags">${typeTag(x)}</div>
    </li>`;
  }).join('');
  return `${segs}${summary}${missSection(r)}${passCheck(r)}
    <ol class="days">${rows}</ol>
    <div class="toolbar"><button class="btn" data-add-block="${r.id}">Add a stop</button><button class="btn" data-add-route>New draft</button></div>
    <p class="intro">Meet days keep your daytime free and put you online in the evening${P().meeting ? ` for ${esc(P().meeting)} meetings in ${esc(P().home)} time` : ''}. Focus days are a Japan-daytime workday, handed off before ${P().home ? esc(P().home) : 'home'} wakes up. Tap a day to switch Meet, Focus, Off. For a bigger reshuffle, tell Claude "rework my route".</p>`;
}
function saveRoute(r) { const x = { ...r, blocks: sortedBlocks(r) }; const before = state.routes.find(y => y.id === r.id); if (before && !before.del) { const m0 = new Set(missedList(before).map(m => m.key)), m1 = missedList(x); const keys1 = new Set(m1.map(m => m.key)); lastChange = { rid: r.id, caught: missedList(before).filter(m => !keys1.has(m.key)).map(m => m.title), missed: m1.filter(m => !m0.has(m.key)).map(m => m.title) }; } if (r.active) { const i = state.routes.findIndex(y => y.id === r.id); state.routes[i] = x; syncHotelDates(); } upsert('routes', x); }
function editBlock(rid, from) {
  const r = state.routes.find(x => x.id === rid);
  const bs = sortedBlocks(r), last = bs[bs.length - 1];
  const b = from ? bs.find(x => x.from === from) : { city: 'Tokyo', from: last ? last.to : (tripStart() || new Date().toLocaleDateString('en-CA')), to: ymdAdd(last ? last.to : (tripStart() || new Date().toLocaleDateString('en-CA')), 2), note: '' };
  openForm({
    title: from ? 'Edit stop' : 'Add a stop',
    value: { ...b, city: R_CITIES.includes(b.city) ? b.city : 'Other', other: R_CITIES.includes(b.city) ? '' : b.city },
    fields: [
      { k: 'city', label: 'City', type: 'select', options: R_CITIES.map(c => [c, c]) },
      { k: 'other', label: 'If Other, which place', ph: 'Takamatsu' },
      { k: 'from', label: 'Arrive (first night)', type: 'date', req: true },
      { k: 'to', label: 'Leave (morning after the last night)', type: 'date', req: true },
      { k: 'note', label: 'Note', ph: 'Ghibli Park day, Kansai day trips' },
      ...(from ? [{ k: 'ripple', label: 'If the dates change', type: 'select', options: [['shift', 'Move the later stops with it'], ['next', 'Give or take days from the next stop']] }] : []),
    ],
    onSave: v => {
      if (v.to <= v.from) { toast('Leave has to be after arrive'); return; }
      const nb = { city: v.city === 'Other' ? (v.other || 'Other') : v.city, from: v.from, to: v.to, note: v.note };
      if (!from) return saveRoute({ ...r, blocks: [...(r.blocks || []), nb] });
      const out = reshape(r, b, nb, v.ripple || 'shift');
      if (out.error) { toast(out.error); return; }
      saveRoute(out);
    },
    onDelete: from ? () => { const len = nightsBetween(b.from, b.to); saveRoute(shiftAfter({ ...r, blocks: r.blocks.filter(x => x.from !== from) }, b.to, -len)); } : null,
  });
}
/* Move every stop (and day off) from `at` onward by n days */
function shiftAfter(r, at, n) {
  if (!n) return r;
  return { ...r, blocks: (r.blocks || []).map(x => x.from >= at ? { ...x, from: ymdAdd(x.from, n), to: ymdAdd(x.to, n) } : x), off: (r.off || []).map(d => d >= at ? ymdAdd(d, n) : d), focus: (r.focus || []).map(d => d >= at ? ymdAdd(d, n) : d) };
}
/* Change one stop's dates; later stops either move with it or the next stop absorbs the difference */
function reshape(r, old, nb, mode) {
  const bs = sortedBlocks(r), i = bs.findIndex(x => x.from === old.from);
  const prev = bs[i - 1], next = bs[i + 1];
  const dTo = nightsBetween(old.to, nb.to), dFrom = nightsBetween(old.from, nb.from);
  let out = { ...r, blocks: bs.map(x => ({ ...x })) };
  if (dTo && mode === 'shift') out = shiftAfter({ ...out, blocks: out.blocks.filter((_, j) => j !== i) }, old.to, dTo), out.blocks.push(nb);
  else {
    out.blocks[i] = nb;
    if (dTo && next) { if (nb.to >= next.to) return { error: `That would swallow ${next.city}. Shorten it or delete it first.` }; out.blocks[i + 1].from = nb.to; }
  }
  if (dFrom) {
    const bl = sortedBlocks(out), k = bl.findIndex(x => x.from === nb.from && x.city === nb.city), p = bl[k - 1];
    if (p) { if (nb.from <= p.from) return { error: `That would swallow ${p.city}.` }; p.to = nb.from; }
    else if (out.leave) out.leave = ymdAdd(out.leave, dFrom);
    out.blocks = bl;
  }
  return out;
}
/* Shows and dated tickets this draft would miss, with the smallest change that catches each one */
function missedList(r) {
  const days = routeDays(r), fixed = fixedByDay(), bs = sortedBlocks(r), out = [];
  if (!days.length) return out;
  const first = days[0].d, last = days[days.length - 1].d, byDay = Object.fromEntries(days.map(x => [x.d, x]));
  Object.entries(fixed).forEach(([d, its]) => its.forEach(it => {
    if (it.kind !== 'ticket' || it.low || d < '2027-03-01' || d > '2027-04-30') return;
    const R = regionOf(it.city), where = String(it.city || '').split(',')[0], x = byDay[d];
    let why = '';
    if (!x) why = d < first ? 'before you arrive' : 'after you fly home';
    else if (R && R !== regionOf(x.city) && !(x.move && x.move.includes(where))) why = `you're in ${x.city || 'transit'} that day`;
    if (!why) return;
    out.push({ key: it.id || it.title + d, id: it.id, title: it.title, d, where, why, low: it.low, status: it.status, fix: fixFor(r, bs, R, d, it.title) });
  }));
  return out.sort((a, b) => a.d.localeCompare(b.d));
}
function fixFor(r, bs, R, d, title) {
  const opts = [], pl = n => n > 1 ? 's' : '';
  bs.forEach((b, i) => {
    if (regionOf(b.city) !== R) return;
    const prev = bs[i - 1], next = bs[i + 1];
    if (d >= b.to) {
      const need = nightsBetween(b.to, d) + 1, to = ymdAdd(d, 1);
      if (need > 3) return;
      if (next && nightsBetween(next.from, next.to) > need) opts.push({ text: `Stay in ${b.city} ${need} more night${pl(need)}, until ${fmtDay(to)}. ${next.city} gets ${need} fewer.`, apply: { from: b.from, to, mode: 'next' }, cost: need });
      opts.push({ text: `Stay in ${b.city} ${need} more night${pl(need)}${next ? ` and push the rest ${need} day${pl(need)} later` : ''}. The trip gets ${need} day${pl(need)} longer.`, apply: { from: b.from, to, mode: 'shift' }, cost: need + 2 });
    } else if (d < b.from) {
      const need = nightsBetween(d, b.from);
      if (need > 3) return;
      if (prev && nightsBetween(prev.from, prev.to) > need) opts.push({ text: `Get to ${b.city} ${need} day${pl(need)} earlier, on ${fmtDay(d)}. ${prev.city} gets ${need} fewer.`, apply: { from: b.from, newFrom: d, to: b.to, mode: 'next' }, cost: need });
      else if (!prev) opts.push({ text: `Arrive ${need} day${pl(need)} earlier, on ${fmtDay(d)}. The trip gets longer.`, apply: { from: b.from, newFrom: d, to: b.to, mode: 'next' }, cost: need + 2 });
    }
  });
  return opts.sort((a, b) => a.cost - b.cost)[0] || null;
}
let lastChange = null, planFixes = [];
const PIN_AREAS = { Tokyo: 'Tokyo', 'Tokyo day trip': 'Tokyo day trips', Osaka: 'Osaka', 'Kansai spoke': 'Kyoto and Kansai', Hokkaido: 'Hokkaido', Nagoya: 'Nagoya' };
function changeNote(r) {
  if (!lastChange || lastChange.rid !== r.id || (!lastChange.caught.length && !lastChange.missed.length)) return '';
  const list = a => a.map(esc).join(', ');
  return `<div class="changed">${lastChange.caught.length ? `<p><b>Now you catch</b> ${list(lastChange.caught)}</p>` : ''}${lastChange.missed.length ? `<p><b>Now you miss</b> ${list(lastChange.missed)}</p>` : ''}</div>`;
}
/* Not a popup: a quiet card listing what this draft leaves out, with a one-tap change where one is small enough */
function missSection(r) {
  const miss = missedList(r);
  planFixes = [];
  const covered = new Set(sortedBlocks(r).flatMap(b => CITY_PINS[b.city] || [b.city]));
  const left = Object.entries(PIN_AREAS).filter(([k]) => !covered.has(k)).map(([k, name]) => [name, live(state.pins).filter(p => !p.passed && !p.done && p.block === k).length]).filter(([, n]) => n);
  const bs = sortedBlocks(r), gaps = [];
  for (let i = 1; i < bs.length; i++) if (bs[i].from > bs[i - 1].to) gaps.push({ a: bs[i - 1], b: bs[i], n: nightsBetween(bs[i - 1].to, bs[i].from) });
  if (!miss.length && !left.length && !gaps.length) return '';
  const fixBtn = (apply, label, title) => { planFixes.push({ rid: r.id, apply, title }); return `<button class="btn small" data-fix="${planFixes.length - 1}">${esc(label)}</button>`; };
  const gapRows = gaps.map(g => `<li><div class="mhead"><time>${esc(shortDay(g.a.to))}</time><b>${g.n} night${g.n > 1 ? 's' : ''} with no stop</b></div>
      <div class="meta">Between ${esc(g.a.city)} and ${esc(g.b.city)}, ${esc(shortDay(g.a.to))} to ${esc(shortDay(g.b.from))}.</div>
      <div class="mfix wrap">${fixBtn({ shift: g.b.from, n: -g.n }, `Move the rest ${g.n} day${g.n > 1 ? 's' : ''} earlier`, 'the gap')}${fixBtn({ from: g.a.from, to: g.b.from, mode: 'next' }, `Stay in ${g.a.city} longer`, 'the gap')}${fixBtn({ from: g.b.from, newFrom: g.a.to, to: g.b.to, mode: 'next' }, `Go to ${g.b.city} sooner`, 'the gap')}</div></li>`).join('');
  const rows = miss.map(m => {
    const btn = m.fix ? fixBtn(m.fix.apply, 'Do it', m.title) : '';
    return `<li><div class="mhead"><time>${esc(shortDay(m.d))}</time><b>${esc(m.title)}</b>${m.status === 'new' ? ' <span class="tag">just found</span>' : ''}</div>
      <div class="meta">${m.where ? esc(m.where) + '. ' : ''}You'd miss it: ${esc(m.why)}.</div>
      ${m.fix ? `<div class="mfix"><span>${esc(m.fix.text)}</span>${btn}</div>` : ''}</li>`;
  }).join('');
  return `<article class="card misses"><h3>This draft misses</h3>
    ${miss.length || gaps.length ? `<ul class="misslist">${gapRows}${rows}</ul>` : ''}
    ${left.length ? `<p class="meta">Not in this draft: ${left.map(([n, c]) => `${esc(n)} (${c} idea${c === 1 ? '' : 's'})`).join(', ')}.</p>` : ''}
  </article>`;
}
function applyFix(rid, fx) {
  const r = state.routes.find(x => x.id === rid);
  if (fx.shift) return saveRoute(shiftAfter(r, fx.shift, fx.n));
  const old = sortedBlocks(r).find(x => x.from === fx.from);
  if (!old) return;
  const out = reshape(r, old, { ...old, from: fx.newFrom || old.from, to: fx.to }, fx.mode);
  if (out.error) { toast(out.error); return; }
  saveRoute(out);
}
function editRoute(id) {
  const r = id ? state.routes.find(x => x.id === id) : { id: uid('r'), name: 'New draft', order: routes().length + 1, blocks: [{ city: 'Tokyo', from: tripStart() || new Date().toLocaleDateString('en-CA'), to: ymdAdd(tripStart() || new Date().toLocaleDateString('en-CA'), 7), note: '' }], off: [], focus: [], pto: P().pto || { have: 0, max: 0 } };
  openForm({
    title: id ? 'Draft settings' : 'New draft',
    value: { name: r.name, leave: r.leave || '', have: r.pto?.have ?? P().pto?.have ?? 0, max: r.pto?.max ?? P().pto?.max ?? 0 },
    fields: [
      { k: 'name', label: 'Name', req: true },
      { k: 'leave', label: `Fly out of ${P().home} (date)`, type: 'date' },
      { k: 'have', label: 'Days off you have', type: 'number' },
      { k: 'max', label: 'Most you could get', type: 'number' },
    ],
    onSave: v => { localStorage.setItem('kanchi.route', r.id); saveRoute({ ...r, name: v.name, leave: v.leave || undefined, pto: { have: +v.have || 0, max: +v.max || 0 } }); },
    onDelete: id ? () => remove('routes', id) : null,
  });
}
function todayRoute() {
  const r = activeRoute();
  if (!r) return '';
  const d = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' });
  const x = routeDays(r).find(y => y.d === d);
  if (!x) return '';
  const n = (CITY_PINS[x.city] ? live(state.pins).filter(p => !p.passed && !p.done && CITY_PINS[x.city].includes(p.block)).length : 0);
  return `<article class="card hero"><h3>${esc(x.move || x.city)}</h3>
    <div class="meta">${esc(dayLabel(x))}${x.hol ? '. ' + esc(x.hol) : ''}</div>
    <div class="actions"><button class="btn small primary" data-plan-ideas="${esc(x.city)}">${n} ideas in ${esc(x.city)}</button></div></article>`;
}

/* ---------- Map: offline city maps (OpenStreetMap via Protomaps) ---------- */
const MAPS = {
  tokyo: { name: 'Tokyo', center: [139.775, 35.69], zoom: 12 },
  osaka: { name: 'Osaka', center: [135.50, 34.68], zoom: 12.5 },
  kyoto: { name: 'Kyoto', center: [135.765, 35.005], zoom: 12.5 },
  nara: { name: 'Nara', center: [135.83, 34.685], zoom: 13.5 },
  nagoya: { name: 'Nagoya', center: [136.93, 35.16], zoom: 12 },
  sapporo: { name: 'Sapporo', center: [141.35, 43.06], zoom: 12.5 },
};
const CITY_MAP = { Tokyo: ['tokyo'], Osaka: ['osaka', 'kyoto', 'nara'], Kyoto: ['kyoto', 'osaka'], Nagoya: ['nagoya'], Hokkaido: ['sapporo'] };
const MAP_CACHE = 'kanchi-maps';
const MAP_LIBS = ['lib/maplibre-gl.js', 'lib/maplibre-gl.css', 'lib/pmtiles.js', 'maps/layers.json'];
const FONT_FILES = ['Noto Sans Regular', 'Noto Sans Medium', 'Noto Sans Italic'].flatMap(f => ['0-255', '256-511', '8192-8447'].map(r => `maps/fonts/${f}/${r}.pbf`));
const ESS = [['konbini', 'Konbini', '#8A919E'], ['atm', 'ATMs', '#2E7BD6'], ['locker', 'Lockers', '#B07A2A'], ['drugstore', 'Drugstores', '#C2334B'], ['toilet', 'Toilets', '#5BA7A0']];
let mapSizes = {}; fetch('maps/index.json').then(r => r.json()).then(j => { mapSizes = j; }).catch(() => {});
let mapObj = null, mapEl = null, mapCity = null, mapStatus = {}, mapLibsP = null, mapDl = null;
const mapIds = () => { const r = activeRoute(); const ids = r ? [...new Set(sortedBlocks(r).flatMap(b => CITY_MAP[b.city] || []))] : []; return ids.length ? ids : ['tokyo']; };
async function mapCached(id) { if (!('caches' in window)) return false; const c = await caches.open(MAP_CACHE); return !!(await c.match(`maps/${id}.pmtiles`)); }
function loadMapLibs() {
  if (mapLibsP) return mapLibsP;
  const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'lib/maplibre-gl.css'; document.head.appendChild(css);
  const js = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
  mapLibsP = Promise.all([js('lib/maplibre-gl.js'), js('lib/pmtiles.js')]).then(() => fetch('maps/layers.json')).then(r => r.json()).then(layers => {
    const proto = new pmtiles.Protocol(); maplibregl.addProtocol('pmtiles', proto.tile); return { proto, layers };
  }).catch(e => { mapLibsP = null; throw e; });
  return mapLibsP;
}
async function downloadMap(id) {
  if (mapDl) return;
  mapDl = { id, got: 0, total: 0 }; render();
  try {
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    const c = await caches.open(MAP_CACHE);
    for (const u of [...MAP_LIBS, ...FONT_FILES, `maps/${id}-essentials.json`]) { const r = await fetch(u, { cache: 'reload' }); if (r.ok) await c.put(u, r); }
    const r = await fetch(`maps/${id}.pmtiles`, { cache: 'reload' });
    if (!r.ok) throw new Error('This city map isn\'t built yet');
    mapDl.total = +r.headers.get('content-length') || 0;
    const rd = r.body.getReader(), parts = [];
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); mapDl.got += value.length; const el = $('#map-dl'); if (el) el.textContent = `Downloading ${(mapDl.got / 1e6).toFixed(0)}${mapDl.total ? ' of ' + (mapDl.total / 1e6).toFixed(0) : ''} MB…`; }
    await c.put(`maps/${id}.pmtiles`, new Response(new Blob(parts), { headers: { 'content-type': 'application/octet-stream' } }));
    mapStatus[id] = true; toast(MAPS[id].name + ' map saved for offline');
    if (mapCity === id) { mapObj?.remove(); mapObj = null; mapCity = null; }
  } catch (e) { toast(e.message || 'Download failed'); }
  mapDl = null; render();
}
async function deleteMap(id) { const c = await caches.open(MAP_CACHE); await c.delete(`maps/${id}.pmtiles`); await c.delete(`maps/${id}-essentials.json`); mapStatus[id] = false; if (mapCity === id) { mapObj?.remove(); mapObj = null; mapCity = null; } render(); }
function mapPoints(ess) {
  const f = (lng, lat, props) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: props });
  const ideas = live(state.pins).filter(p => p.lat && !p.passed && scopeOf(p) === 'place').map(p => f(p.lng, p.lat, { kind: 'idea', id: p.id, name: p.name, sub: [p.area, p.cat].filter(Boolean).join('. '), done: !!p.done }));
  const hotels = live(state.hotels).filter(h => h.lat && !h.passed).map(h => f(h.lng, h.lat, { kind: h.status === 'booked' ? 'booked' : 'hotel', id: h.id, name: h.name, sub: h.status === 'booked' ? 'Booked' : h.saved ? 'Saved hotel' : 'Hotel option' }));
  const es = (ess?.items || []).map(([lat, lng, kind, name]) => f(lng, lat, { kind, name: name || ESS.find(e => e[0] === kind)[1].replace(/s$/, ''), sub: '' }));
  return { mine: { type: 'FeatureCollection', features: [...ideas, ...hotels] }, ess: { type: 'FeatureCollection', features: es } };
}
function mapLayersOn() { return JSON.parse(localStorage.getItem('kanchi.mapEss') || '["konbini","atm"]'); }
function applyMapFilters() {
  if (!mapObj?.getLayer('ess')) return;
  mapObj.setFilter('ess', ['in', ['get', 'kind'], ['literal', mapLayersOn()]]);
}
let mapWant = '';
async function openMap(id) {
  const slot = $('#map-slot');
  if (!slot) return;
  mapWant = id; // a quick second tap wins over a map still loading
  if (!mapEl) { mapEl = document.createElement('div'); mapEl.className = 'map'; }
  slot.appendChild(mapEl);
  const con = document.documentElement.dataset.theme === 'console';
  const dark = con || document.documentElement.dataset.theme === 'dark' || (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  const look = dark ? 'night' : 'day', skin = con ? 'console-' + effMode() : look;
  if (mapObj && mapCity === id && mapObj._look === skin) { mapObj.resize(); refreshMapData(); return; }
  let libs;
  try { libs = await loadMapLibs(); } catch { slot.innerHTML = '<div class="empty">The map needs one download first. Connect to the internet and open Map again.</div>'; return; }
  mapObj?.remove(); mapObj = null;
  const cached = await mapCached(id);
  let url = new URL(`maps/${id}.pmtiles`, location.href).href;
  if (cached) {
    const blob = await (await (await caches.open(MAP_CACHE)).match(`maps/${id}.pmtiles`)).blob();
    const p = new pmtiles.PMTiles(new pmtiles.FileSource(new File([blob], `${id}.pmtiles`)));
    libs.proto.add(p); url = `${id}.pmtiles`;
  }
  let ess = null;
  try { ess = await (await fetch(`maps/${id}-essentials.json`)).json(); } catch { /* none yet */ }
  if (mapWant !== id) return;
  const pts = mapPoints(ess), m = MAPS[id];
  const st = getComputedStyle(document.documentElement);
  const accent = st.getPropertyValue('--accent').trim(), ok = st.getPropertyValue('--ok').trim(), ink = st.getPropertyValue('--ink').trim(), bg = st.getPropertyValue('--bg').trim();
  mapObj = new maplibregl.Map({
    container: mapEl, center: m.center, zoom: m.zoom, maxZoom: 18, attributionControl: { compact: true },
    style: {
      version: 8, glyphs: location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, '') + 'maps/fonts/{fontstack}/{range}.pbf',
      sources: { osm: { type: 'vector', url: 'pmtiles://' + url, attribution: '© <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>, <a href="https://protomaps.com">Protomaps</a>' }, mine: { type: 'geojson', data: pts.mine }, ess: { type: 'geojson', data: pts.ess } },
      layers: [...libs.layers[look],
        { id: 'ess', type: 'circle', source: 'ess', minzoom: 12, paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 2.5, 17, 6], 'circle-color': ['match', ['get', 'kind'], ...ESS.flatMap(e => [e[0], e[2]]), '#888'], 'circle-stroke-width': 1, 'circle-stroke-color': bg } },
        { id: 'mine', type: 'circle', source: 'mine', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 5, 16, 10], 'circle-color': ['match', ['get', 'kind'], 'idea', accent, 'booked', ok, 'hotel', bg, '#888'], 'circle-stroke-width': ['match', ['get', 'kind'], 'hotel', 3, 2], 'circle-stroke-color': ['match', ['get', 'kind'], 'hotel', ok, ink], 'circle-opacity': ['case', ['==', ['get', 'done'], true], .45, 1] } },
        { id: 'mine-label', type: 'symbol', source: 'mine', minzoom: 12.5, layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Medium'], 'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-max-width': 9, 'text-optional': true }, paint: { 'text-color': ink, 'text-halo-color': bg, 'text-halo-width': 1.5 } },
      ],
    },
  });
  mapObj._look = skin; mapCity = id;
  mapObj.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: false }), 'top-right');
  mapObj.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true }), 'top-right');
  mapObj.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  mapObj.on('load', applyMapFilters);
  const pop = e => {
    const p = e.features[0].properties, [lng, lat] = e.features[0].geometry.coordinates;
    new maplibregl.Popup({ offset: 10, maxWidth: '260px' }).setLngLat([lng, lat]).setHTML(`<b>${esc(p.name)}</b>${p.sub ? `<div>${esc(p.sub)}</div>` : ''}<div class="pop-act">${linkBtn(`https://www.google.com/maps/search/?api=1&query=${lat},${lng}`, 'Directions')}${p.kind === 'idea' ? `<button class="btn small" data-info="w:${p.id}">Details</button>` : p.kind === 'hotel' || p.kind === 'booked' ? `<button class="btn small" data-info="h:${p.id}">Details</button>` : ''}</div>`).addTo(mapObj);
  };
  ['mine', 'ess'].forEach(l => { mapObj.on('click', l, pop); mapObj.on('mouseenter', l, () => (mapObj.getCanvas().style.cursor = 'pointer')); mapObj.on('mouseleave', l, () => (mapObj.getCanvas().style.cursor = '')); });
}
function refreshMapData() {
  const s = mapObj?.getSource('mine'); if (!s) return;
  s.setData(mapPoints(null).mine);
}
function viewMapTab() {
  const ids = mapIds();
  let id = localStorage.getItem('kanchi.mapCity');
  if (!ids.includes(id) && !MAPS[id]) id = ids[0];
  const on = mapLayersOn();
  const saved = mapStatus[id];
  const dl = mapDl ? `<span class="meta" id="map-dl">Downloading…</span>` : saved ? `<span class="tag have">Saved for offline</span><button class="linklike small" data-map-del="${id}">Remove</button>` : `<button class="btn small primary" data-map-get="${id}">Save ${esc(MAPS[id].name)} for offline${mapSizes[id] ? ` (${mapSizes[id]} MB)` : ''}</button>`;
  const noGeo = live(state.pins).filter(p => !p.lat && !p.passed && p.block && p.block !== 'Any').length;
  return `<div class="maptools" id="maptools">
      <div class="filters scroll">${[...new Set([...ids, ...Object.keys(mapStatus).filter(k => mapStatus[k])])].map(c => `<button data-map-city="${c}" aria-pressed="${c === id}">${esc(MAPS[c]?.name || c)}</button>`).join('')}</div>
      <div class="maplegend"><span class="key-dot idea"></span><span>Your ideas</span><span class="key-dot hotel"></span><span>Hotels</span><span class="key-dot booked"></span><span>Booked</span></div>
      <div class="filters scroll">${ESS.map(([k, l, c]) => `<button data-map-ess="${k}" aria-pressed="${on.includes(k)}"><i style="background:${c}"></i>${l}</button>`).join('')}</div>
      <div class="row map-dlrow">${dl}</div>
    </div>
    <div id="map-slot" class="map-slot"></div>
    ${cityGuide(id)}
    ${noGeo ? `<p class="meta" style="margin:8px 4px">${noGeo} ideas aren't on the map yet. "Sort my wishlist" adds their spots.</p>` : ''}
    <p class="meta" style="margin:8px 4px 16px">Map data © OpenStreetMap contributors. Essentials are what volunteers have mapped, so some will be missing.</p>`;
}
function cityGuide(id) {
  const g = live(state.guides).find(x => x.map === id);
  const food = live(state.pins).filter(p => wishType(p) === 'food' && !p.passed && (p.map === id || (MAPS[id] && p.lat && Math.abs(p.lat - MAPS[id].center[1]) < .2 && Math.abs(p.lng - MAPS[id].center[0]) < .25)));
  return `<h2 class="sec-title">${esc(MAPS[id].name)} notes</h2>
    ${g ? g.notes.map((n, i) => `<details class="card guide" ${i === 0 ? 'open' : ''}><summary><h3>${esc(n.title)}</h3></summary><div class="note">${esc(n.body)}</div></details>`).join('') : `<div class="empty">No notes for ${esc(MAPS[id].name)} yet. Ask Claude for "${esc(MAPS[id].name)} notes" before you go.</div>`}
    <article class="card"><h3>Food and drink</h3>
      ${food.length ? `<ul class="foodlist">${food.sort((a, b) => (b.tabelog || 0) - (a.tabelog || 0)).slice(0, 8).map(p => `<li><b>${esc(p.name)}</b>${p.tabelog ? ` <span class="tag">Tabelog ${esc(p.tabelog)}</span>` : ''}<div class="meta">${esc([p.area, p.why].filter(Boolean).join('. '))}</div></li>`).join('')}</ul>` : '<p class="note">None yet. Tell Claude "find food near my hotel" or near anywhere you\'ll be. Picks land in Ideas and on this map, each with its Tabelog score.</p>'}
    </article>
    ${g?.sources?.length ? `<p class="meta" style="margin:8px 4px">Sources: ${g.sources.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(hostOf(u))}</a>`).join(', ')}</p>` : ''}`;
}
/* Read-only details for a map pin, with Edit as a second step */
function showInfo(kind, id) {
  const f = $('#sheet-form'), dlg = $('#sheet');
  let html = '';
  if (kind === 'w') {
    const p = state.pins.find(x => x.id === id); if (!p) return;
    const row = (t, x) => x ? `<p class="note"><b>${t}</b> ${esc(x)}</p>` : '';
    html = `<h2>${esc(p.name)}</h2><div class="meta">${esc([p.area, p.block, p.cat, WHEN_TXT[p.when] || p.when].filter(Boolean).join('. '))}</div>
      ${p.tabelog ? `<span class="tag">Tabelog ${esc(p.tabelog)}</span>` : ''}${p.book && !/^no$/i.test(p.book) ? '<span class="tag verify">Book ahead</span>' : ''}${p.geo === 'approx' ? '<span class="tag verify">Map spot is approximate</span>' : ''}
      ${p.why ? `<p class="note">${esc(p.why)}</p>` : ''}${row('Station:', p.station)}${row('Hours:', p.hours)}${row('Cost:', p.price)}${p.note ? `<p class="note">${esc(p.note)}</p>` : ''}
      ${!p.why && !p.station && !p.hours && !p.note ? '<p class="note">No details yet. Say "sort my wishlist" and Claude fills in the station, hours and why it\'s worth it.</p>' : ''}
      <div class="actions">${linkBtn(`https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`, 'Directions')}${p.link ? linkBtn(p.link, 'Where I saw it') : ''}</div>`;
  } else {
    const h = state.hotels.find(x => x.id === id); if (!h) return;
    html = `<h2>${esc(h.name)}</h2><div class="meta">${esc([h.area, h.status === 'booked' ? 'Booked' : h.saved ? 'Saved' : ''].filter(Boolean).join('. '))}</div>
      ${h.geo === 'approx' ? '<span class="tag verify">Map spot is approximate</span>' : ''}
      ${hotelInfo(h) || '<p class="note">Not researched yet. Tap + Save on it in Book, then say "research my hotels".</p>'}${h.note ? `<p class="note">${esc(h.note)}</p>` : ''}
      <div class="actions">${linkBtn(`https://www.google.com/maps/search/?api=1&query=${h.lat},${h.lng}`, 'Directions')}${linkBtn(h.official || h.info?.link || h.link, h.official ? 'Official site' : 'Hotel site')}</div>`;
  }
  f.innerHTML = `<div class="info">${html}</div><div class="sheet-actions"><button type="button" class="btn" data-act="edit">Edit</button><button type="button" class="btn primary" data-act="close">Close</button></div>`;
  f.onsubmit = e => { e.preventDefault(); dlg.close(); };
  f.onclick = e => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'close') dlg.close();
    if (a === 'edit') { dlg.close(); kind === 'w' ? editWish(id) : editHotel(id); }
  };
  dlg.showModal();
}
async function afterMapRender() {
  if (tab !== 'map') return;
  const ids = mapIds(); let id = localStorage.getItem('kanchi.mapCity'); if (!MAPS[id]) id = ids[0];
  if (!(id in mapStatus)) { mapStatus[id] = await mapCached(id); if (tab === 'map') { render(); return; } }
  openMap(id);
}


/* ---------- Book: everything still to secure (Prep) ---------- */
const BOOK_SEGS = [['flights', '飛', 'Flights'], ['hotels', '宿', 'Hotels'], ['tickets', '券', 'Tickets']];
function viewBook() {
  const seg = localStorage.getItem('kanchi.bookSeg') || 'flights';
  const v = { flights: viewFlights, hotels: viewHotels, tickets: viewTickets }[seg] || viewFlights;
  return `<div class="seg" role="tablist">${BOOK_SEGS.map(([id, kj, en]) => `<button role="tab" data-seg="${id}" aria-selected="${seg === id}"><span lang="ja">${kj}</span> ${en}</button>`).join('')}</div>${v()}`;
}
/* Things you already have, wherever they were tracked: they live in Wallet, not in Book. */
function walletExtras() {
  const refs = new Set(live(state.bookings).map(b => b.ref).filter(Boolean));
  const ts = live(state.tickets).filter(t => t.status === 'have' && !refs.has(t.id)).map(t => ({ id: t.id, title: t.name, kind: 'ticket', at: t.when, place: t.where, note: t.note, link: t.link, edit: `data-edit-t="${t.id}"` }));
  const hs = live(state.hotels).filter(h => h.status === 'booked' && !refs.has(h.id)).map(h => ({ id: h.id, title: h.name, kind: 'hotel', at: h.checkIn ? h.checkIn + 'T15:00:00+09:00' : '', place: h.area, note: [h.checkIn ? `${fmtDay(h.checkIn)} to ${fmtDay(h.checkOut)}` : '', h.cancelBy ? 'Free cancellation until ' + fmtLocal(h.cancelBy) : '', h.note].filter(Boolean).join('. '), link: h.link, extra: hotelWatch(h), edit: `data-edit-h="${h.id}"` }));
  return [...ts, ...hs];
}
/* ---------- Japanese help (Trip) ---------- */
function viewJapanese() {
  return `${viewPhrases()}<h2 class="sec-title">Search nearby</h2>${viewEat()}`;
}

/* ---------- Wishlist: ideas for free time, anywhere in Japan ---------- */
const W_TYPES = [['food', 'Food & drink'], ['music', 'Music & shows'], ['museum', 'Museums'], ['sight', 'Sights'], ['shop', 'Shops'], ['nature', 'Nature & onsen'], ['other', 'Other']];
function wishType(p) {
  if (p.type) return p.type;
  const c = (p.cat || '') + ' ' + (p.name || '');
  if (/live music|wrestl|show|theat|sport|musical|concert/i.test(c)) return 'music';
  if (/museum/i.test(c)) return 'museum';
  if (/onsen|hik|nature|garden|park\b/i.test(c)) return 'nature';
  if (/shop|record|cloth|market|store/i.test(c)) return 'shop';
  if (/food|drink|bar|izakaya|cafe|ramen|sushi/i.test(c)) return 'food';
  if (/tradition|atmos|museum|tour|nerdy|weird|horror|yōkai|must|neighbo|theme park|wander|temple|shrine/i.test(c)) return 'sight';
  return 'other';
}
const WHEN_TXT = { Night: 'Evening', Day: 'Daytime', Both: 'Day or evening' };
let here = null; // last known position, only kept in memory
const kmBetween = (a, b) => { const r = Math.PI / 180, x = (b.lng - a.lng) * r * Math.cos((a.lat + b.lat) * r / 2), y = (b.lat - a.lat) * r; return Math.sqrt(x * x + y * y) * 6371; };
const kmText = km => km < 1 ? `${Math.round(km * 1000 / 50) * 50} m` : km < 20 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
function wishText() {
  const list = live(state.pins).filter(p => p.research === 'pending');
  return 'Sort my Kanchi wishlist. Look these up:\n' + list.map(p => `- ${p.name}${p.link && p.link !== p.name ? ' (' + p.link + ')' : ''}${p.raw && p.raw !== p.link && p.raw !== p.name ? ' — ' + p.raw : ''}`).join('\n');
}
/* Ideas come in three kinds: a place (default), something you can do in many places, or a general tip.
   'source' = a post that was already broken down into separate ideas; it sits with the tips. */
const scopeOf = p => p.scope === 'source' ? 'tip' : (p.scope || 'place');
const IDEA_SEGS = [['place', '場', 'Places'], ['anywhere', '各', 'Anywhere'], ['tip', '知', 'Tips']];
/* The trip's first and last night from the draft you're looking at */
function tripSpan() {
  const bs = shownRoute() ? sortedBlocks(shownRoute()) : [];
  return bs.length ? [bs[0].from, bs[bs.length - 1].to] : [tripStart() || '', ''];
}
const fmtShort = ymd => new Date(ymd + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
function dateSpan(p) {
  if (!p.from && !p.to) return '';
  const a = p.from || '', b = p.to || '';
  if (a && b && a === b) return fmtShort(a);
  if (!a) return 'Until ' + fmtShort(b);
  return `${fmtShort(a)}–${b ? (a.slice(5, 7) === b.slice(5, 7) ? String(+b.slice(8)) : fmtShort(b)) : ''}`;
}
/* 0 = dated and overlaps your trip, 1 = a set place on the map, 2 = dated but outside the trip, 3 = no fixed spot yet */
function placeRank(p) {
  const [a, b] = tripSpan();
  if (p.from || p.to) return a && b && (p.from || '0000') <= b && (p.to || '9999') >= a ? 0 : 2;
  return p.lat ? 1 : 3;
}
function viewTips(all) {
  const tips = all.filter(p => p.scope === 'tip' && !p.passed), src = all.filter(p => p.scope === 'source'), hidden = all.filter(p => p.scope === 'tip' && p.passed);
  return `${tips.map(p => `<article class="card"><h3>${esc(p.name)}</h3>
      ${p.research === 'pending' ? '<span class="tag verify">Waiting for Claude</span>' : ''}
      ${p.why ? `<p class="note">${esc(p.why)}</p>` : ''}${p.note ? `<p class="note">${esc(p.note)}</p>` : ''}
      <div class="actions">${p.link ? linkBtn(p.link, 'Where I saw it') : ''}<button class="btn small" data-wpass="${p.id}" aria-label="Hide ${esc(p.name)}">✕ Hide</button><button class="btn small" data-edit-w="${p.id}">Edit</button></div></article>`).join('') || '<div class="empty">No tips yet. Save a how-to post and Claude files it here.</div>'}
    ${src.length ? `<details class="card more"><summary>${src.length} post${src.length > 1 ? 's' : ''} already split into ideas</summary>
      ${src.map(p => `<p class="note"><b>${esc(p.name)}</b> ${esc(p.note || p.why || '')} ${p.link ? `<a href="${esc(safeUrl(p.link))}" target="_blank" rel="noopener noreferrer">Post</a>` : ''}</p>`).join('')}</details>` : ''}
    ${hidden.length ? `<details class="card more"><summary>${hidden.length} hidden tip${hidden.length > 1 ? 's' : ''}</summary>${hidden.map(p => `<p class="note"><b>${esc(p.name)}</b> <button class="btn small" data-wpass="${p.id}">Bring back</button></p>`).join('')}</details>` : ''}`;
}
function viewWish() {
  const everything = live(state.pins);
  const scope = localStorage.getItem('kanchi.wishScope') || 'place';
  const all = everything.filter(p => scopeOf(p) === scope);
  const pending = all.filter(p => p.research === 'pending');
  const city = localStorage.getItem('kanchi.wishCity') || 'all', type = localStorage.getItem('kanchi.wishType') || 'all';
  const show = localStorage.getItem('kanchi.wishShow') || 'open', near = localStorage.getItem('kanchi.wishNear') === '1';
  const cities = [...new Set(all.map(p => p.block).filter(b => b && b !== 'Any'))].sort((a, b) => (a === 'Tokyo' ? -1 : b === 'Tokyo' ? 1 : a.localeCompare(b)));
  const bucket = p => p.passed ? 'passed' : p.done ? 'done' : 'open';
  const stopPick = !cities.includes(city) && CITY_PINS[city];
  let list = all.filter(p => bucket(p) === show && (scope !== 'place' || city === 'all' || (stopPick ? cityIdea(city, p) : p.block === city || p.block === 'Any' || !p.block)) && (type === 'all' || wishType(p) === type));
  if (near && here) list = list.map(p => ({ p, km: p.lat ? kmBetween(here, p) : Infinity })).sort((a, b) => a.km - b.km).map(x => (x.p._km = x.km, x.p));
  // waiting ones first, then dated during your trip (soonest first), then places on the map, then the rest
  else list.sort((a, b) => (a.research === 'pending' ? -1 : 0) - (b.research === 'pending' ? -1 : 0) || placeRank(a) - placeRank(b)
    || (placeRank(a) === 0 ? (a.from || '').localeCompare(b.from || '') : 0) || (a.block || '').localeCompare(b.block || '') || a.name.localeCompare(b.name));
  const chips = (key, cur, opts) => opts.map(([v, l]) => `<button data-wf="${key}:${esc(v)}" aria-pressed="${cur === v}">${esc(l)}</button>`).join('');
  const card = p => {
    const book = p.book && !/^no$/i.test(p.book) ? `<span class="tag verify">Book ahead${/lottery/i.test(p.book) ? ' (lottery)' : ''}</span>` : '';
    const where = [p.area, city === 'all' && p.block && p.block !== 'Any' ? p.block : ''].filter(Boolean).join(', ');
    return `<article class="card">
      <div class="row"><div class="grow"><h3>${esc(p.name)}</h3>
        <div class="meta">${esc([where, p.cat, WHEN_TXT[p.when] || p.when].filter(Boolean).join('. '))}</div></div>
        ${near && isFinite(p._km) ? `<span class="tag">${kmText(p._km)}</span>` : ''}</div>
      ${p.research === 'pending' ? '<span class="tag verify">Waiting for Claude</span>' : ''}${p.research === 'unsure' ? '<span class="tag verify">Not found online yet</span>' : ''}${dateSpan(p) ? `<span class="tag ${placeRank(p) === 0 ? 'saved' : ''}">${esc(dateSpan(p))}${placeRank(p) === 2 ? ', not during your trip' : ''}</span>` : ''}${book}
      ${p.dateNote ? `<p class="meta">${esc(p.dateNote)}</p>` : ''}${p.tabelog ? `<span class="tag">Tabelog ${esc(p.tabelog)}</span>` : ''}
      ${p.why ? `<p class="note">${esc(p.why)}</p>` : ''}
      ${p.book && !/^no$/i.test(p.book) && p.block && p.block !== 'Any' ? `<p class="note near">${esc(nearDates(p.block, p.closed || []))}</p>` : ''}
      ${(() => { // the why is always shown in full; the practical bits fold away under a label that says what's inside
        const rows = [['Station', p.station], ['Hours', p.hours], ['Cost', p.price], ['Booking', p.book && !/^no$/i.test(p.book) ? p.book : '']].filter(r => r[1]);
        if (!rows.length) return p.note ? `<p class="note">${esc(p.note)}</p>` : '';
        const body = rows.map(r => `<p class="note"><b>${r[0]}:</b> ${esc(r[1])}</p>`).join('') + (p.note ? `<p class="note">${esc(p.note)}</p>` : '');
        if (rows.reduce((a, r) => a + r[1].length, 0) + (p.note || '').length < 110) return body;
        const label = rows.map(r => r[0].toLowerCase()).concat(p.note ? ['notes'] : []).join(', ');
        return `<details class="more"><summary>${esc(label[0].toUpperCase() + label.slice(1))}</summary>${rows.map(r => `<p class="note"><b>${r[0]}:</b> ${esc(r[1])}</p>`).join('')}${p.note ? `<p class="note">${esc(p.note)}</p>` : ''}</details>`;
      })()}
      <div class="actions">${p.passed ? `<button class="btn small" data-wpass="${p.id}">Bring back</button>` : `<button class="btn small ${p.done ? 'primary' : ''}" data-wdone="${p.id}" aria-pressed="${!!p.done}">${p.done ? '✓ Been there' : '✓ Did it'}</button><button class="btn small" data-wpass="${p.id}" aria-label="Pass on ${esc(p.name)}">✕ Pass</button>`}${linkBtn(p.lat ? `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}` : mapsUrl([p.name, p.area, p.block].filter(Boolean).join(' ')), 'Open in Maps')}${p.link ? linkBtn(p.link, 'Where I saw it') : ''}<button class="btn small" data-edit-w="${p.id}">Edit</button></div>
    </article>`;
  };
  const counts = { open: all.filter(p => bucket(p) === 'open').length, done: all.filter(p => p.done && !p.passed).length, passed: all.filter(p => p.passed).length };
  // In Trip mode the list comes first: the save box and the waiting note fold behind one small button
  const compact = effMode() === 'trip', openAdd = !compact || wishAdding;
  return `
    ${openAdd ? `<form class="card quickadd" data-quick-w>
      <label class="meta" for="qw">Save an idea: paste a link (Instagram, TikTok, a site) or type a name</label>
      <div class="row"><input id="qw" class="grow" name="q" autocomplete="off" placeholder="https://instagram.com/p/…, or Bar Benfiddich"><button class="btn primary" type="submit">Save</button></div>
      ${compact ? '<div class="actions"><button class="btn small" type="button" data-wish-add>Close</button></div>' : ''}
    </form>
    ${pending.length ? `<article class="card hero"><h3>${pending.length} waiting for Claude</h3>
      <p class="note">Tell Claude "sort my wishlist" (your list syncs), or copy it and paste it in. Claude adds where it is, the station, hours and why it's worth it.</p>
      <div class="actions"><button class="btn small primary" data-copy-wish>Copy list</button></div></article>` : ''}` : `<div class="toolbar"><button class="btn small" data-wish-add>+ Save an idea${pending.length ? ` <span class="tag verify">${pending.length} waiting</span>` : ''}</button></div>`}
    <div class="seg" role="tablist">${IDEA_SEGS.map(([id, kj, en]) => `<button role="tab" data-wf="scope:${id}" aria-selected="${scope === id}"><span lang="ja">${kj}</span> ${en}</button>`).join('')}</div>
    ${scope === 'tip' ? viewTips(everything) : `
    ${scope === 'place' ? `<div class="filters scroll">${chips('city', city, [['all', 'All Japan'], ...(stopPick ? [[city, city]] : []), ...cities.map(c => [c, c])])}</div>` : '<p class="intro">Things you can do in lots of places. They have no pin on the map.</p>'}
    <div class="filters scroll">${chips('type', type, [['all', 'Everything'], ...W_TYPES])}</div>
    <div class="filters">${scope === 'place' ? `<button data-wnear aria-pressed="${near}">${near ? '◉ Nearest first' : '◎ Near me'}</button>` : ''}${chips('show', show, [['open', `To do ${counts.open}`], ['done', `Done ${counts.done}`], ...(counts.passed ? [['passed', `Passed ${counts.passed}`]] : [])])}</div>
    ${near && !here ? '<p class="meta">Finding where you are…</p>' : ''}
    ${near && here && list.some(p => !p.lat) ? '<p class="meta">Places without a saved map point go last. "Sort my wishlist" adds them.</p>' : ''}
    ${list.map(card).join('') || `<div class="empty">${show === 'open' ? 'Nothing here yet. Save an idea above, or pick another city or type.' : 'Nothing here.'}</div>`}`}
    <div class="toolbar"><button class="btn" data-map-go="${esc(({ Osaka: 'osaka', 'Kansai spoke': 'kyoto', Hokkaido: 'sapporo', Nagoya: 'nagoya' })[city] || 'tokyo')}">See on the map</button><button class="btn" data-add-w>Add with all details</button></div>
`;
}
function editWish(id) {
  const p = id ? state.pins.find(x => x.id === id) : { id: uid('p'), status: 'Idea' };
  openForm({
    title: id ? 'Edit idea' : 'Add an idea',
    value: { ...p, type: wishType(p), scope: p.scope === 'source' ? 'tip' : (p.scope || 'place') },
    fields: [
      { k: 'name', label: 'What', req: true },
      { k: 'scope', label: 'Kind of idea', type: 'select', options: [['place', 'A place'], ['anywhere', 'Something to do anywhere'], ['tip', 'A general tip']] },
      { k: 'block', label: 'City or region', ph: 'Tokyo, Osaka, Hokkaido…' },
      { k: 'area', label: 'Neighborhood', ph: 'Koenji' },
      { k: 'type', label: 'Type', type: 'select', options: W_TYPES },
      { k: 'cat', label: 'Kind of place', ph: 'Kissaten, record shop, live house…' },
      { k: 'when', label: 'Best time', type: 'select', options: [['', 'Any time'], ['Day', 'Daytime'], ['Night', 'Evening'], ['Both', 'Day or evening']] },
      { k: 'station', label: 'Nearest station' },
      { k: 'hours', label: 'Hours and closed days' },
      { k: 'book', label: 'Need to book?', ph: 'No, Yes, Lottery…' },
      { k: 'from', label: 'Only on from (for seasonal or one-off things)', type: 'date' },
      { k: 'to', label: 'Until', type: 'date' },
      { k: 'link', label: 'Link where you saw it', type: 'url', ph: 'https://' },
      { k: 'note', label: 'Notes', type: 'textarea' },
    ],
    onSave: v => upsert('pins', { ...p, ...v, scope: v.scope === 'place' ? undefined : (p.scope === 'source' && v.scope === 'tip' ? 'source' : v.scope) }),
    onDelete: id ? () => remove('pins', id) : null,
  });
}
function viewEat() {
  const q = [['ラーメン', 'Ramen'], ['[居酒屋|いざかや]', 'Izakaya'], ['[喫茶店|きっさてん]', 'Kissaten'], ['[立|た]ち[飲|の]み', 'Standing bar'], ['[回転寿司|かいてんずし]', 'Conveyor sushi'], ['[古着|ふるぎ]', 'Used clothes'], ['レコード', 'Records'], ['ドン・キホーテ', 'Don Quijote']];
  return `
    <p class="intro">Searches in Japanese, so you get the local reviews. Ratings run low in Japan: on Tabelog, 3.5 and up is excellent.</p>
    <div class="signs">${q.map(([ja, en]) => `<a class="sign" href="${mapsUrl(jaPlain(ja))}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:inherit"><b lang="ja">${rb(ja)}</b><span>${en} near me</span></a>`).join('')}</div>
    <div class="linkrow" style="margin-top:12px">${linkBtn('https://tabelog.com/', 'Tabelog')}</div>
`;
}
const PHRASES = [
  ['すみません', 'sumimasen', 'Excuse me (to get attention, or sorry)'],
  ['これをください', 'kore o kudasai', 'This one, please'],
  ['[一人|ひとり]です', 'hitori desu', 'Just one person'],
  ['お[会計|かいけい]お[願|ねが]いします', 'okaikei onegaishimasu', 'The check, please'],
  ['カードは[使|つか]えますか', 'kaado wa tsukaemasu ka', 'Can I pay by card?'],
  ['[英語|えいご]のメニューはありますか', 'eigo no menyuu wa arimasu ka', 'Is there an English menu?'],
  ['トイレはどこですか', 'toire wa doko desu ka', 'Where is the toilet?'],
  ['もう[一度|いちど]お[願|ねが]いします', 'mou ichido onegaishimasu', 'Once more, please'],
  ['ゆっくりお[願|ねが]いします', 'yukkuri onegaishimasu', 'Slowly, please'],
  ['タトゥーがあっても[大丈夫|だいじょうぶ]ですか', 'tatuu ga atte mo daijoubu desu ka', 'Is it OK if I have tattoos?'],
];
const SIGNS = [['[入口|いりぐち]', 'Entrance'], ['[出口|でぐち]', 'Exit'], ['[改札|かいさつ]', 'Ticket gates'], ['[乗|の]り[場|ば]', 'Boarding area'], ['お[手洗|てあら]い', 'Restroom'], ['[禁煙|きんえん]', 'No smoking'], ['[営業中|えいぎょうちゅう]', 'Open'], ['[準備中|じゅんびちゅう]', 'Closed for now'], ['[空車|くうしゃ]', 'Taxi free'], ['[現金|げんきん]のみ', 'Cash only']];
function viewPhrases() {
  return `
    <p class="intro">Tap a phrase to show it full screen to staff. The full-screen card can also read it out loud.</p>
    <div class="phr">${PHRASES.map(([ja, ro, en]) => `<button data-say="${esc(ja)}" data-ro="${esc(ro)}" data-sub="${esc(en)}"><span class="ja" lang="ja">${rb(ja)}</span><span class="ro">${ro}</span><span class="en">${esc(en)}</span></button>`).join('')}</div>
    <h2 class="sec-title">Signs</h2>
    <div class="signs">${SIGNS.map(([ja, en]) => `<div class="sign"><b lang="ja">${rb(ja)}</b><span>${en}</span></div>`).join('')}</div>`;
}

/* ---------- Wallet: confirmations, codes, pickup steps ---------- */
const B_KINDS = [['ticket', 'Ticket'], ['flight', 'Flight'], ['hotel', 'Hotel'], ['train', 'Train'], ['other', 'Other']];
function walletText() {
  const list = live(state.bookings).filter(b => b.status === 'pending');
  return 'Sort out these confirmations for my Kanchi wallet:\n\n' + list.map(b => '---\n' + b.raw).join('\n\n');
}
function bookingWhen(b) {
  if (!b.at) return '';
  return b.at.endsWith('+09:00') ? fmtJST(b.at) : fmtLocal(b.at) + ' your time';
}

function viewWallet() {
  const bs = live(state.bookings);
  const pending = bs.filter(b => b.status === 'pending');
  const extras = walletExtras();
  const ready = bs.filter(b => b.status !== 'pending').sort((x, y) => (x.at || '9').localeCompare(y.at || '9'));
  const steps = b => (b.steps || []).length ? `<ol class="steps">${b.steps.map((s, i) => `<li><button class="step ${s.done ? 'on' : ''}" data-step="${b.id}:${i}" aria-pressed="${!!s.done}"><span class="box">${s.done ? '✓' : ''}</span><span>${esc(s.text)}${s.by ? ` <span class="meta">by ${esc(fmtLocal(s.by, false))}</span>` : ''}</span></button></li>`).join('')}</ol>` : '';
  const card = b => {
    const todo = (b.steps || []).filter(s => !s.done).length;
    return `<article class="card">
      <div class="row"><div class="grow"><h3>${esc(b.title)}</h3>
        <div class="meta">${[bookingWhen(b), b.place].filter(Boolean).map(esc).join('<br>')}</div></div>
        <span class="tag ${todo ? 'verify' : 'have'}">${todo ? `${todo} to do` : (B_KINDS.find(k => k[0] === b.kind) || [, 'Other'])[1]}</span></div>
      ${(b.codes || []).map(c => `<div class="code"><div><div class="meta">${esc(c.label)}</div><div class="code-val">${esc(c.value)}</div></div><button class="btn small" data-copy="${esc(c.value)}">Copy</button><button class="btn small" data-show-code="${esc(c.value)}" data-sub="${esc(c.label)}">Show</button></div>`).join('')}
      ${steps(b)}
      ${(b.guide || []).length ? `<details class="more guide"><summary>${esc(b.guideTitle || 'How to, step by step')}</summary><ol>${b.guide.map((g, i) => `<li>${safeImg(g.img) ? `<button class="shot" data-zoom="${b.id}:${i}" aria-label="Enlarge step ${i + 1}"><img src="${esc(safeImg(g.img))}" alt="Screen for step ${i + 1}" loading="lazy"></button>` : ''}<p><b>${i + 1}.</b> ${esc(g.text)}</p></li>`).join('')}</ol></details>` : ''}
      ${b.note ? `<p class="note">${esc(b.note)}</p>` : ''}
      ${b.raw ? `<details class="more"><summary>Original confirmation</summary><pre class="raw">${esc(b.raw)}</pre></details>` : ''}
      <div class="actions">${b.link ? linkBtn(b.link, 'Open') : ''}${b.placeJa ? `<button class="btn small" data-say="${esc(taxiSay(b))}" data-ro="${esc(taxiRo(b))}" data-sub="${esc(b.place || '')}">Taxi card</button>` : ''}<button class="btn small" data-edit-b="${b.id}">Edit</button></div>
    </article>`;
  };
  const adding = walletAdding;
  return `
    ${adding ? `<form class="card quickadd" data-quick-b>
      <label class="meta" for="qb">Paste a confirmation email or a booking code. Japanese is fine.</label>
      <textarea id="qb" name="q" rows="4" placeholder="Paste here"></textarea>
      <div class="actions"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" data-add-b>Fill in myself</button><button class="btn" type="button" data-wallet-add>Cancel</button></div>
    </form>` : `<div class="toolbar"><button class="btn small" data-wallet-add>+ Add a confirmation</button></div>`}
    ${pending.length ? `<article class="card hero"><h3>${pending.length} for Claude to sort out</h3>
      <p class="note">Say "sort out my wallet" (it syncs), or copy and paste. Claude pulls out the codes, dates and steps, and translates.</p>
      <div class="actions"><button class="btn small primary" data-copy-wallet>Copy</button></div></article>
      ${pending.map(b => `<article class="card"><div class="row"><div class="grow"><h3>${esc(b.title)}</h3><div class="meta">Saved as pasted. Works offline already.</div></div><span class="tag verify">Waiting</span></div>
        <details class="more"><summary>Show what you pasted</summary><pre class="raw">${esc(b.raw)}</pre></details>
        <div class="actions"><button class="btn small" data-edit-b="${b.id}">Edit</button></div></article>`).join('')}` : ''}
    ${ready.map(card).join('')}
    ${extras.map(x => `<article class="card"><div class="row"><div class="grow"><h3>${esc(x.title)}</h3><div class="meta">${esc([x.at ? (/\+09:00$/.test(x.at) ? fmtJST(x.at) : fmtLocal(x.at)) : '', x.place].filter(Boolean).join('. '))}</div></div><span class="tag have">${x.kind === 'hotel' ? 'Hotel' : 'Ticket'}</span></div>
      ${x.extra || ''}${x.note ? `<p class="note">${esc(x.note)}</p>` : ''}
      <div class="actions">${linkBtn(x.link, 'Open')}<button class="btn small" ${x.edit}>Edit</button></div></article>`).join('')}
    ${ready.length || extras.length || pending.length ? '' : '<div class="empty">Nothing here yet. Tap Add a confirmation and paste your first one.</div>'}`;
}
function editBooking(id) {
  const b = id ? state.bookings.find(x => x.id === id) : { id: uid('b'), kind: 'ticket', status: 'done' };
  openForm({
    title: id ? 'Edit' : 'Add to wallet',
    value: { ...b, when: isoToInput(b.at, 'JST'), codesText: (b.codes || []).map(c => `${c.label}: ${c.value}`).join('\n'), stepsText: (b.steps || []).map(s => s.text).join('\n') },
    fields: [
      { k: 'title', label: 'Name', req: true, ph: 'Concert ticket' },
      { k: 'kind', label: 'Type', type: 'select', options: B_KINDS },
      { k: 'when', label: 'When (Japan time)', type: 'datetime-local' },
      { k: 'place', label: 'Where', ph: 'Nippon Budokan' },
      { k: 'placeJa', label: 'Where, in Japanese (for the taxi card)', ph: '大田区総合体育館' },
      { k: 'placeKana', label: 'How to read it, in hiragana', ph: 'おおたくそうごうたいいくかん' },
      { k: 'codesText', label: 'Codes, one per line, like "Confirmation: ABC123"', type: 'textarea' },
      { k: 'stepsText', label: 'Steps to do, one per line', type: 'textarea' },
      { k: 'link', label: 'Link', type: 'url', ph: 'https://' },
      { k: 'note', label: 'Notes', type: 'textarea' },
      { k: 'raw', label: 'Original confirmation', type: 'textarea' },
    ],
    onSave: v => {
      const codes = (v.codesText || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => { const m = l.match(/^([^:]+):\s*(.+)$/); return m ? { label: m[1].trim(), value: m[2].trim() } : { label: 'Code', value: l }; });
      const old = b.steps || [];
      const steps = (v.stepsText || '').split('\n').map(l => l.trim()).filter(Boolean).map(text => ({ ...(old.find(s => s.text === text) || {}), text }));
      upsert('bookings', { ...b, title: v.title, kind: v.kind, at: inputToIso(v.when, 'JST'), place: v.place, placeJa: v.placeJa, placeKana: v.placeKana, codes, steps, link: v.link, note: v.note, raw: v.raw, status: b.status === 'pending' && !codes.length && !steps.length ? 'pending' : 'done' });
    },
    onDelete: id ? () => remove('bookings', id) : null,
  });
}

/* ---------- modes ---------- */
const KEYS = {
  prep: [['dates', '期', 'Dates'], ['plan', '程', 'Plan'], ['book', '予', 'Book'], ['wish', '欲', 'Ideas'], ['wallet', '証', 'Wallet']],
  trip: [['today', '今', 'Today'], ['wish', '欲', 'Ideas'], ['map', '地', 'Map'], ['wallet', '証', 'Wallet'], ['phrases', '話', 'Japanese']],
};
function effMode() {
  if (settings.mode === 'prep' || settings.mode === 'trip') return settings.mode;
  return tripStart() && new Date().toLocaleDateString('en-CA') >= tripStart() ? 'trip' : 'prep';
}
function applyTheme() {
  const r = document.documentElement;
  if (['light', 'dark', 'console'].includes(settings.theme)) r.dataset.theme = settings.theme;
  else if (r.dataset.themeSetByApp) delete r.dataset.theme;
  if (settings.theme !== 'auto') r.dataset.themeSetByApp = '1';
  r.toggleAttribute('data-calm', !!settings.calm);
  if (settings.sfx) r.dataset.sfx = '1'; else delete r.dataset.sfx;
  window.KanchiConsole?.theme();
}
function renderKeys() {
  const m = effMode();
  const BOOK_SEG = { flights: 1, hotels: 1, tickets: 1 };
  if (BOOK_SEG[tab]) { localStorage.setItem('kanchi.bookSeg', tab); tab = 'book'; }
  if (tab === 'eat') tab = 'phrases';
  // a tab from the other mode stays reachable through links (like "still to book"), it just has no key here
  if (!KEYS.prep.concat(KEYS.trip).some(k => k[0] === tab) && tab !== 'settings') tab = KEYS[m][0][0];
  $('#keys').style.setProperty('--n', KEYS[m].length);
  $('#keys').innerHTML = KEYS[m].map(([id, kj, en]) =>
    `<button class="key ${id === 'settings' ? 'key-small' : ''}" data-tab="${id}" aria-current="${id === tab ? 'page' : 'false'}"><span class="key-kanji" aria-hidden="true">${kj}</span><span class="key-en">${en}</span></button>`).join('');
  // For the Console theme's styles. Not data-mode or data-tab: the tap handler takes those as buttons.
  document.documentElement.dataset.conMode = m; document.documentElement.dataset.conTab = tab;
  document.querySelectorAll('.mode-btn').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
  $('#setup-btn').setAttribute('aria-pressed', String(tab === 'settings'));
}

/* ---------- render + events ---------- */
/* The top panel is a set of slides: swipe, tap the dots, or let it turn every few seconds. */
let hudIdx = 0, hudTouched = 0, hudFlip = false;
const usdOf = y => y / (settings.rate || 160);
const usdText = y => { const d = usdOf(y); return '$' + (d < 10 ? d.toFixed(2) : Math.round(d).toLocaleString('en-US')); };
function clockSlide() {
  const trip = (effMode() === 'trip') !== hudFlip, tz = trip ? P().tz : 'Asia/Tokyo';
  const t = new Date().toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  const [hm, ap] = t.split(' ');
  const day = new Date().toLocaleDateString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' });
  let sub = `${day} in ${trip ? P().home : 'Japan'}.`;
  const r = activeRoute(), todayJ = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' });
  const x = r && routeDays(r).find(y => y.d === todayJ);
  if (x && x.type === 'work' && P().meeting) {
    const at = meetingAt(todayJ), mins = Math.round((at - now()) / 60000);
    sub += mins > 0 ? ` Meeting at ${meetingJst(todayJ)} here, in ${mins >= 60 ? Math.floor(mins / 60) + 'h ' : ''}${mins % 60}m.` : mins > -90 ? ' Meeting on now.' : ' Meetings done for today.';
  } else if (!trip) { const off = z => { const s = new Date().toLocaleString('en-US', { timeZone: z, timeZoneName: 'longOffset' }).match(/GMT([+-]\d+)(?::(\d+))?/); return s ? +s[1] + Math.sign(+s[1] || 1) * (+(s[2] || 0)) / 60 : 0; }; const h = off('Asia/Tokyo') - off(P().tz); if (h) sub += ` ${Math.abs(h)} hours ${h > 0 ? 'ahead of' : 'behind'} you.`; }
  sub += ' Tap to switch.';
  return { id: 'clock', label: trip ? P().homeJa + 'は今' : '東京は今', n: hm, unit: ap === 'AM' ? '午前' : '午後', sub, tap: 'clock' };
}
// Round-trip watches the price checker keeps for a draft's own leave and return days.
// A draft that ends in another city than the airport also pays the train there (Nozomi, reserved seat).
const PORT_CITY = { HND: 'Tokyo', NRT: 'Tokyo', KIX: 'Osaka', ITM: 'Osaka', NGO: 'Nagoya', CTS: 'Sapporo' };
function trainTo(a, b) {
  const city = c => String(c || '').split(',')[0].trim();
  a = city(a); b = city(b);
  if (!a || !b || a === b) return null;
  const f = FARES[[a, b].sort().join('|')];
  return f ? { from: a, to: b, yen: f.std } : null;
}
function planTrips(r) {
  if (!r) return [];
  const bs = sortedBlocks(r), leave = r.leave || (bs[0] && ymdAdd(bs[0].from, -1)), end = bs.length ? bs[bs.length - 1].to : null;
  if (!leave || !end) return [];
  return live(state.flights).filter(f => (f.legs || []).length === 2 && f.legs[0][2] === leave && f.legs[1][2] === end && f.legs[0][0] === f.legs[1][1]).map(f => {
    const p = live(state.prices).filter(x => x.flight === f.id).sort((a, b) => b.u - a.u)[0];
    if (!p) return null;
    const into = PORT_CITY[f.legs[0][1]], from = PORT_CITY[f.legs[1][0]], oj = into !== from;
    const port = oj ? `into ${f.legs[0][1]}, home from ${f.legs[1][0]}` : f.legs[0][1];
    const trains = [trainTo(bs[0].city, into), trainTo(bs[bs.length - 1].city, from)].filter(Boolean);
    const yen = trains.reduce((a, t) => a + t.yen, 0);
    return { f, p, port, oj, trains, total: p.price + usdOf(yen) };
  }).filter(Boolean);
}
function fareSlide(r) {
  const fs = live(state.flights), opts = [];
  const outs = fs.filter(f => f.leg === 'out' && f.window).map(cheapestDay).filter(Boolean);
  const end = r ? routeDays(r).slice(-1)[0]?.d : null;
  if (outs.length) {
    const od = outs.reduce((a, b) => (b.p.price < a.p.price ? b : a));
    let bd = null, label = 'cheapest way home';
    const hw = end && fs.find(f => f.leg === 'back' && f.window && f.window[0] <= end && end <= f.window[1]);
    if (hw) { bd = dayFares(hw).find(x => x.day === end && x.p) || cheapestDay(hw); label = `home ${fmtDay(bd?.day)}`; }
    if (bd) {
      const total = od.p.price + bd.p.price;
      const prev = day => { const ps = live(state.prices).filter(p => p.day === day.day && p.flight === day.p.flight).sort((a, b) => b.u - a.u); return ps[1] ? ps[1].price : null; };
      const po = prev(od), pb = prev(bd), delta = po != null && pb != null ? total - (po + pb) : 0;
      opts.push({ total, sub: `Out ${fmtDay(od.day)} ${usd(od.p.price)}, ${label} ${usd(bd.p.price)}${r ? ` (${r.name} draft)` : ''}.${delta ? ` ${delta < 0 ? '▼' : '▲'} ${usd(Math.abs(delta))} since the last check.` : ''}` });
    }
  }
  for (const t of planTrips(r)) {
    const train = t.trains.map(x => ` + train ${x.from} to ${x.to} ${usdText(x.yen)}`).join('');
    opts.push({ total: t.total, sub: `${t.oj ? 'Open-jaw' : 'Round trip'} ${t.port} ${usd(t.p.price)}${t.p.airline ? ', ' + t.p.airline : ''}${train} (${r.name} draft).` });
  }
  const ways = waysToBook(r);
  if (ways.length) { // same pick as Flights > Ways to book, with the best ANA/JAL way beside it
    const w = ways[0], jp = ways.find(x => x.tier === 0);
    opts.length = 0;
    opts.push({ total: w.total, sub: `${w.kind}, ${w.out.split(',')[0]} out${r ? ` (${r.name} draft)` : ''}.${jp && jp !== w ? ` ANA/JAL from ${usd(jp.total)}.` : ''}` });
  }
  if (!opts.length) return null;
  const best = opts.reduce((a, b) => (b.total < a.total ? b : a));
  const t = lastChecked();
  return { id: 'fare', label: '航空券は今', n: String(Math.round(best.total)), unit: 'ドル', sub: best.sub + (t ? ` Checked ${agoText(t)}.` : ''), tap: 'flights' };
}
function hudSlides() {
  const ev = P().event, out = [], p = ev ? untilParts(ev.at) : { ms: 0 }, r = activeRoute(), mode = effMode();
  const todayJ = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' });
  const days = r ? routeDays(r) : [], i = days.findIndex(x => x.d === todayJ);
  if (i >= 0) {
    const x = days[i];
    out.push({ id: 'day', label: '旅の日', n: i + 1, unit: '日目', sub: `Day ${i + 1} of ${days.length}. ${x.move || x.city}. ${dayLabel(x)}${x.hol ? '. ' + x.hol : ''}` });
  }
  if (p.ms > 0) out.push({ id: 'gp', label: (ev.ja || ev.title || 'イベント') + 'まで', n: Math.ceil(p.ms / DAY), unit: '日', sub: `${new Date(ev.at).toLocaleString('en-US', { timeZone: 'Asia/Tokyo', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(':00', '')} in Japan.${ev.where ? ' ' + ev.where : ''}` });
  if (r && mode === 'prep') {
    const leave = r.leave || ymdAdd(sortedBlocks(r)[0].from, -1);
    const ms = new Date(leave + 'T00:00:00').getTime() - now();
    if (ms > 0) out.push({ id: 'go', label: '出発まで', n: Math.ceil(ms / DAY), unit: '日', sub: `Fly out ${fmtDay(leave)}, if you go with the ${r.name} draft` });
  }
  if (!out.length) out.push({ id: 'day', label: '旅の日', n: Math.max(Math.floor((now() - new Date((tripStart() || new Date().toLocaleDateString('en-CA')) + 'T00:00:00').getTime()) / DAY) + 1, 1), unit: '日', sub: 'Trip day' });
  out.push(clockSlide());
  if (mode === 'prep') { const f = fareSlide(r); if (f) out.push(f); }
  return out;
}
const HUD_NAME = { gp: 'Event', go: 'Fly out', clock: 'Clock', fare: 'Fare', day: 'Day' };
function renderHud(countUp) {
  const slides = hudSlides();
  if (hudIdx >= slides.length) hudIdx = 0;
  const sl = slides[hudIdx];
  $('#hud-label').firstChild.textContent = sl.label;
  $('#hud-sub').textContent = sl.sub;
  $('.hud-unit').textContent = sl.unit;
  $('#hud-slide').dataset.tap = sl.tap || '';
  $('#hud-slide').classList.toggle('tappable', !!sl.tap);
  $('#hud-dots').innerHTML = slides.length > 1 ? slides.map((x, i) => `<button role="tab" aria-selected="${i === hudIdx}" aria-label="${HUD_NAME[x.id] || 'Panel ' + (i + 1)}" data-l="${HUD_NAME[x.id] || i + 1}" data-hud="${i}"></button>`).join('') : '';
  const dEl = $('#hud-days'), n = sl.n;
  if (countUp && typeof n === 'number' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    let i = 0; const steps = 18;
    const t = setInterval(() => { i++; dEl.textContent = i >= steps ? n : String(Math.floor(Math.random() * 900) + 100).slice(0, String(n).length); if (i >= steps) { clearInterval(t); alignUnits(); } }, 40);
  } else dEl.textContent = n;
  const next = effMode() === 'trip'
    ? live(state.plan).filter(i => new Date(i.at).getTime() > now()).sort((a, b) => a.at.localeCompare(b.at))[0]
    : allDates().find(i => !i.done && i.kind !== 'event' && new Date(i.at).getTime() > now());
  const el = $('#hud-next');
  if (next) {
    const q = untilParts(next.at);
    el.innerHTML = `Next: <b>${q.n}<span class="u">${q.u === 'hours' ? '時間' : '日'}</span></b> ${esc(next.title)}`;
    el.classList.add('on');
  } else el.classList.remove('on');
  alignUnits();
}
function hudGo(i, user) {
  const n = hudSlides().length;
  hudIdx = (i + n) % n; hudFlip = false;
  if (user) hudTouched = now();
  const s = $('#hud-slide');
  s.classList.remove('slide-in'); void s.offsetWidth; s.classList.add('slide-in');
  renderHud();
}
setInterval(() => {
  if (document.hidden || now() - hudTouched < 20000 || matchMedia('(prefers-reduced-motion: reduce)').matches || $('#sheet').open) return;
  if (hudSlides().length > 1) hudGo(hudIdx + 1);
}, 7000);
(() => {
  const scr = $('.hud-screen'); let x0 = null, y0 = 0;
  scr.addEventListener('pointerdown', e => { x0 = e.clientX; y0 = e.clientY; });
  scr.addEventListener('pointerup', e => {
    if (x0 === null) return;
    const dx = e.clientX - x0, dy = e.clientY - y0; x0 = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) { hudGo(hudIdx + (dx < 0 ? 1 : -1), true); scr.dataset.swiped = '1'; setTimeout(() => delete scr.dataset.swiped, 50); }
  });
})();
function yenConverter() {
  const f = $('#sheet-form'), dlg = $('#sheet');
  const quick = [500, 1000, 3000, 5000, 10000, 30000];
  f.innerHTML = `<h2>Yen to dollars</h2>
    <label class="field" for="cv-yen">Yen<input id="cv-yen" type="text" inputmode="numeric" autocomplete="off" placeholder="14,720"></label>
    <div class="cv-out" id="cv-out" aria-live="polite">$0</div>
    <ul class="cv-table">${quick.map(y => `<li><span>${yen(y)}</span><b>${usdText(y)}</b></li>`).join('')}</ul>
    <p class="meta">At ${settings.rate || 160} yen to the dollar (change it in Setup). Your card may add a little on top.</p>
    <div class="sheet-actions"><span></span><button type="button" class="btn primary" data-act="close">Done</button></div>`;
  const inp = $('#cv-yen', f), outEl = $('#cv-out', f);
  inp.oninput = () => { const y = Number(inp.value.replace(/[^\d.]/g, '')) || 0; outEl.textContent = usdText(y); };
  f.onsubmit = e => { e.preventDefault(); };
  f.onclick = e => { if (e.target.closest('[data-act="close"]')) dlg.close(); };
  dlg.showModal(); inp.focus();
}
/* Every ¥ amount on screen can be tapped to see it in dollars */
function markYen(root) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => /¥\s?\d/.test(n.nodeValue) && !n.parentElement.closest('button, a, input, textarea, select, summary, .yen, .maplibregl-map, .cv-table') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
  const nodes = []; while (w.nextNode()) nodes.push(w.currentNode);
  nodes.forEach(n => {
    const frag = document.createDocumentFragment(); let last = 0; const t = n.nodeValue;
    t.replace(/¥\s?([\d,]+(?:\.\d+)?)/g, (m, num, i) => {
      frag.append(t.slice(last, i));
      const sp = document.createElement('span'); sp.className = 'yen'; sp.tabIndex = 0; sp.setAttribute('role', 'button'); sp.dataset.yen = num.replace(/,/g, ''); sp.textContent = m;
      sp.setAttribute('aria-label', m + ', tap for dollars'); frag.append(sp); last = i + m.length; return m;
    });
    frag.append(t.slice(last)); n.replaceWith(frag);
  });
}
document.addEventListener('click', e => {
  const y = e.target.closest('.yen');
  if (y) { const v = Number(y.dataset.yen); toast(`${yen(v)} ≈ ${usdText(v)}`); return; }
  if (e.target.closest('#hud-slide') && !$('.hud-screen').dataset.swiped && $('#hud-slide').dataset.tap === 'clock') { hudFlip = !hudFlip; hudTouched = now(); renderHud(); return; }
  if (e.target.closest('#hud-slide') && !$('.hud-screen').dataset.swiped && $('#hud-slide').dataset.tap === 'flights') { localStorage.setItem('kanchi.bookSeg', 'flights'); tab = 'book'; localStorage.setItem('kanchi.tab', tab); render(true); }
}, true);
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('yen')) { e.preventDefault(); e.target.click(); } });
/* Put the bottom of 日 exactly on the bottom of the digits. Fonts place their ink differently
   (the countdown digits float above the baseline, 日 dips below it), so measure the real glyphs. */
const inkCanvas = document.createElement('canvas');
const inkCtx = inkCanvas.getContext('2d', { willReadFrequently: true });
function inkBottom(el, text) {
  // Draw the glyph and find its lowest lit pixel: font metrics alone are off by a pixel or two.
  const s = getComputedStyle(el), size = parseFloat(s.fontSize), k = 4;
  const w = Math.ceil(size * text.length * 1.5 * k), h = Math.ceil(size * 3 * k), base = Math.round(size * 2 * k);
  inkCanvas.width = w; inkCanvas.height = h;
  inkCtx.font = `${s.fontStyle} ${s.fontWeight} ${size * k}px ${s.fontFamily}`;
  inkCtx.textBaseline = 'alphabetic';
  inkCtx.fillText(text, 0, base);
  const px = inkCtx.getImageData(0, 0, w, h).data;
  for (let y = h - 1; y >= 0; y--) for (let x = 0; x < w; x++) if (px[(y * w + x) * 4 + 3] > 127) return (y + 1 - base) / k;
  return 0;
}
function alignUnit(numEl, unitEl) {
  if (!numEl || !unitEl || !unitEl.offsetParent) return;
  unitEl.style.top = Math.round(inkBottom(numEl, '0') - inkBottom(unitEl, unitEl.textContent)) + 'px';
}
function alignUnits() {
  alignUnit($('#hud-days'), $('.hud-unit'));
  alignUnit($('#hud-next b'), $('#hud-next b .u'));
}
/* The short note beside each page title in the Console theme */
function conNote(id) {
  const r = shownRoute(), n = (x, w) => `${x} ${w}${x === 1 ? '' : 's'}`;
  if (id === 'dates') return allDates().filter(i => !i.done && (new Date(i.at).getTime() > now() || isOpen(i))).length + ' to do';
  if (id === 'plan') { if (!r) return ''; const bs = sortedBlocks(r); return `${n(bs.reduce((a, b) => a + nightsBetween(b.from, b.to), 0), 'night')}, ${n(bs.length, 'stop')}`; }
  if (id === 'wallet') return 'Works offline';
  if (id === 'today') return new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Tokyo', weekday: 'short', month: 'short', day: 'numeric' }) + ' in Japan';
  if (id === 'phrases') return 'Tap to show staff';
  return '';
}
function render(animate) {
  renderKeys();
  renderHud();
  const v = { dates: viewDates, flights: viewFlights, hotels: viewHotels, tickets: viewTickets, wallet: viewWallet, settings: viewSettings, today: viewToday, plan: viewPlan, map: viewMapTab, book: viewBook, wish: viewWish, phrases: viewJapanese }[tab] || viewDates;
  const main = $('#view');
  if (mapEl && mapEl.parentNode) mapEl.remove(); // keep the map alive across re-renders
  main.innerHTML = v();
  markYen(main);
  afterMapRender();
  if (animate) { main.classList.remove('wipe'); void main.offsetWidth; main.classList.add('wipe'); }
  window.KanchiConsole?.rendered(main, tab, conNote);
  if (animate) window.KanchiConsole?.doors((KEYS.prep.concat(KEYS.trip).find(k => k[0] === tab) || [, '設'])[1]);
  syncLabel();
}

document.addEventListener('click', e => {
  const t = e.target.closest('button, label, [data-tab]');
  if (!t) return;
  const d = t.dataset;
  if (d.tab) { tab = d.tab; localStorage.setItem('kanchi.tab', tab); render(true); window.scrollTo({ top: 0 }); return; }
  if (d.mode) { settings.mode = d.mode; saveSettings(); tab = KEYS[d.mode][0][0]; const h = $('.hud-screen'); h.classList.remove('glitch'); void h.offsetWidth; h.classList.add('glitch'); render(true); renderHud(true); return; }
  if (d.block) { localStorage.setItem('kanchi.block', d.block); render(); return; }
  if (d.day) { localStorage.setItem('kanchi.day', d.day); render(); return; }
  if (d.say) { showCard(d.say, d.sub || '', d.ro); return; }
  if ('saveLook' in d) { settings.theme = $('#s-theme').value; settings.calm = $('#s-calm').checked; settings.sfx = $('#s-sfx').checked; settings.mode = $('#s-mode').value; settings.tripStart = $('#s-start').value || settings.tripStart; saveSettings(); applyTheme(); render(); toast('Saved'); return; }
  if (d.segGo) localStorage.setItem('kanchi.bookSeg', d.segGo);
  if (d.goto) { tab = d.goto; localStorage.setItem('kanchi.tab', tab); render(true); window.scrollTo({ top: 0 }); return; }
  if (d.seg) { localStorage.setItem('kanchi.bookSeg', d.seg); render(); return; }
  if (d.hud) { hudGo(+d.hud, true); return; }
  if (d.mapCity) { localStorage.setItem('kanchi.mapCity', d.mapCity); render(); return; }
  if (d.mapGet) return downloadMap(d.mapGet);
  if (d.mapDel) { if (confirm('Remove this offline map? You can save it again later.')) deleteMap(d.mapDel); return; }
  if (d.mapEss) {
    const on = new Set(mapLayersOn()), adding = !on.has(d.mapEss);
    adding ? on.add(d.mapEss) : on.delete(d.mapEss);
    localStorage.setItem('kanchi.mapEss', JSON.stringify([...on])); applyMapFilters();
    t.setAttribute('aria-pressed', String(adding));
    if (adding && mapObj && mapObj.getZoom() < 12) toast('Zoom in to see them');
    return;
  }
  if (d.info) { const [k, id] = d.info.split(':'); return showInfo(k, id); }
  if (d.mapGo) { localStorage.setItem('kanchi.mapCity', d.mapGo); tab = 'map'; localStorage.setItem('kanchi.tab', tab); render(true); window.scrollTo({ top: 0 }); return; }
  if (d.route) { localStorage.setItem('kanchi.route', d.route); render(); return; }
  if (d.routeUse) { routes().forEach(r => { r.active = r.id === d.routeUse; r.u = now(); if (r.active && sortedBlocks(r)[0]) { settings.tripStart = sortedBlocks(r)[0].from; saveSettings(); } }); syncHotelDates(); commit(); toast('Trip mode and hotel dates now follow this draft'); return; }
  if (d.routeEdit) return editRoute(d.routeEdit);
  if ('addRoute' in d) return editRoute();
  if (d.addBlock) return editBlock(d.addBlock);
  if (d.blockEdit) { const i = d.blockEdit.indexOf(':'); return editBlock(d.blockEdit.slice(0, i), d.blockEdit.slice(i + 1)); }
  if (d.rday) { const [rid, day] = d.rday.split(':'); const r = state.routes.find(x => x.id === rid); const off = new Set(r.off || []), focus = new Set(r.focus || []); if (off.has(day)) off.delete(day); else if (focus.has(day)) { focus.delete(day); off.add(day); } else focus.add(day); saveRoute({ ...r, off: [...off].sort(), focus: [...focus].sort() }); return; }
  if (d.fix !== undefined) { const f = planFixes[+d.fix]; if (f) { applyFix(f.rid, f.apply); toast(f.title === 'the gap' ? 'Closed the gap' : `Changed the draft for ${f.title}`); } return; }
  if (d.planIdeas) { localStorage.setItem('kanchi.wishCity', CITY_NEAR[d.planIdeas] || !CITY_PINS[d.planIdeas] ? d.planIdeas : CITY_PINS[d.planIdeas][0]); localStorage.setItem('kanchi.wishScope', 'place'); tab = 'wish'; localStorage.setItem('kanchi.tab', tab); render(true); window.scrollTo({ top: 0 }); return; }
  if ('addD' in d) return editDeadline();
  if (d.editD) return editDeadline(d.editD);
  if (d.done) { const it = state.deadlines.find(x => x.id === d.done); upsert('deadlines', { ...it, done: !it.done }); return; }
  if ('toggleDone' in d) { localStorage.setItem('kanchi.showDone', localStorage.getItem('kanchi.showDone') === '1' ? '0' : '1'); render(); return; }
  if ('ics' in d) return icsExport();
  if ('addF' in d) return editFlight();
  if (d.editF) return editFlight(d.editF);
  if (d.log) return editPrice(d.log);
  if (d.editP) return editPrice(null, d.editP);
  if ('addH' in d) return editHotel();
  if (d.editH) return editHotel(d.editH);
  if (d.research) { const h = state.hotels.find(x => x.id === d.research); upsert('hotels', { ...h, research: 'pending' }); toast('Added to the research list'); return; }
  if (d.saveH) {
    const h = state.hotels.find(x => x.id === d.saveH), saved = !h.saved;
    const research = saved && !h.info?.full ? 'pending' : (!saved && h.research === 'pending' ? 'done' : h.research);
    upsert('hotels', { ...h, saved, research }); toast(saved ? 'Saved. Claude will research it' : 'Removed from saved'); return;
  }
  if (d.passH) {
    const h = state.hotels.find(x => x.id === d.passH), passed = !h.passed;
    upsert('hotels', { ...h, passed, saved: passed ? false : h.saved, research: passed && h.research === 'pending' ? 'done' : h.research });
    toast(passed ? 'Passed. Find it under Passed' : 'Back in the list'); return;
  }
  if (d.hfilter) { localStorage.setItem('kanchi.hotelFilter', d.hfilter); render(); return; }
  if (d.editB) return editBooking(d.editB);
  if ('addB' in d) return editBooking();
  if (d.step) {
    const [bid, i] = d.step.split(':'); const b = state.bookings.find(x => x.id === bid);
    const steps = b.steps.map((s, j) => j === +i ? { ...s, done: !s.done } : s);
    upsert('bookings', { ...b, steps }); return;
  }
  if (d.zoom) {
    const [bid, i] = d.zoom.split(':'); const g = state.bookings.find(x => x.id === bid).guide[+i];
    const o = document.createElement('div'); o.className = 'zoom'; o.innerHTML = `<img src="${esc(safeImg(g.img))}" alt=""><p>${esc(g.text)}</p><span class="meta">Turn your phone sideways for a bigger view. Tap to close.</span>`;
    o.addEventListener('click', () => o.remove()); document.body.appendChild(o); return;
  }
  if (d.showCode) { showCode(d.showCode, d.sub || ''); return; }
  if (d.copy) { navigator.clipboard.writeText(d.copy).then(() => toast('Copied'), () => toast('Couldn\'t copy here')); return; }
  if ('copyWallet' in d) { navigator.clipboard.writeText(walletText()).then(() => toast('Copied. Paste it to Claude'), () => toast('Couldn\'t copy here')); return; }
  if ('copyResearch' in d) { navigator.clipboard.writeText(researchText()).then(() => toast('Copied. Paste it to Claude'), () => toast('Couldn\'t copy here')); return; }
  if ('addT' in d) return editTicket();
  if (d.tkind) { localStorage.setItem('kanchi.tkind', d.tkind); render(); return; }
  if (d.tpick) { const [tid, st] = d.tpick.split(':'); const t = state.tickets.find(x => x.id === tid); upsert('tickets', { ...t, status: st }); toast(st === 'skip' ? 'Passed' : 'Moved to Maybe'); return; }
  if ('addFo' in d) return editFollow();
  if (d.editFo) return editFollow(d.editFo);
  if ('addW' in d) return editWish();
  if (d.editW) return editWish(d.editW);
  if (d.wf) { const [k, v] = d.wf.split(':'); localStorage.setItem('kanchi.wish' + k[0].toUpperCase() + k.slice(1), v); render(); return; }
  if (d.wdone) { const p = state.pins.find(x => x.id === d.wdone); upsert('pins', { ...p, done: !p.done }); toast(p.done ? 'Back on the list' : 'Nice. Moved to Done'); return; }
  if (d.wpass) { const p = state.pins.find(x => x.id === d.wpass); upsert('pins', { ...p, passed: !p.passed, research: !p.passed && p.research === 'pending' ? 'done' : p.research }); toast(p.passed ? 'Back on the list' : 'Passed. Find it under Passed'); return; }
  if ('wnear' in d) {
    const on = localStorage.getItem('kanchi.wishNear') !== '1';
    localStorage.setItem('kanchi.wishNear', on ? '1' : '0');
    if (on && 'geolocation' in navigator) navigator.geolocation.getCurrentPosition(pos => { here = { lat: pos.coords.latitude, lng: pos.coords.longitude }; render(); }, () => { localStorage.setItem('kanchi.wishNear', '0'); toast('Couldn\'t get your location'); render(); }, { enableHighAccuracy: false, maximumAge: 300000, timeout: 15000 });
    render(); return;
  }
  if ('copyWish' in d) { navigator.clipboard.writeText(wishText()).then(() => toast('Copied. Paste it to Claude'), () => toast('Couldn\'t copy here')); return; }
  if (d.editT) return editTicket(d.editT);
  if ('saveSync' in d) {
    settings.repo = $('#s-repo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '');
    settings.token = $('#s-token').value.trim();
    saveSettings(); sync(true); return;
  }
  if ('forget' in d) { settings.token = ''; saveSettings(); render(); toast('Token removed from this device'); return; }
  if ('wishAdd' in d) { wishAdding = !wishAdding; render(); if (wishAdding) setTimeout(() => $('#qw')?.focus(), 50); return; }
  if (d.entered) return markEntered(d.entered);
  if (d.won) { const t = state.tickets.find(x => x.id === d.won); upsert('tickets', { ...t, status: 'have' }); toast('Nice! Moved to Wallet. Add the confirmation there when it comes'); return; }
  if (d.got) { const t = state.tickets.find(x => x.id === d.got); upsert('tickets', { ...t, status: 'have' }); toast('Nice! Moved to Wallet. Add the confirmation there when it comes'); return; }
  if (d.tskip) { const t = state.tickets.find(x => x.id === d.tskip); upsert('tickets', { ...t, status: 'skip' }); toast('Marked as skipping. Change it any time with Edit'); return; }
  if (d.lost) { const t = state.tickets.find(x => x.id === d.lost); upsert('tickets', { ...t, status: 'skip', note: [t.note, 'Lottery: didn\'t win.'].filter(Boolean).join(' ') }); toast('Marked as not won. Leftover tickets sometimes go on sale later'); return; }
  if ('walletAdd' in d) { walletAdding = !walletAdding; render(); if (walletAdding) setTimeout(() => $('#qb')?.focus(), 50); return; }
  if ('converter' in d) return yenConverter();
  if ('saveRate' in d) { settings.rate = Number($('#s-rate').value) || 160; saveSettings(); toast('Rate saved'); return; }
  if ('export' in d) return download(`japan-trip-${new Date().toLocaleDateString('en-CA')}.json`, JSON.stringify(state, null, 1), 'application/json');
});
document.addEventListener('submit', e => {
  if (!e.target.matches('[data-quick-b]')) return;
  e.preventDefault();
  const raw = e.target.q.value.trim();
  if (!raw) return;
  const first = raw.split('\n').map(l => l.trim()).find(Boolean) || 'Confirmation';
  walletAdding = false;
  upsert('bookings', { id: uid('b'), title: first.length > 48 ? first.slice(0, 46) + '…' : first, kind: 'other', raw, status: 'pending' });
  toast('Saved to your wallet');
});
document.addEventListener('submit', e => {
  if (!e.target.matches('[data-quick-w]')) return;
  e.preventDefault();
  const q = e.target.q.value.trim();
  if (!q) return;
  const url = (q.match(/https?:\/\/\S+/) || [])[0];
  let name = q.replace(url || '', '').trim();
  if (!name && url) { try { const h = new URL(url).hostname.replace(/^www\./, ''); name = /instagram|tiktok/.test(h) ? (h.includes('tiktok') ? 'TikTok find' : 'Instagram find') : h; } catch { name = 'Saved link'; } }
  wishAdding = false;
  upsert('pins', { id: uid('p'), name, link: url || '', raw: q, status: 'Idea', research: 'pending' });
  localStorage.setItem('kanchi.wishShow', 'open');
  toast('Saved. Claude will fill in the details');
});
document.addEventListener('submit', e => {
  if (!e.target.matches('[data-quick-h]')) return;
  e.preventDefault();
  const q = e.target.q.value.trim();
  if (!q) return;
  const isUrl = /^https?:\/\//.test(q);
  let name = q;
  if (isUrl) { try { name = new URL(q).hostname.replace(/^www\./, ''); } catch { /* keep as typed */ } }
  upsert('hotels', { id: uid('h'), name, link: isUrl ? q : '', status: 'option', cur: 'JPY', research: 'pending', saved: true });
  toast('Added to the research list');
});
document.addEventListener('change', async e => {
  if (e.target.id === 's-import' && e.target.files[0]) {
    try { const incoming = JSON.parse(await e.target.files[0].text()); state = merge(state, incoming); commit(); toast('Copy loaded and merged'); }
    catch { toast('That file isn\'t a trip backup'); }
  }
});
$('#sync-btn').addEventListener('click', () => sync(true));
window.addEventListener('online', () => sync());
window.addEventListener('offline', syncLabel);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); sync(); } });
setInterval(renderHud, 60000);
if (document.fonts) document.fonts.ready.then(alignUnits);
addEventListener('resize', alignUnits);

/* ---------- boot ---------- */
(async function boot() {
  const raw = localStorage.getItem(STORE);
  state = raw ? JSON.parse(raw) : null;
  if (!state) {
    state = blank();
    saveLocal();
  }
  COLLECTIONS.forEach(c => (state[c] = state[c] || []));
  window.KanchiConsole?.setNext(() => { const n = allDates().find(i => !i.done && i.kind !== 'event' && new Date(i.at).getTime() > now()); return n && new Date(n.at).getTime() - now() < 2 * DAY; });
  applyTheme();
  document.body.classList.add('booting');
  render();
  renderHud(true);
  window.kanchiReady = true; // index.html checks this to catch a failed start
  setTimeout(() => document.body.classList.remove('booting'), 900);
  if (!settings.token && !raw) { tab = 'settings'; render(); }
  sync();
  if ('serviceWorker' in navigator) {
    const hadOld = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadOld && !reloaded) { reloaded = true; location.reload(); } });
    let reloaded = false;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
      reg.update().catch(() => {}); // pick up a new release now, not only when the app comes back
      // Phones keep home-screen apps open for days: look for a new version whenever the app comes back.
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    }).catch(() => {});
  }
})();
