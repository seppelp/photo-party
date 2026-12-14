// Gäste-Seite: Anmeldung, Foto-Bingo, Upload-Warteschlange, Galerie, Rangliste.
import { $, $$, api, applyTheme, esc, timeAgo, toast, wireDialogs, icon } from '/shared/common.js';

const initial = (n) => [...String(n ?? '').trim()][0] ?? '🙂';

const state = {
  event: null, settings: null, me: null,
  tab: 'bingo',
  hand: [],
  records: [],
  persons: [],
  personPool: 0,
  gallery: { filter: 'all', photos: [], loading: false, end: false },
  lbIndex: -1,
};
const params = new URLSearchParams(location.search);

/* ================================================================ Start */
async function init() {
  wireDialogs();
  let data;
  try { data = await api('/api/event'); }
  catch { document.body.innerHTML = '<p style="padding:2rem;text-align:center">Die Seite ist gerade nicht erreichbar. Bitte gleich nochmal versuchen.</p>'; return; }
  setEvent(data);
  document.body.classList.remove('loading');
  if (data.guest) startApp(); else showLogin();
}

function setEvent(data) {
  state.event = data.event; state.settings = data.settings;
  if (data.guest) state.me = data.guest;
  const ev = state.event;
  applyTheme(ev.theme);
  document.title = ev.title;
  for (const el of $$('.ev-title')) el.textContent = ev.title;
  for (const el of $$('.ev-sub')) el.textContent = [ev.subtitle, ev.date].filter(Boolean).join(' · ');
  $('.ev-welcome').textContent = ev.welcome;
  $('.hero-img').style.backgroundImage = ev.cover ? `url("${ev.cover}")` : '';
}

/* ================================================================ Anmeldung */
function showLogin() {
  $('#login').hidden = false; $('#app').hidden = true;
  const k = params.get('k');
  if (k) { $('#login-pw').value = k; history.replaceState(null, '', location.pathname + (params.get('next') ? `?next=${params.get('next')}` : '')); }
  const saved = localStorage.getItem('party-name');
  if (saved) $('#login-name').value = saved;
  (k ? $('#login-name') : $('#login-pw')).focus();
}
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.submitter ?? $('#login-form button'); btn.disabled = true;
  $('#login-error').textContent = '';
  try {
    const r = await api('/api/login', { method: 'POST', json: { password: $('#login-pw').value, name: $('#login-name').value } });
    state.me = r.guest;
    localStorage.setItem('party-name', r.guest.name);
    if (params.get('next') === 'diashow') { location.href = '/diashow'; return; }
    $('#login').hidden = true;
    startApp();
  } catch (err) { $('#login-error').textContent = err.message; }
  finally { btn.disabled = false; }
});

/* ================================================================ App */
function startApp() {
  $('#login').hidden = true; $('#app').hidden = false;
  $('#nav-ranking').hidden = !state.settings.leaderboard;
  $('#newtask-btn').hidden = !state.settings.guestTasks;
  $('#closed-note').hidden = !state.settings.uploadsClosed;
  $('#dropzone').hidden = !!state.settings.uploadsClosed;
  $('#own-only-hint').hidden = state.settings.visibility !== 'own';
  // Bei „nur eigene Bilder“ gibt es nur Meine, Bingo und Geteilt (alles eigene)
  for (const b of $$('.seg-btn')) if (state.settings.visibility === 'own' && ['all', 'box'].includes(b.dataset.filter)) b.hidden = true;
  if (state.settings.visibility === 'own') { state.gallery.filter = 'mine'; for (const b of $$('.seg-btn')) b.classList.toggle('active', b.dataset.filter === 'mine'); }
  for (const el of $$('.me-name')) el.textContent = state.me.name;
  for (const el of $$('.me-initial')) el.textContent = initial(state.me.name);
  const home = state.settings.startTab === 'share' ? 'share' : 'bingo';
  if (home === 'share') $('.bottomnav').prepend($('.bottomnav [data-tab="share"]'));
  const start = location.hash.slice(1);
  showTab(['bingo', 'share', 'gallery', 'ranking'].includes(start) ? start : home);
  loadHand();
  connectStream();
  restoreQueue();
}

function showTab(tab) {
  state.tab = tab;
  for (const b of $$('.bottomnav button')) { b.classList.toggle('active', b.dataset.tab === tab); if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  for (const t of $$('.tab')) t.hidden = t.id !== `tab-${tab}`;
  history.replaceState(null, '', `#${tab}`);
  window.scrollTo({ top: 0 });
  if (tab === 'gallery' && !state.gallery.photos.length) loadGallery(true);
  if (tab === 'ranking') loadRanking();
}
for (const b of $$('.bottomnav button')) b.addEventListener('click', () => showTab(b.dataset.tab));

/* ================================================================ Bingo */
let handTimer;
const refreshHandSoon = () => { clearTimeout(handTimer); handTimer = setTimeout(loadHand, 400); };

async function loadHand() {
  try {
    const r = await api('/api/hand');
    state.hand = r.hand;
    state.records = r.records ?? [];
    state.persons = r.persons ?? [];
    state.personPool = r.personPool ?? 0;
    renderStats(r.stats);
    renderHand();
    renderPersons();
    renderRecords();
  } catch (e) { if (e.status === 401) location.reload(); }
}
function renderStats(s) {
  if (!s) return;
  const parts = [];
  if (s.tasks) parts.push(`Du hast ${s.tasks} ${s.tasks === 1 ? 'Aufgabe' : 'Aufgaben'} erledigt`);
  if (s.pictured) parts.push(`${s.pictured}× mit dir fotografiert`);
  if (s.points) parts.push(`${s.points} ${s.points === 1 ? 'Punkt' : 'Punkte'}`);
  $('#my-stats').textContent = parts.join(' · ');
}
function renderHand() {
  const el = $('#hand');
  if (!state.hand.length) {
    el.innerHTML = '<div class="empty">🎉 Keine Aufgaben mehr übrig – du hast alles geschafft!<br>Schlag doch eine eigene Aufgabe vor.</div>';
    return;
  }
  const busy = new Set(queue.filter((q) => q.taskId && !['done', 'error'].includes(q.status)).map((q) => q.taskId));
  el.innerHTML = state.hand.map((t) => `
    <article class="task ${t.once ? 'once' : ''} ${busy.has(t.id) ? 'busy' : ''}" data-id="${t.id}">
      <button class="icon-btn swap" title="Andere Aufgabe" aria-label="Andere Aufgabe">${icon('refresh')}</button>
      <p class="task-text">${esc(t.text)}</p>
      <div class="task-meta">
        <span class="badge">${t.points} ${t.points === 1 ? 'Punkt' : 'Punkte'}</span>
        ${t.once ? '<span class="badge once">Nur einmal – sei schnell!</span>' : ''}
        ${t.by ? `<span class="badge by">von ${esc(t.by)}</span>` : ''}
      </div>
      <div class="task-actions">
        <button class="btn primary shoot" ${state.settings.uploadsClosed ? 'disabled' : ''}>${busy.has(t.id) ? 'Wird hochgeladen …' : `${icon('camera')} Foto machen`}</button>
      </div>
    </article>`).join('');
}
/* ---------- „Foto mit …“: Namen anderer Gäste ---------- */
const isGame = (q) => !!(q.taskId || q.person);
function renderPersons() {
  const on = (state.settings.personTasks ?? 0) > 0;
  $('#persons').hidden = !on;
  if (!on) return;
  const pts = state.settings.personPoints ?? 1;
  const busy = new Set(queue.filter((q) => q.person && !['done', 'error'].includes(q.status)).map((q) => q.person.key));
  const list = state.persons ?? [];
  $('#person-list').innerHTML = list.length ? list.map((p) => `
    <article class="person ${busy.has(p.key) ? 'busy' : ''}" data-key="${esc(p.key)}">
      <span class="avatar person-av" aria-hidden="true">${esc(initial(p.name))}</span>
      <div class="person-body">
        <p class="person-text">Mach ein Foto mit <b>${esc(p.name)}</b></p>
        <div class="person-meta"><span class="badge">+${pts} für euch beide</span><button class="link-btn person-gone" type="button">Nicht mehr da?</button></div>
      </div>
      <button class="btn primary small person-shoot" ${state.settings.uploadsClosed || busy.has(p.key) ? 'disabled' : ''}>${busy.has(p.key) ? 'Lädt …' : `${icon('camera')} Foto`}</button>
    </article>`).join('')
    : state.personPool
      ? '<div class="empty small">🎉 Du hast mit allen angemeldeten Gästen ein gemeinsames Foto! Kommt noch jemand dazu, erscheint der Name hier.</div>'
      : '<div class="empty small">Noch sind keine anderen Gäste angemeldet – sobald jemand dazukommt, erscheint der Name hier.</div>';
}
$('#person-list').addEventListener('click', (e) => {
  const card = e.target.closest('.person'); if (!card) return;
  const key = card.dataset.key;
  if (e.target.closest('.person-shoot')) { delete taskInput.dataset.task; taskInput.dataset.person = key; taskInput.click(); }
  if (e.target.closest('.person-gone')) {
    const p = (state.persons ?? []).find((x) => x.key === key);
    if (!p || !confirm(`${p.name} ist nicht mehr auf der Feier?\n\nDu bekommst einen anderen Namen. Melden das mehrere Gäste, verschwindet ${p.name} für alle aus der Liste – bis sie oder er wieder auftaucht.`)) return;
    card.classList.add('busy');
    api('/api/persons/gone', { method: 'POST', json: { key } })
      .then((r) => { state.persons = r.persons; state.personPool = r.personPool; renderPersons(); toast('Danke für den Hinweis!'); })
      .catch((er) => { card.classList.remove('busy'); toast(er.message); });
  }
});

const fmtVal = (v, unit) => `${String(Math.round(v * 100) / 100).replace('.', ',')}${unit ? ' ' + unit : ''}`;
function renderRecords() {
  $('#records').hidden = !state.records.length;
  const busy = new Set(queue.filter((q) => q.taskId && !['done', 'error'].includes(q.status)).map((q) => q.taskId));
  $('#record-list').innerHTML = state.records.map((r) => `
    <article class="record ${r.best?.mine ? 'mine' : ''}" data-id="${r.id}">
      ${r.best ? `<img class="record-thumb" src="/img/thumb/${r.best.file}.webp" alt="" loading="lazy">` : '<div class="record-thumb blank">🏆</div>'}
      <div class="record-body">
        <p class="record-text">${esc(r.text)}</p>
        <p class="record-best">${r.best
          ? `${r.dir === 'min' ? 'Bisher niedrigster Wert' : 'Rekord'}: <b>${esc(fmtVal(r.best.value, r.unit))}</b> · ${r.best.mine ? 'du! 🎉' : esc(r.best.guest)}`
          : 'Noch kein Rekord – sei die oder der Erste!'}</p>
        <div class="record-meta"><span class="badge">${r.points} ${r.points === 1 ? 'Punkt' : 'Punkte'}</span></div>
      </div>
      <button class="btn primary small rec-shoot" ${state.settings.uploadsClosed || busy.has(r.id) ? 'disabled' : ''}>${busy.has(r.id) ? 'Lädt …' : `${icon('camera')} ${r.best ? 'Überbieten' : 'Mitmachen'}`}</button>
    </article>`).join('');
}
$('#record-list').addEventListener('click', (e) => {
  const card = e.target.closest('.record'); if (!card || !e.target.closest('.rec-shoot')) return;
  delete taskInput.dataset.person; taskInput.dataset.task = card.dataset.id; taskInput.click();
});

/* ---------- Upload-Dialog für Bingo und Rekorde: Vorschau, Wert, Kommentar ---------- */
function openShootDialog(file, taskId, person = null) {
  const t = taskId ? state.hand.find((h) => h.id === taskId) : null;
  const r = taskId ? state.records.find((x) => x.id === taskId) : null;
  const d = $('#shoot-dlg');
  $('#shoot-title').textContent = person ? `Foto mit ${person.name}` : (t ?? r)?.text ?? 'Foto hochladen';
  const prev = $('#shoot-preview');
  if (prev.src) URL.revokeObjectURL(prev.src);
  prev.src = URL.createObjectURL(file);
  $('#shoot-value-wrap').hidden = !r;
  $('#shoot-value').required = !!r;
  $('#shoot-value').value = '';
  if (r) {
    $('#shoot-unit').textContent = r.unit || '';
    $('#shoot-value-label').textContent = r.dir === 'min' ? 'Wert (je niedriger, desto besser)' : 'Wert (je höher, desto besser)';
    $('#shoot-record-hint').textContent = r.best ? `Aktuell: ${fmtVal(r.best.value, r.unit)} (${r.best.guest})` : 'Noch kein Rekord eingetragen.';
  }
  $('#shoot-comment').value = '';
  $('#shoot-error').textContent = '';
  d.showModal();
  (r ? $('#shoot-value') : $('#shoot-comment')).focus();
  $('#shoot-form').onsubmit = (e) => {
    e.preventDefault();
    const raw = $('#shoot-value').value.trim().replace(',', '.');
    if (r && (raw === '' || !Number.isFinite(Number(raw)))) { $('#shoot-error').textContent = 'Bitte gib eine Zahl an.'; return; }
    addToQueue([file], taskId, { comment: $('#shoot-comment').value.trim(), value: r ? Number(raw) : null, person });
    d.close();
    renderHand(); renderPersons(); renderRecords();
  };
}

const taskInput = document.createElement('input');
taskInput.type = 'file'; taskInput.accept = 'image/*'; taskInput.hidden = true;
document.body.append(taskInput);
taskInput.addEventListener('change', () => {
  const f = taskInput.files?.[0]; const id = Number(taskInput.dataset.task); const pk = taskInput.dataset.person;
  taskInput.value = ''; delete taskInput.dataset.person;
  if (!f) return;
  const person = pk ? (state.persons ?? []).find((x) => x.key === pk) : null;
  if (person) openShootDialog(f, null, person);
  else if (id) openShootDialog(f, id);
});
$('#hand').addEventListener('click', async (e) => {
  const card = e.target.closest('.task'); if (!card) return;
  const id = Number(card.dataset.id);
  if (e.target.closest('.shoot')) { delete taskInput.dataset.person; taskInput.dataset.task = String(id); taskInput.click(); }
  if (e.target.closest('.swap')) {
    card.classList.add('busy');
    const r = await api('/api/hand/swap', { method: 'POST', json: { taskId: id } }).catch((er) => toast(er.message));
    if (r) { state.hand = r.hand; renderHand(); }
  }
});
$('#reroll-btn').addEventListener('click', async () => {
  const r = await api('/api/hand/reroll', { method: 'POST' }).catch((er) => toast(er.message));
  if (r) { state.hand = r.hand; renderHand(); }
});
$('#newtask-btn').addEventListener('click', () => {
  ask('Eigene Aufgabe vorschlagen', '', 'z. B. „Ein Foto mit jemandem, der die gleichen Schuhe trägt“', async (text) => {
    await api('/api/tasks', { method: 'POST', json: { text } });
    toast('Danke! Deine Aufgabe ist jetzt im Spiel 🎲');
  });
});

/* ================================================================ Upload-Warteschlange */
const queue = [];
let active = 0, batchTotal = 0, batchDone = 0, wakeLock = null;
const MAX_PARALLEL = 2;

// Bingo-Fotos werden zusätzlich im Browser zwischengespeichert, damit sie ein Neuladen/Funkloch überleben.
const idb = (() => {
  let p;
  const open = () => (p ??= new Promise((res, rej) => {
    const r = indexedDB.open(`party-${location.host}`, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('q', { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction('q', mode); const req = fn(t.objectStore('q')); t.oncomplete = () => res(req?.result); t.onerror = () => rej(t.error); }); };
  return {
    put: (v) => tx('readwrite', (s) => s.put(v)).catch(() => {}),
    del: (id) => tx('readwrite', (s) => s.delete(id)).catch(() => {}),
    all: () => tx('readonly', (s) => s.getAll()).catch(() => []),
  };
})();

function addToQueue(files, taskId = null, extra = {}) {
  if (state.settings.uploadsClosed) { toast('Das Hochladen ist beendet'); return; }
  for (const file of files) {
    if (file.type && !file.type.startsWith('image/') && !/\.(heic|heif|jpe?g|png|webp)$/i.test(file.name)) continue;
    const item = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, file, blob: null, taskId, person: extra.person ?? null, comment: extra.comment || null, value: extra.value ?? null, hash: null, taken: file.lastModified || null, status: 'wait', progress: 0, error: null, thumb: URL.createObjectURL(file) };
    queue.push(item);
    batchTotal++;
  }
  renderQueue(); pump();
}

async function restoreQueue() {
  const saved = await idb.all();
  for (const s of saved ?? []) {
    queue.push({ ...s, file: null, status: 'wait', progress: 0, error: null, thumb: URL.createObjectURL(s.blob) });
    batchTotal++;
  }
  if (saved?.length) { toast(`${saved.length} Foto(s) von vorhin werden noch hochgeladen …`); renderQueue(); pump(); renderHand(); renderPersons(); renderRecords(); }
}

function pump() {
  while (active < MAX_PARALLEL) {
    const next = queue.find((q) => q.status === 'wait');
    if (!next) break;
    active++;
    run(next).finally(() => { active--; pump(); });
  }
  updatePill();
  if (queue.some((q) => !['done', 'error'].includes(q.status))) lockScreen(); else releaseScreen();
}

async function sha256(blob) {
  if (!crypto?.subtle) return null;
  const buf = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function loadImageEl(blob) {
  return new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = () => rej(new Error('Bild nicht lesbar')); img.src = URL.createObjectURL(blob); });
}
/** Verkleinert auf die eingestellte Kantenlänge; kleine JPEGs gehen unverändert raus (der Server entfernt GPS & Co.). */
async function prepare(file, maxEdge) {
  let src, w, h;
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); w = src.width; h = src.height; }
  catch { src = await loadImageEl(file); w = src.naturalWidth; h = src.naturalHeight; }
  if (file.type === 'image/jpeg' && Math.max(w, h) <= maxEdge && file.size <= 15e6) { src.close?.(); return file; }
  const s = Math.min(1, maxEdge / Math.max(w, h));
  const cw = Math.round(w * s), ch = Math.round(h * s);
  const c = document.createElement('canvas'); c.width = cw; c.height = ch;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch); ctx.drawImage(src, 0, 0, cw, ch);
  src.close?.();
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
  c.width = c.height = 0;
  if (!blob) throw new Error('Bild konnte nicht umgewandelt werden');
  return blob;
}

function send(item) {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/upload');
    x.setRequestHeader('X-Party', '1');
    x.setRequestHeader('Content-Type', item.blob.type && item.blob.type.startsWith('image/') ? item.blob.type : 'image/jpeg');
    if (item.hash) x.setRequestHeader('X-Hash', item.hash);
    if (item.taken) x.setRequestHeader('X-Taken', String(item.taken));
    if (item.taskId) x.setRequestHeader('X-Task', String(item.taskId));
    else if (item.person) x.setRequestHeader('X-Person', encodeURIComponent(item.person.name));
    if (item.comment) x.setRequestHeader('X-Comment', encodeURIComponent(item.comment));
    if (item.value !== null && item.value !== undefined) x.setRequestHeader('X-Value', String(item.value));
    x.timeout = 15 * 60 * 1000;
    x.upload.onprogress = (e) => { if (e.lengthComputable) { item.progress = e.loaded / e.total; renderQueueItem(item); updatePill(); } };
    x.onload = () => { let d = null; try { d = JSON.parse(x.responseText); } catch { /* leer */ } resolve({ status: x.status, data: d }); };
    x.onerror = x.ontimeout = () => resolve({ status: 0, data: null });
    x.send(item.blob);
  });
}

async function run(item) {
  try {
    if (!item.blob) {
      item.status = 'prep'; renderQueueItem(item);
      item.hash = await sha256(item.file);
      item.blob = await prepare(item.file, state.settings.maxEdge || 3000);
      if (isGame(item)) await idb.put({ id: item.id, blob: item.blob, taskId: item.taskId, person: item.person, hash: item.hash, taken: item.taken, comment: item.comment, value: item.value });
    }
  } catch (e) { return fail(item, e.message || 'Bild nicht lesbar'); }
  item.status = 'up'; item.progress = 0; renderQueueItem(item);
  const r = await send(item);
  if (r.status === 200 || r.status === 201) return succeed(item, r.data);
  if (r.status === 401) { fail(item, 'Bitte neu anmelden'); setTimeout(() => location.reload(), 1500); return; }
  if (r.status >= 400 && r.status < 500 && ![408, 429].includes(r.status)) return fail(item, r.data?.error ?? `Fehler ${r.status}`);
  // Netz weg oder Server-Fehler: später erneut versuchen
  item.tries = (item.tries ?? 0) + 1;
  item.status = 'retry'; renderQueueItem(item);
  const wait = Math.min(30000, 2000 * 2 ** Math.min(item.tries, 4));
  setTimeout(() => { if (item.status === 'retry') { item.status = 'wait'; pump(); } }, navigator.onLine ? wait : 60000);
}
window.addEventListener('online', () => { for (const q of queue) if (q.status === 'retry') q.status = 'wait'; pump(); });

function succeed(item, data) {
  item.status = 'done'; item.progress = 1; batchDone++;
  idb.del(item.id);
  item.file = null; item.blob = null;
  renderQueueItem(item); updatePill();
  if (data?.notice) toast(data.notice, 5000);
  else if (data?.duplicate && !isGame(item)) { /* still */ }
  else if (data?.pending) toast('Danke! Dein Foto erscheint, sobald es freigegeben ist.');
  if (item.taskId) {
    const t = state.hand.find((h) => h.id === item.taskId);
    const card = $(`.task[data-id="${item.taskId}"]`);
    if (card && !data?.notice) card.classList.add('done-anim');
    if (t && !data?.notice) toast(`Geschafft! +${t.points} ${t.points === 1 ? 'Punkt' : 'Punkte'} 🎉`);
    setTimeout(loadHand, card ? 550 : 0);
  } else if (item.person) {
    const pts = state.settings.personPoints ?? 1;
    if (!data?.notice && !data?.pending) toast(`Foto mit ${item.person.name}! +${pts} für dich und ${item.person.name} 🎉`);
    setTimeout(loadHand, 300);
  }
  if (data?.photo && !data.duplicate) addToGallery(data.photo, true);
}
function fail(item, msg) {
  item.status = 'error'; item.error = msg; batchDone++;
  idb.del(item.id);
  renderQueueItem(item); updatePill();
  toast(`Upload fehlgeschlagen: ${msg}`, 5000);
  if (isGame(item)) { renderHand(); renderPersons(); renderRecords(); }
}

const STATE_TEXT = { wait: 'wartet', prep: 'bereitet vor', up: 'lädt …', retry: 'Netz? neuer Versuch', done: '✓', error: 'Fehler' };
function renderQueue() {
  const el = $('#queue-list');
  el.innerHTML = queue.filter((q) => !isGame(q)).slice().reverse().map((q) => `<div class="q-item" id="q-${q.id}"><img src="${q.thumb}" alt="" loading="lazy"><div class="q-bar"></div><div class="q-state"></div></div>`).join('');
  for (const q of queue) renderQueueItem(q);
}
function renderQueueItem(q) {
  const el = document.getElementById(`q-${q.id}`);
  if (!el) return;
  el.className = `q-item ${q.status}`;
  el.querySelector('.q-state').textContent = q.status === 'up' ? `${Math.round(q.progress * 100)} %` : q.status === 'error' ? (q.error ?? 'Fehler') : STATE_TEXT[q.status];
  el.querySelector('.q-bar').style.width = q.status === 'up' ? `${q.progress * 100}%` : '0';
}
let pillTimer;
function updatePill() {
  const open = queue.filter((q) => !['done', 'error'].includes(q.status));
  const pill = $('#upload-pill');
  if (!batchTotal) { pill.hidden = true; return; }
  clearTimeout(pillTimer);
  pill.hidden = false;
  const current = open.find((q) => q.status === 'up');
  const frac = (batchDone + (current?.progress ?? 0)) / batchTotal;
  pill.querySelector('.pill-fill').style.width = `${Math.min(100, frac * 100)}%`;
  const retry = open.some((q) => q.status === 'retry');
  pill.querySelector('.pill-text').textContent = open.length
    ? `${retry ? '📶 Warte auf Netz · ' : ''}${batchDone} von ${batchTotal} hochgeladen`
    : `✓ ${batchTotal} ${batchTotal === 1 ? 'Foto' : 'Fotos'} hochgeladen`;
  if (!open.length) pillTimer = setTimeout(() => { pill.hidden = true; batchTotal = 0; batchDone = 0; }, 4000);
}
$('#upload-pill').addEventListener('click', () => showTab('share'));

async function lockScreen() { try { if (!wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch { /* egal */ } }
function releaseScreen() { wakeLock?.release().catch(() => {}); wakeLock = null; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pump(); });
window.addEventListener('beforeunload', (e) => {
  if (queue.some((q) => !isGame(q) && !['done', 'error'].includes(q.status))) { e.preventDefault(); e.returnValue = ''; }
});

// Mehrfachauswahl und Drag & Drop
$('#multi-input').addEventListener('change', (e) => { addToQueue([...e.target.files]); e.target.value = ''; });
const dz = $('#dropzone');
dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('drag'); addToQueue([...e.dataTransfer.files]); });

/* ================================================================ Galerie */
async function loadGallery(reset = false) {
  const g = state.gallery;
  if (reset) { g.photos = []; g.end = false; $('#grid').innerHTML = ''; }
  if (g.loading || g.end) return;
  g.loading = true; $('#grid-end').textContent = 'Lade …';
  try {
    const before = g.photos.length ? g.photos[g.photos.length - 1].id : 0;
    const r = await api(`/api/photos?limit=60&kind=${g.filter}${before ? `&before=${before}` : ''}`);
    if (r.counts) renderCounts(r.counts);
    g.photos.push(...r.photos);
    $('#grid').insertAdjacentHTML('beforeend', r.photos.map(tile).join(''));
    if (r.photos.length < 60) g.end = true;
  } catch (e) { toast(e.message); }
  g.loading = false;
  $('#grid-end').textContent = g.end ? (g.photos.length ? `${g.photos.length} ${g.photos.length === 1 ? 'Foto' : 'Fotos'}` : 'Noch keine Fotos – mach das erste! 📸') : '';
}
const tile = (p, isNew = false) => `<button class="tile ${isNew ? 'new' : ''}" data-id="${p.id}"><img src="/img/thumb/${p.file}.webp" alt="" loading="lazy">${p.pending ? '<span class="tile-badge">wartet auf Freigabe</span>' : p.source === 'box' ? '<span class="tile-badge">📸 Fotobox</span>' : ''}</button>`;
function renderCounts(c) {
  for (const b of $$('.seg-btn')) {
    const n = c[b.dataset.filter];
    const small = b.querySelector('small');
    if (small) small.textContent = n ? String(n) : '';
    // Fotobox-Filter nur zeigen, wenn es Fotobox-Bilder gibt
    if (b.dataset.filter === 'box') b.hidden = !n || !state.settings.boxVisible || state.settings.visibility === 'own';
  }
}
const matchesFilter = (p, f) => f === 'all' || (f === 'mine' && p.mine) || (f === 'box' && p.source === 'box')
  || (f === 'bingo' && p.source !== 'box' && !!p.task) || (f === 'shared' && p.source !== 'box' && !p.task);
function addToGallery(p, mine = false) {
  const g = state.gallery;
  if (g.photos.some((x) => x.id === p.id)) return;
  if (mine) p = { ...p, mine: true };
  if (!matchesFilter(p, g.filter)) return;
  if (!g.photos.length && !g.end) return; // Galerie noch nicht geladen – kommt beim Öffnen sowieso
  g.photos.unshift(p);
  $('#grid').insertAdjacentHTML('afterbegin', tile(p, true));
  $('#grid-end').textContent = g.end ? `${g.photos.length} Fotos` : '';
}
function removeFromGallery(id) {
  const g = state.gallery;
  g.photos = g.photos.filter((p) => p.id !== id);
  $(`.tile[data-id="${id}"]`)?.remove();
}
new IntersectionObserver((ents) => { if (ents.some((e) => e.isIntersecting) && state.tab === 'gallery') loadGallery(); }, { rootMargin: '600px' }).observe($('#grid-end'));
for (const b of $$('.seg-btn')) b.addEventListener('click', () => {
  for (const x of $$('.seg-btn')) x.classList.toggle('active', x === b);
  state.gallery.filter = b.dataset.filter; loadGallery(true);
});
$('#grid').addEventListener('click', (e) => {
  const t = e.target.closest('.tile'); if (!t) return;
  openLightbox(state.gallery.photos.findIndex((p) => p.id === Number(t.dataset.id)));
});

/* ---------- Großansicht ---------- */
const lb = $('#lightbox');
function openLightbox(i) {
  if (i < 0) return;
  state.lbIndex = i; const p = state.gallery.photos[i];
  lb.hidden = false; document.body.style.overflow = 'hidden';
  $('.lb-img').src = `/img/preview/${p.file}.webp`;
  $('.lb-guest').textContent = p.guest;
  $('.lb-time').textContent = timeAgo(p.at);
  $('.lb-task').textContent = p.task ? `${p.record ? '🏆' : '🎯'} ${p.task}${p.record && p.value !== null ? ` · ${fmtVal(p.value, p.unit)}` : ''}` : p.person ? `👥 Foto mit ${p.person}` : '';
  $('.lb-comment').textContent = p.comment ?? '';
  $('.lb-edit').hidden = !p.mine;
  $('.lb-edit span').textContent = p.comment ? 'Kommentar' : 'Kommentieren';
  const dl = $('.lb-dl');
  dl.hidden = !(state.settings.guestDownload || p.mine);
  dl.href = `/img/full/${p.file}.jpg?dl=1`;
  $('.lb-del').hidden = !p.mine;
  // Nachbarn vorladen
  for (const j of [i - 1, i + 1]) { const n = state.gallery.photos[j]; if (n) new Image().src = `/img/preview/${n.file}.webp`; }
  if (i >= state.gallery.photos.length - 5) loadGallery();
}
function closeLightbox() { lb.hidden = true; document.body.style.overflow = ''; $('.lb-img').src = ''; }
const step = (d) => { const n = state.lbIndex + d; if (n >= 0 && n < state.gallery.photos.length) openLightbox(n); };
$('.lb-close').addEventListener('click', closeLightbox);
$('.lb-prev').addEventListener('click', () => step(-1));
$('.lb-next').addEventListener('click', () => step(1));
lb.addEventListener('click', (e) => { if (e.target === lb) closeLightbox(); });
document.addEventListener('keydown', (e) => {
  if (lb.hidden) return;
  if (e.key === 'Escape') closeLightbox(); if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1);
});
let touchX = null;
lb.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
lb.addEventListener('touchend', (e) => {
  if (touchX === null) return;
  const dx = e.changedTouches[0].clientX - touchX; touchX = null;
  if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
});
$('.lb-edit').addEventListener('click', () => {
  const p = state.gallery.photos[state.lbIndex]; if (!p) return;
  ask('Kommentar zum Foto', p.comment ?? '', 'z. B. „Der beste Moment des Abends!“', async (comment) => {
    const r = await api(`/api/photos/${p.id}`, { method: 'PATCH', json: { comment } });
    Object.assign(p, r.photo);
    openLightbox(state.lbIndex);
  });
});
$('.lb-del').addEventListener('click', async () => {
  const p = state.gallery.photos[state.lbIndex];
  if (!p || !confirm('Dieses Foto wirklich löschen?')) return;
  try { await api(`/api/photos/${p.id}`, { method: 'DELETE' }); removeFromGallery(p.id); closeLightbox(); toast('Gelöscht'); loadHand(); }
  catch (e) { toast(e.message); }
});

/* ================================================================ Rangliste */
async function loadRanking() {
  try {
    const r = await api('/api/leaderboard');
    $('#ranking').innerHTML = r.leaderboard.length
      ? r.leaderboard.map((x) => `<li class="${x.id === state.me.id ? 'me' : ''}"><span class="r-name">${esc(x.name)}</span><span class="muted small">${x.tasks} ✓</span><span class="r-pts">${x.points}</span></li>`).join('')
      : '<p class="empty">Noch hat niemand eine Aufgabe erledigt. Sei die oder der Erste!</p>';
  } catch (e) { toast(e.message); }
}

/* ================================================================ Live-Updates */
function connectStream() {
  const es = new EventSource('/api/stream');
  es.addEventListener('photo', (e) => { const p = JSON.parse(e.data); if (state.settings.visibility === 'all') addToGallery({ ...p, mine: p.guest_id === state.me.id }); });
  es.addEventListener('removed', (e) => removeFromGallery(JSON.parse(e.data).id));
  es.addEventListener('updated', (e) => {
    const u = JSON.parse(e.data); const i = state.gallery.photos.findIndex((x) => x.id === u.id);
    if (i < 0) return;
    Object.assign(state.gallery.photos[i], { comment: u.comment, value: u.value, unit: u.unit, record: u.record, task: u.task });
    if (!lb.hidden && state.lbIndex === i) openLightbox(i);
  });
  es.addEventListener('tasks', refreshHandSoon);
  es.addEventListener('persons', refreshHandSoon);
  es.addEventListener('leaderboard', () => { if (state.tab === 'ranking') loadRanking(); });
  es.addEventListener('event', async () => { try { const d = await api('/api/event'); setEvent(d); } catch { /* egal */ } });
}

/* ================================================================ Menü */
$('#menu-btn').addEventListener('click', () => $('#menu').showModal());
$('#invite-btn').addEventListener('click', async () => {
  $('#menu').close();
  $('#invite-qr').innerHTML = await (await fetch('/api/qr.svg', { headers: { 'X-Party': '1' } })).text();
  $('#invite-url').textContent = location.host;
  $('#copy-link').onclick = async () => {
    try { await navigator.clipboard.writeText(`${location.origin}/`); toast('Link kopiert'); } catch { toast(location.host); }
  };
  $('#invite').showModal();
});
$('#rename-btn').addEventListener('click', () => {
  $('#menu').close();
  ask('Wie heißt du?', state.me.name, '', async (name) => {
    const r = await api('/api/me', { method: 'POST', json: { name } });
    state.me = r.guest; localStorage.setItem('party-name', r.guest.name);
    for (const el of $$('.me-name')) el.textContent = r.guest.name;
    for (const el of $$('.me-initial')) el.textContent = initial(r.guest.name);
    toast('Name geändert');
  });
});
$('#logout-btn').addEventListener('click', async () => {
  if (!confirm('Abmelden? Deine Fotos bleiben erhalten, aber Bingo-Punkte hängen an dieser Anmeldung.')) return;
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  location.href = '/';
});

function ask(title, value, placeholder, onOk) {
  const d = $('#prompt');
  $('#prompt-title').textContent = title;
  const input = $('#prompt-input'); input.value = value; input.placeholder = placeholder;
  $('#prompt-error').textContent = '';
  d.showModal(); input.focus();
  $('#prompt-form').onsubmit = async (e) => {
    e.preventDefault();
    try { await onOk(input.value.trim()); d.close(); } catch (er) { $('#prompt-error').textContent = er.message; }
  };
}

init();
