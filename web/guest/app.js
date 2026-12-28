// Gäste-Seite: Anmeldung, Foto-Aufgaben, Upload-Warteschlange, Galerie, Rangliste.
import { $, $$, api, applyTheme, esc, timeAgo, toast, wireDialogs, icon } from '/shared/common.js';

const initial = (n) => [...String(n ?? '').trim()][0] ?? '🙂';
/** Inhalt eines Avatars: Selfie, sonst Anfangsbuchstabe. */
const avatarInner = (name, file) => (file ? `<img src="/img/avatar/${file}.webp" alt="" loading="lazy">` : esc(initial(name)));
function renderMe() {
  for (const el of $$('.me-name')) el.textContent = state.me.name;
  for (const el of $$('.me-initial')) { el.innerHTML = avatarInner(state.me.name, state.me.avatar); el.classList.toggle('has-img', !!state.me.avatar); }
  $('#selfie-row-text').textContent = state.me.avatar ? 'Selfie ändern' : 'Selfie machen';
  $('#team-hint').textContent = state.me.team ?? 'noch keiner';
}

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
  const tables = state.settings.teamsOn ? state.settings.tables : [];
  $('#login-team-wrap').hidden = !tables.length;
  $('#login-team').innerHTML = '<option value="">– später wählen –</option>' + tables.map((t) => `<option>${esc(t)}</option>`).join('');
  (k ? $('#login-name') : $('#login-pw')).focus();
}
let loginSame = false;
$('#login-name').addEventListener('input', () => { loginSame = false; $('#login-same').hidden = true; });
$('#same-cands').addEventListener('click', (e) => {
  const b = e.target.closest('[data-same]'); if (!b) return;
  loginSame = Number(b.dataset.same); $('#login-same').hidden = true; $('#login-form').requestSubmit();
});
$('#same-no').addEventListener('click', () => {
  $('#login-same').hidden = true;
  const n = $('#login-name'); n.value = `${n.value.trim()} `; n.focus(); n.setSelectionRange(n.value.length, n.value.length);
});
/** Den Namen gibt es schon: Selfie und Fotos der Person(en) zeigen, „Das bin ich“ oder Namen ergänzen. */
function showSameName(data) {
  const name = data.existing;
  $('#same-q').textContent = `Den Namen „${name}“ gibt es schon.`;
  $('#same-ex').textContent = `„${name} M.“ oder „${name} (Trauzeuge)“`;
  const many = (data.candidates ?? []).length > 1;
  $('#same-cands').innerHTML = (data.candidates ?? []).map((c) => `
    <div class="same-cand">
      <div class="same-who">${c.avatar ? `<img class="avatar lg" src="${c.avatar}" alt="">` : `<span class="avatar lg">${esc(c.name.slice(0, 1).toUpperCase())}</span>`}
        <div><b>${esc(c.name)}</b><small>${c.photos ? `${c.photos} ${c.photos === 1 ? 'Foto' : 'Fotos'}` : 'noch keine Fotos'} · zuletzt ${esc(timeAgo(c.lastSeen))}</small></div></div>
      ${c.thumbs.length ? `<div class="same-thumbs">${c.thumbs.map((t) => `<img src="${t}" alt="">`).join('')}</div>` : ''}
      <button type="button" class="btn primary block" data-same="${c.id}">${many ? 'Das bin ich' : 'Ja, das bin ich'}</button>
    </div>`).join('');
  $('#login-same').hidden = false;
  $('#login-same').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#login-form button[type=submit]'); btn.disabled = true;
  $('#login-error').textContent = '';
  try {
    const r = await api('/api/login', { method: 'POST', json: { password: $('#login-pw').value, name: $('#login-name').value, team: $('#login-team').value || null, same: loginSame } });
    state.me = r.guest;
    state.justLoggedIn = true;
    localStorage.setItem('party-name', r.guest.name);
    if (params.get('next') === 'diashow') { location.href = '/diashow'; return; }
    $('#login').hidden = true;
    startApp();
  } catch (err) {
    // Name gibt es schon: fragen, ob man das selbst ist (anderes Gerät) – sonst anderen Namen wählen
    if (err.status === 409 && err.data?.existing) showSameName(err.data);
    else $('#login-error').textContent = err.message;
  }
  finally { btn.disabled = false; loginSame = false; }
});

/* ================================================================ App */
function startApp() {
  $('#login').hidden = true; $('#app').hidden = false;
  const S = state.settings;
  const games = S.bingoOn || S.recordsOn || S.personsOn || S.challengesOn || S.cardsOn;
  $('#nav-ranking').hidden = !S.leaderboard || !games;
  $('.bottomnav [data-tab="bingo"]').hidden = !games;
  $('#bingo-hand').hidden = !S.bingoOn && !S.cardsOn;
  $('#hand-title').hidden = $('#hand').hidden = $('#reroll-btn').hidden = !S.bingoOn;
  $('#newtask-btn').hidden = !S.bingoOn || !S.guestTasks;
  $('#card-btn').hidden = !S.cardsOn;
  $('#card-btn-label').textContent = S.cardLabel || 'Aufgabe von der Karte';
  $('#tab-bingo .intro h2').textContent = S.bingoOn ? 'Foto-Aufgaben' : 'Spiele';
  $('#tab-bingo .intro p:not(.stats)').textContent = S.bingoOn ? 'Löse Aufgaben mit einem Foto und sammle Punkte.' : 'Mach mit und sammle Punkte.';
  $('#greet-btn').hidden = $('#greet-menu').hidden = !S.greetingsOn;
  $('.greet-cta-title').textContent = `Gruß an ${S.greetingsTo}`;
  $('#team-btn').hidden = !S.teamsOn;
  $('#nav-music').hidden = !S.musicOn;
  if (S.musicOn) { $('#music-go').href = S.musicUrl; $('#music-text').textContent = S.musicText; }
  $('#rank-seg').hidden = !S.teamsOn;
  $('#share-title').textContent = S.videosOn ? 'Fotos & Videos teilen' : 'Fotos teilen';
  $('#dz-title').textContent = S.videosOn ? 'Fotos & Videos auswählen' : 'Fotos auswählen';
  $('#multi-input').accept = S.videosOn ? 'image/*,video/*' : 'image/*';
  renderMe();
  if (state.justLoggedIn && !state.me.avatar) setTimeout(openSelfie, 400);
  setupInstall();
  $('#closed-note').hidden = !state.settings.uploadsClosed;
  $('#gps-note').hidden = !state.settings.keepGps; $('#gps-video').hidden = !S.videosOn;
  $('#dropzone').hidden = !!state.settings.uploadsClosed;
  $('#own-only-hint').hidden = state.settings.visibility !== 'own';
  // Bei „nur eigene Bilder“ gibt es nur Meine, Bingo und Geteilt (alles eigene)
  for (const b of $$('.seg-btn')) if (state.settings.visibility === 'own' && ['all', 'box'].includes(b.dataset.filter)) b.hidden = true;
  if (state.settings.visibility === 'own') { state.gallery.filter = 'mine'; for (const b of $$('.seg-btn')) b.classList.toggle('active', b.dataset.filter === 'mine'); }
  const home = state.settings.startTab === 'share' || !games ? 'share' : 'bingo';
  if (home === 'share') $('.bottomnav').prepend($('.bottomnav [data-tab="share"]'));
  const start = location.hash.slice(1);
  showTab(['share', 'gallery', ...(games ? ['bingo'] : []), ...(games && S.leaderboard ? ['ranking'] : []), ...(S.musicOn ? ['music'] : [])].includes(start) ? start : home);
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
    state.challenge = r.challenge ?? null;
    renderChallenge();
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
/* ---------- Blitz-Challenge: Banner mit Countdown über allen Bereichen ---------- */
let chTick;
function renderChallenge() {
  const c = state.challenge, el = $('#challenge-banner');
  clearInterval(chTick);
  if (!c) { el.hidden = true; return; }
  const busy = queue.some((q) => q.challenge?.id === c.id && !['done', 'error'].includes(q.status));
  el.hidden = false;
  el.classList.toggle('done', c.done);
  el.innerHTML = `
    <div class="ch-b-head"><span class="ch-b-bolt">${icon('bolt')}</span><span class="ch-b-label">Blitz-Challenge</span><span class="ch-b-time" id="ch-b-time"></span></div>
    <p class="ch-b-text">${esc(c.text)}</p>
    <div class="ch-b-foot"><span class="badge">${c.done ? '✓ Du bist dabei!' : `+${c.points} Bonuspunkte`}</span><span class="muted small">${c.photos} ${c.photos === 1 ? 'Foto' : 'Fotos'} bisher</span>
      <button class="btn ${c.done ? '' : 'primary'} small ch-b-shoot" ${state.settings.uploadsClosed || busy ? 'disabled' : ''}>${busy ? 'Lädt …' : `${icon('camera')} ${c.done ? 'Noch eins' : 'Foto machen'}`}</button></div>`;
  const tick = () => {
    const s = Math.max(0, Math.round((Date.parse(c.endsAt) - Date.now()) / 1000));
    const t = $('#ch-b-time'); if (t) t.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    el.classList.toggle('urgent', s <= 60);
    if (!s) { clearInterval(chTick); state.challenge = null; setTimeout(() => { el.hidden = true; loadHand(); }, 1500); }
  };
  tick(); chTick = setInterval(tick, 1000);
}
$('#challenge-banner').addEventListener('click', (e) => {
  if (!e.target.closest('.ch-b-shoot') || !state.challenge) return;
  delete taskInput.dataset.task; delete taskInput.dataset.person; delete taskInput.dataset.card; taskInput.dataset.challenge = String(state.challenge.id); taskInput.click();
});

/* ---------- „Foto mit …“: Namen anderer Gäste ---------- */
const isGame = (q) => !!(q.taskId || q.person || q.challenge || q.card != null);
const FULL_EDGE = 8000;   // „Teilen“: volle Auflösung (Handyfotos haben meist 4000–6000 px)
function renderPersons() {
  const on = !!state.settings.personsOn;
  $('#persons').hidden = !on;
  if (!on) return;
  const pts = state.settings.personPoints ?? 1;
  const busy = new Set(queue.filter((q) => q.person && !['done', 'error'].includes(q.status)).map((q) => q.person.key));
  const list = state.persons ?? [];
  $('#person-list').innerHTML = list.length ? list.map((p) => `
    <article class="person ${busy.has(p.key) ? 'busy' : ''}" data-key="${esc(p.key)}">
      <span class="avatar person-av ${p.avatar ? 'has-img' : ''}" aria-hidden="true">${avatarInner(p.name, p.avatar)}</span>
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
  if (e.target.closest('.person-shoot')) { delete taskInput.dataset.task; delete taskInput.dataset.challenge; delete taskInput.dataset.card; taskInput.dataset.person = key; taskInput.click(); }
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
  delete taskInput.dataset.person; delete taskInput.dataset.challenge; delete taskInput.dataset.card; taskInput.dataset.task = card.dataset.id; taskInput.click();
});

/* ---------- Upload-Dialog für Bingo und Rekorde: Vorschau, Wert, Kommentar ---------- */
function openShootDialog(file, taskId, person = null, challenge = null, card = false) {
  const t = taskId ? state.hand.find((h) => h.id === taskId) : null;
  const r = taskId ? state.records.find((x) => x.id === taskId) : null;
  const d = $('#shoot-dlg');
  $('#shoot-title').textContent = card ? `📇 ${state.settings.cardLabel || 'Aufgabe von der Karte'}` : challenge ? `⚡ ${challenge.text}` : person ? `Foto mit ${person.name}` : (t ?? r)?.text ?? 'Foto hochladen';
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
  $('#shoot-card-wrap').hidden = !card;
  $('#shoot-card').required = false;
  $('#shoot-card').value = '';
  if (card) { const p = state.settings.cardPoints ?? 1; $('#shoot-card-hint').textContent = `Schreib die Aufgabe mit mindestens 4 Wörtern dazu, dann gibt es ${p} ${p === 1 ? 'Punkt' : 'Punkte'} (je Karte einmal). Ohne landet das Foto einfach bei den Aufgaben.`; }
  $('#shoot-comment').value = '';
  $('#shoot-error').textContent = '';
  d.showModal();
  if (card) document.activeElement?.blur();   // bei Karten keine Tastatur aufdrängen (showModal setzt sonst den Cursor ins Feld)
  else (r ? $('#shoot-value') : $('#shoot-comment')).focus();
  $('#shoot-form').onsubmit = (e) => {
    e.preventDefault();
    const raw = $('#shoot-value').value.trim().replace(',', '.');
    if (r && (raw === '' || !Number.isFinite(Number(raw)))) { $('#shoot-error').textContent = 'Bitte gib eine Zahl an.'; return; }
    const cardText = card ? $('#shoot-card').value.replace(/\s+/g, ' ').trim() : '';
    addToQueue([file], taskId, { comment: $('#shoot-comment').value.trim(), value: r ? Number(raw) : null, person, challenge: challenge ? { id: challenge.id, text: challenge.text, points: challenge.points } : null, card: card ? cardText : null });
    d.close();
    renderHand(); renderPersons(); renderRecords(); renderChallenge();
  };
}

const taskInput = document.createElement('input');
taskInput.type = 'file'; taskInput.accept = 'image/*'; taskInput.hidden = true;
document.body.append(taskInput);
taskInput.addEventListener('change', () => {
  const f = taskInput.files?.[0]; const id = Number(taskInput.dataset.task); const pk = taskInput.dataset.person; const cid = Number(taskInput.dataset.challenge);
  const isCard = taskInput.dataset.card === '1';
  taskInput.value = ''; delete taskInput.dataset.person; delete taskInput.dataset.challenge; delete taskInput.dataset.card;
  if (!f) return;
  if (isCard) { openShootDialog(f, null, null, null, true); return; }
  const person = pk ? (state.persons ?? []).find((x) => x.key === pk) : null;
  if (cid && state.challenge?.id === cid) openShootDialog(f, null, null, state.challenge);
  else if (person) openShootDialog(f, null, person);
  else if (id) openShootDialog(f, id);
});
$('#card-btn').addEventListener('click', () => {
  delete taskInput.dataset.task; delete taskInput.dataset.person; delete taskInput.dataset.challenge;
  taskInput.dataset.card = '1'; taskInput.click();
});
$('#hand').addEventListener('click', async (e) => {
  const card = e.target.closest('.task'); if (!card) return;
  const id = Number(card.dataset.id);
  if (e.target.closest('.shoot')) { delete taskInput.dataset.person; delete taskInput.dataset.challenge; delete taskInput.dataset.card; taskInput.dataset.task = String(id); taskInput.click(); }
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

const isVideoFile = (f) => f.type ? f.type.startsWith('video/') : /\.(mp4|mov|m4v|webm|3gp|mkv|avi)$/i.test(f.name);
/** „1 Foto“, „3 Videos“, „5 Fotos & Videos“ */
const countLabel = (n, videos) => `${n} ${!videos ? (n === 1 ? 'Foto' : 'Fotos') : videos >= n ? (n === 1 ? 'Video' : 'Videos') : 'Fotos & Videos'}`;
const clock = (s) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;

function addToQueue(files, taskId = null, extra = {}) {
  if (state.settings.uploadsClosed) { toast('Das Hochladen ist beendet'); return; }
  for (const file of files) {
    if (isVideoFile(file)) {
      // Videos gibt es nur beim Teilen, Aufgaben sind Foto-Aufgaben
      if (!state.settings.videosOn || taskId || extra.person || extra.challenge || extra.card != null) { toast(state.settings.videosOn ? 'Für Aufgaben bitte ein Foto' : 'Videos sind bei dieser Feier nicht freigeschaltet'); continue; }
      queue.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, file, video: true, blob: null, taskId: null, person: null, challenge: null, card: null, status: 'wait', progress: 0, error: null, thumb: URL.createObjectURL(file) });
      batchTotal++;
      continue;
    }
    if (file.type && !file.type.startsWith('image/') && !/\.(heic|heif|jpe?g|png|webp)$/i.test(file.name)) continue;
    const item = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, file, blob: null, taskId, person: extra.person ?? null, challenge: extra.challenge ?? null, card: extra.card ?? null, comment: extra.comment || null, value: extra.value ?? null, hash: null, taken: file.lastModified || null, status: 'wait', progress: 0, error: null, thumb: URL.createObjectURL(file) };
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
    // Fotos zuerst, und höchstens ein Video gleichzeitig – sonst warten Fotos hinter großen Videos
    const next = queue.find((q) => q.status === 'wait' && !q.video)
      ?? (queue.some((q) => q.video && ['prep', 'up', 'work'].includes(q.status)) ? null : queue.find((q) => q.status === 'wait'));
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
/** EXIF-Block (APP1) eines JPEG – damit Aufnahmedatum, Kamera und ggf. Ort das Verkleinern überstehen.
 *  Der Server schreibt daraus nur die erlaubten Felder neu (Datum/Kamera immer, Ort nur im Umkreis der Location). */
async function jpegExif(file) {
  try {
    const b = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
    if (b[0] !== 0xff || b[1] !== 0xd8) return null;
    let i = 2;
    while (i + 4 < b.length && b[i] === 0xff) {
      const marker = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
      if (marker === 0xda || marker === 0xd9) break;                                   // Bilddaten beginnen
      if (marker === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66) return b.slice(i, i + 2 + len); // „Exif“
      i += 2 + len;
    }
  } catch { /* egal */ }
  return null;
}
/** Verkleinert auf die eingestellte Kantenlänge; kleine JPEGs gehen unverändert raus. Beim Verkleinern wird der
 *  EXIF-Block des Originals übernommen (das Bild ist dann schon gedreht → X-Oriented). */
async function prepare(file, maxEdge, keepExif = true, maxBytes = 15e6) {
  let src, w, h;
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); w = src.width; h = src.height; }
  catch { src = await loadImageEl(file); w = src.naturalWidth; h = src.naturalHeight; }
  if (file.type === 'image/jpeg' && Math.max(w, h) <= maxEdge && file.size <= maxBytes) { src.close?.(); return file; }
  const s = Math.min(1, maxEdge / Math.max(w, h));
  const cw = Math.round(w * s), ch = Math.round(h * s);
  const c = document.createElement('canvas'); c.width = cw; c.height = ch;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch); ctx.drawImage(src, 0, 0, cw, ch);
  src.close?.();
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
  c.width = c.height = 0;
  if (!blob) throw new Error('Bild konnte nicht umgewandelt werden');
  const exif = keepExif && (file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name ?? '')) ? await jpegExif(file) : null;
  return exif ? new Blob([blob.slice(0, 2), exif, blob.slice(2)], { type: 'image/jpeg' }) : blob;   // nach SOI einfügen
}

function send(item) {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/upload');
    x.setRequestHeader('X-Party', '1');
    x.setRequestHeader('Content-Type', item.blob.type && item.blob.type.startsWith('image/') ? item.blob.type : 'image/jpeg');
    if (item.hash) x.setRequestHeader('X-Hash', item.hash);
    if (item.taken) x.setRequestHeader('X-Taken', String(item.taken));
    if (item.oriented) x.setRequestHeader('X-Oriented', '1');
    if (item.full) x.setRequestHeader('X-Full', '1');
    if (item.taskId) x.setRequestHeader('X-Task', String(item.taskId));
    else if (item.challenge) x.setRequestHeader('X-Challenge', String(item.challenge.id));
    else if (item.person) x.setRequestHeader('X-Person', encodeURIComponent(item.person.name));
    else if (item.card != null) { x.setRequestHeader('X-Kind', 'card'); if (item.card) x.setRequestHeader('X-Card', encodeURIComponent(item.card)); }
    if (item.comment) x.setRequestHeader('X-Comment', encodeURIComponent(item.comment));
    if (item.value !== null && item.value !== undefined) x.setRequestHeader('X-Value', String(item.value));
    x.timeout = 15 * 60 * 1000;
    x.upload.onprogress = (e) => { if (e.lengthComputable) { item.progress = e.loaded / e.total; renderQueueItem(item); updatePill(); } };
    x.onload = () => { let d = null; try { d = JSON.parse(x.responseText); } catch { /* leer */ } resolve({ status: x.status, data: d }); };
    x.onerror = x.ontimeout = () => resolve({ status: 0, data: null });
    x.send(item.blob);
  });
}

/* Videos gehen in Teilen hoch: Nach einem Funkloch (oder Neuladen und erneutem Auswählen) geht es dort weiter, wo es aufgehört hat. */
const PART = 8 * 1024 * 1024;
/** Fingerabdruck aus Größe, Anfang und Ende – das ganze Video passt am Handy nicht in den Speicher. */
const videoHash = (f) => sha256(new Blob([String(f.size), f.slice(0, 1 << 20), f.slice(Math.max(0, f.size - (1 << 20)))]));
function xhr(method, url, body, type, onProgress) {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    x.setRequestHeader('X-Party', '1');
    x.setRequestHeader('Content-Type', type);
    x.timeout = 15 * 60 * 1000;
    if (onProgress) x.upload.onprogress = (e) => onProgress(e.loaded);
    x.onload = () => { let d = null; try { d = JSON.parse(x.responseText); } catch { /* leer */ } resolve({ status: x.status, data: d }); };
    x.onerror = x.ontimeout = () => resolve({ status: 0, data: null });
    x.send(body);
  });
}
async function sendVideo(item) {
  const f = item.file, ok = (r) => r.status === 200 || r.status === 201;
  let r = await xhr('POST', '/api/video', JSON.stringify({ size: f.size, hash: item.hash }), 'application/json');
  if (!ok(r) || r.data.duplicate) return r;
  const id = r.data.id; let pos = r.data.offset;
  item.status = 'up';
  const show = (n) => { item.progress = Math.min(1, n / f.size); renderQueueItem(item); updatePill(); };
  show(pos);
  while (pos < f.size) {
    r = await xhr('PUT', `/api/video/${id}?offset=${pos}`, f.slice(pos, pos + PART), 'application/octet-stream', (n) => show(pos + n));
    if (!ok(r)) return r;
    pos = r.data.offset; item.tries = 0;
  }
  item.status = 'work'; renderQueueItem(item); updatePill();
  return xhr('POST', `/api/video/${id}/finish`, '{}', 'application/json');
}

async function run(item) {
  if (item.video) {
    item.status = 'prep'; renderQueueItem(item);
    try { item.hash ??= await videoHash(item.file); } catch { return fail(item, 'Video nicht lesbar'); }
    return finishRun(item, await sendVideo(item));
  }
  try {
    if (!item.blob) {
      item.status = 'prep'; renderQueueItem(item);
      item.hash = await sha256(item.file);
      // Teilen: volle Qualität (JPEG geht unverändert raus). Aufgaben: verkleinert, damit es schnell geht.
      item.full = isGame(item) ? state.settings.tasksFull === true : state.settings.shareFull !== false;
      item.blob = item.full ? await prepare(item.file, FULL_EDGE, true, 38e6) : await prepare(item.file, state.settings.maxEdge || 3000);
      item.oriented = item.blob !== item.file;
      if (isGame(item)) await idb.put({ id: item.id, blob: item.blob, taskId: item.taskId, person: item.person, challenge: item.challenge, card: item.card, oriented: item.oriented, hash: item.hash, taken: item.taken, comment: item.comment, value: item.value });
    }
  } catch (e) { return fail(item, e.message || 'Bild nicht lesbar'); }
  item.status = 'up'; item.progress = 0; renderQueueItem(item);
  return finishRun(item, await send(item));
}
function finishRun(item, r) {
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
  else if (data?.pending) toast(`Danke! Dein ${item.video ? 'Video' : 'Foto'} erscheint, sobald es freigegeben ist.`);
  if (item.taskId) {
    const t = state.hand.find((h) => h.id === item.taskId);
    const card = $(`.task[data-id="${item.taskId}"]`);
    if (card && !data?.notice) card.classList.add('done-anim');
    if (t && !data?.notice) toast(`Geschafft! +${t.points} ${t.points === 1 ? 'Punkt' : 'Punkte'} 🎉`);
    setTimeout(loadHand, card ? 550 : 0);
  } else if (item.challenge) {
    if (!data?.notice && !data?.pending) toast(`⚡ Dabei! +${item.challenge.points} Bonuspunkte (einmal je Challenge)`);
    setTimeout(loadHand, 300);
  } else if (item.card != null) {
    const pts = state.settings.cardPoints ?? 1;
    if (!data?.notice && !data?.pending) toast(item.card ? `📇 Geschafft! +${pts} ${pts === 1 ? 'Punkt' : 'Punkte'} 🎉` : '📇 Hochgeladen! Punkte gibt es, wenn du die Aufgabe dazuschreibst (mind. 4 Wörter).');
    setTimeout(loadHand, 300);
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
  if (isGame(item)) { renderHand(); renderPersons(); renderRecords(); renderChallenge(); }
}

const STATE_TEXT = { wait: 'wartet', prep: 'bereitet vor', up: 'lädt …', work: 'wird verarbeitet', retry: 'Netz? neuer Versuch', done: '✓', error: 'Fehler' };
function renderQueue() {
  const el = $('#queue-list');
  el.innerHTML = queue.filter((q) => !isGame(q)).slice().reverse().map((q) => `<div class="q-item" id="q-${q.id}">${q.video ? `<video src="${q.thumb}#t=0.1" muted playsinline preload="metadata"></video>` : `<img src="${q.thumb}" alt="" loading="lazy">`}<div class="q-bar"></div><div class="q-state"></div></div>`).join('');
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
  const current = open.find((q) => q.status === 'up' || q.status === 'work');
  const frac = (batchDone + (current?.progress ?? 0)) / batchTotal;
  pill.querySelector('.pill-fill').style.width = `${Math.min(100, frac * 100)}%`;
  const retry = open.some((q) => q.status === 'retry');
  pill.querySelector('.pill-text').textContent = open.length
    ? `${retry ? '📶 Warte auf Netz · ' : ''}${batchDone} von ${batchTotal} hochgeladen`
    : `✓ ${countLabel(batchTotal, queue.slice(-batchTotal).filter((q) => q.video).length)} hochgeladen`;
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
  $('#grid-end').textContent = g.end ? (g.photos.length ? countLabel(g.photos.length, g.photos.filter((p) => p.video).length) : 'Noch keine Fotos – mach das erste! 📸') : '';
}
const tile = (p, isNew = false) => `<button class="tile ${isNew ? 'new' : ''} ${sel.ids.has(p.id) ? 'picked' : ''}" data-id="${p.id}"><img src="/img/thumb/${p.file}.webp" alt="" loading="lazy">${p.pending ? '<span class="tile-badge">wartet auf Freigabe</span>' : p.source === 'box' ? '<span class="tile-badge">📸 Fotobox</span>' : ''}${p.video ? `<span class="tile-video">▶ ${clock(p.video.s)}</span>` : ''}</button>`;
function renderCounts(c) {
  for (const b of $$('.seg-btn')) {
    const n = c[b.dataset.filter];
    const small = b.querySelector('small');
    if (small) small.textContent = n ? String(n) : '';
    // Videos-Filter nur zeigen, wenn es Videos gibt
    if (b.dataset.filter === 'video') b.hidden = !n;
    // Fotobox-Filter nur zeigen, wenn es Fotobox-Bilder gibt
    if (b.dataset.filter === 'box') b.hidden = !n || !state.settings.boxVisible || state.settings.visibility === 'own';
  }
}
const matchesFilter = (p, f) => f === 'all' || (f === 'mine' && p.mine) || (f === 'video' && !!p.video) || (f === 'box' && p.source === 'box')
  || (f === 'bingo' && p.source !== 'box' && !!p.task) || (f === 'shared' && p.source !== 'box' && !p.task);
function addToGallery(p, mine = false) {
  const g = state.gallery;
  if (g.photos.some((x) => x.id === p.id)) return;
  if (mine) p = { ...p, mine: true };
  if (p.video) $('.seg-btn[data-filter="video"]').hidden = false;
  if (!matchesFilter(p, g.filter)) return;
  if (!g.photos.length && !g.end) return; // Galerie noch nicht geladen – kommt beim Öffnen sowieso
  g.photos.unshift(p);
  $('#grid').insertAdjacentHTML('afterbegin', tile(p, true));
  $('#grid-end').textContent = g.end ? countLabel(g.photos.length, g.photos.filter((x) => x.video).length) : '';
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
  if (sel.on) { togglePick(Number(t.dataset.id), t); return; }
  openLightbox(state.gallery.photos.findIndex((p) => p.id === Number(t.dataset.id)));
});

/* ---------- Großansicht ---------- */
const lb = $('#lightbox');
function openLightbox(i) {
  if (i < 0) return;
  state.lbIndex = i; const p = state.gallery.photos[i];
  lb.hidden = false; document.body.style.overflow = 'hidden';
  showMedia(p);
  $('.lb-guest').textContent = p.guest;
  $('.lb-time').textContent = timeAgo(p.at);
  $('.lb-task').textContent = p.task ? `${p.record ? '🏆' : '🎯'} ${p.task}${p.record && p.value !== null ? ` · ${fmtVal(p.value, p.unit)}` : ''}` : p.person ? `👥 Foto mit ${p.person}` : p.challenge ? `⚡ ${p.challenge}` : p.card != null ? `📇 ${p.card || 'Fotoaufgabe'}` : '';
  $('.lb-comment').textContent = p.comment ?? '';
  $('.lb-edit').hidden = !p.mine;
  $('.lb-edit span').textContent = p.comment ? 'Kommentar' : 'Kommentieren';
  const dl = $('.lb-dl');
  dl.hidden = !(state.settings.guestDownload || p.mine);
  dl.href = originalUrl(p) + '?dl=1';
  dl.dataset.id = p.id;
  $('.lb-del').hidden = !p.mine;
  // Nachbarn vorladen
  for (const j of [i - 1, i + 1]) { const n = state.gallery.photos[j]; if (n) new Image().src = `/img/preview/${n.file}.webp`; }
  if (i >= state.gallery.photos.length - 5) loadGallery();
}
const originalUrl = (p) => p.video ? `/vid/${p.file}.mp4` : `/img/full/${p.file}.jpg`;
const lbVideo = $('.lb-video');
function showMedia(p) {
  lb.classList.toggle('is-video', !!p?.video);
  $('.lb-img').hidden = !!p?.video; lbVideo.hidden = !p?.video;
  $('.lb-img').src = p && !p.video ? `/img/preview/${p.file}.webp` : '';
  // Läuft das Video schon, bleibt es unberührt (z. B. wenn nur der Kommentar neu ist)
  if (p?.video && lbVideo.dataset.file === p.file && !lbVideo.error) return;
  $('.lb-video-note').hidden = true;
  lbVideo.pause(); lbVideo.removeAttribute('src'); lbVideo.dataset.file = p?.video ? p.file : '';
  if (p?.video) { lbVideo.poster = `/img/preview/${p.file}.webp`; lbVideo.src = `/vid/${p.file}.mp4?v=${p.video.v}`; }
  lbVideo.load();
}
lbVideo.addEventListener('error', () => {
  const p = state.gallery.photos[state.lbIndex];
  if (!lbVideo.dataset.file || !p?.video) return;
  $('.lb-video-note').textContent = p.video.v ? 'Dieses Video lässt sich hier nicht abspielen – lade es herunter.' : 'Dieses Video wird noch für alle Geräte umgewandelt – gleich geht es hier.';
  $('.lb-video-note').hidden = false;
});
function closeLightbox() { lb.hidden = true; document.body.style.overflow = ''; showMedia(null); }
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
lb.addEventListener('touchstart', (e) => { touchX = e.target === lbVideo ? null : e.touches[0].clientX; }, { passive: true });
lb.addEventListener('touchend', (e) => {
  if (touchX === null) return;
  const dx = e.changedTouches[0].clientX - touchX; touchX = null;
  if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
});
$('.lb-edit').addEventListener('click', () => {
  const p = state.gallery.photos[state.lbIndex]; if (!p) return;
  ask(p.video ? 'Kommentar zum Video' : 'Kommentar zum Foto', p.comment ?? '', 'z. B. „Der beste Moment des Abends!“', async (comment) => {
    const r = await api(`/api/photos/${p.id}`, { method: 'PATCH', json: { comment } });
    Object.assign(p, r.photo);
    openLightbox(state.lbIndex);
  });
});
$('.lb-del').addEventListener('click', async () => {
  const p = state.gallery.photos[state.lbIndex];
  if (!p || !confirm(`Dieses ${p.video ? 'Video' : 'Foto'} wirklich löschen?`)) return;
  try { await api(`/api/photos/${p.id}`, { method: 'DELETE' }); removeFromGallery(p.id); closeLightbox(); toast('Gelöscht'); loadHand(); }
  catch (e) { toast(e.message); }
});

/* ================================================================ Rangliste */
let rankView = 'people';
async function loadRanking() {
  try {
    const r = await api('/api/leaderboard');
    $('#ranking').innerHTML = r.leaderboard.length
      ? r.leaderboard.map((x) => `<li class="${x.id === state.me.id ? 'me' : ''}"><span class="r-name"><span class="avatar sm ${x.avatar ? 'has-img' : ''}">${avatarInner(x.name, x.avatar)}</span>${esc(x.name)}</span><span class="muted small">${x.tasks} ✓</span><span class="r-pts">${x.points}</span></li>`).join('')
      : '<p class="empty">Noch hat niemand Punkte. Sei die oder der Erste!</p>';
    $('#team-ranking').innerHTML = (r.teams ?? []).map((t) => `<li class="${t.team === state.me.team ? 'me' : ''}"><span class="r-name">${esc(t.team)}</span><span class="muted small">${t.members} ${t.members === 1 ? 'Gast' : 'Gäste'}</span><span class="r-pts">${t.points}</span></li>`).join('')
      || '<p class="empty">Noch hat niemand einen Tisch gewählt.</p>';
    $('#ranking').hidden = rankView !== 'people'; $('#team-ranking').hidden = rankView !== 'teams';
  } catch (e) { toast(e.message); }
}
$('#rank-seg').addEventListener('click', (e) => {
  const b = e.target.closest('.seg-btn'); if (!b) return;
  rankView = b.dataset.r;
  for (const x of $$('#rank-seg .seg-btn')) x.classList.toggle('active', x === b);
  $('#ranking').hidden = rankView !== 'people'; $('#team-ranking').hidden = rankView !== 'teams';
});

/* ================================================================ Live-Updates */
function connectStream() {
  const es = new EventSource('/api/stream');
  es.addEventListener('photo', (e) => { const p = JSON.parse(e.data); if (state.settings.visibility === 'all') addToGallery({ ...p, mine: p.guest_id === state.me.id }); });
  es.addEventListener('removed', (e) => removeFromGallery(JSON.parse(e.data).id));
  es.addEventListener('updated', (e) => {
    const u = JSON.parse(e.data); const i = state.gallery.photos.findIndex((x) => x.id === u.id);
    if (i < 0) return;
    Object.assign(state.gallery.photos[i], { comment: u.comment, value: u.value, unit: u.unit, record: u.record, task: u.task, video: u.video });
    if (!lb.hidden && state.lbIndex === i) openLightbox(i);
  });
  es.addEventListener('tasks', refreshHandSoon);
  es.addEventListener('persons', refreshHandSoon);
  es.addEventListener('challenge', async () => { const before = state.challenge?.id; await loadHand(); if (state.challenge && state.challenge.id !== before) toast('⚡ Neue Blitz-Challenge!', 4000); });
  es.addEventListener('leaderboard', () => { if (state.tab === 'ranking') loadRanking(); });
  es.addEventListener('greeting', () => {});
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
    state.me = { ...state.me, ...r.guest }; localStorage.setItem('party-name', r.guest.name);
    renderMe();
    toast('Name geändert');
  });
});
$('#logout-btn').addEventListener('click', async () => {
  if (!confirm('Abmelden? Deine Fotos bleiben erhalten, aber deine Punkte hängen an dieser Anmeldung.')) return;
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  location.href = '/';
});

/* ---------- Selfie (optional, beim Anmelden oder über das Menü) ---------- */
function openSelfie() {
  $('#menu').open && $('#menu').close();
  $('#selfie-title').textContent = state.me.avatar ? 'Dein Selfie' : 'Magst du ein Selfie machen?';
  $('#selfie-take').textContent = state.me.avatar ? 'Neues Selfie' : 'Selfie machen';
  $('#selfie-del').hidden = !state.me.avatar;
  $('#selfie-later').textContent = state.me.avatar ? 'Fertig' : 'Jetzt nicht';
  $('#selfie-error').textContent = '';
  renderMe();
  $('#selfie-dlg').showModal();
}
$('#selfie-btn').addEventListener('click', openSelfie);
$('#selfie-input').addEventListener('change', async () => {
  const f = $('#selfie-input').files?.[0]; $('#selfie-input').value = '';
  if (!f) return;
  $('#selfie-error').textContent = '';
  $('#selfie-dlg').classList.add('busy');
  try {
    const blob = await prepare(f, 1200, false);
    const r = await api('/api/me/avatar', { method: 'POST', body: blob, headers: { 'Content-Type': blob.type || 'image/jpeg' } });
    state.me.avatar = r.avatar; renderMe();
    toast('Selfie gespeichert 📸');
    $('#selfie-dlg').close();
  } catch (e) { $('#selfie-error').textContent = e.message || 'Das hat nicht geklappt'; }
  finally { $('#selfie-dlg').classList.remove('busy'); }
});
$('#selfie-del').addEventListener('click', async () => {
  await api('/api/me/avatar', { method: 'DELETE' }).catch(() => {});
  state.me.avatar = null; renderMe(); $('#selfie-dlg').close(); toast('Selfie entfernt');
});

/* ---------- Tisch ---------- */
// Jeder Tisch als eigene Zeile: ein Tipp wählt und speichert (das native Auswahlfeld war am iPhone im Dialog unzuverlässig)
$('#team-btn').addEventListener('click', () => {
  $('#menu').close();
  const rows = [...state.settings.tables.map((t) => [t, t]), ['', 'Kein Tisch']];
  $('#team-list').innerHTML = rows.map(([v, l]) => `<button type="button" class="list-row ${v === (state.me.team ?? '') ? 'current' : ''}" data-team="${esc(v)}"><span>${esc(l)}</span>${v === (state.me.team ?? '') ? `<span class="row-hint">${icon('check')}</span>` : ''}</button>`).join('');
  $('#team-dlg').showModal();
});
$('#team-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-team]'); if (!b) return;
  const r = await api('/api/me', { method: 'POST', json: { team: b.dataset.team || null } }).catch((er) => toast(er.message));
  if (!r) return;
  state.me = { ...state.me, ...r.guest }; renderMe(); $('#team-dlg').close();
  toast(r.guest.team ? `Tisch: ${r.guest.team}` : 'Kein Tisch gewählt');
  if (state.tab === 'ranking') loadRanking();
});

/* ---------- Grüße ---------- */
let greetFile = null;
async function openGreeting() {
  $('#menu').open && $('#menu').close();
  $('#greet-title').textContent = `Gruß an ${state.settings.greetingsTo}`;
  $('#greet-error').textContent = '';
  $('#greet-dlg').showModal();
  try {
    const r = await api('/api/greetings');
    $('#greet-mine').innerHTML = r.greetings.length ? `<p class="list-label">Deine Grüße</p>${r.greetings.map((g) => `<div class="greet-mine">${g.file ? `<img src="/img/thumb/${g.file}.webp" alt="">` : ''}<p>${esc(g.text).replace(/\n/g, '<br>')}${g.approved ? '' : ' <span class="badge">wartet auf Freigabe</span>'}</p></div>`).join('')}` : '';
  } catch { /* egal */ }
}
function setGreetFile(f) {
  greetFile = f;
  const img = $('#greet-preview');
  if (img.src) URL.revokeObjectURL(img.src);
  img.hidden = !f; img.src = f ? URL.createObjectURL(f) : '';
  $('#greet-file-del').hidden = !f;
  $('#greet-file-label').textContent = f ? 'Anderes Foto' : 'Foto dazu (optional)';
}
$('#greet-btn').addEventListener('click', openGreeting);
$('#greet-menu').addEventListener('click', openGreeting);
$('#greet-file').addEventListener('change', () => { setGreetFile($('#greet-file').files?.[0] ?? null); $('#greet-file').value = ''; });
$('#greet-file-del').addEventListener('click', () => setGreetFile(null));
$('#greet-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#greet-send'); btn.disabled = true; $('#greet-error').textContent = '';
  try {
    let photoId = null;
    if (greetFile) {
      const blob = await prepare(greetFile, state.settings.maxEdge || 3000);
      const item = { blob, oriented: blob !== greetFile, hash: await sha256(greetFile), taken: greetFile.lastModified || null, progress: 0 };
      const up = await send(item);
      if (!(up.status === 200 || up.status === 201)) throw new Error(up.data?.error ?? 'Foto-Upload fehlgeschlagen');
      photoId = up.data.id;
      if (up.data.photo && !up.data.duplicate) addToGallery(up.data.photo, true);
    }
    const r = await api('/api/greetings', { method: 'POST', json: { text: $('#greet-text').value, photoId } });
    $('#greet-text').value = ''; setGreetFile(null);
    $('#greet-dlg').close();
    toast(r.approved ? 'Danke für deinen Gruß 💌' : 'Danke! Dein Gruß erscheint nach der Freigabe.');
  } catch (er) { $('#greet-error').textContent = er.message; }
  finally { btn.disabled = false; }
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


/* ================================================================ Als App auf den Home-Bildschirm
 * Android/Chrome: echtes Installieren über „beforeinstallprompt“. iPhone/iPad: Apple erlaubt das nur von Hand –
 * dort zeigen wir die drei Schritte. Angeboten wird einmal je Gerät; wer „Jetzt nicht“ wählt, findet es im Profil. */
let installEvt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; refreshInstallRow(); });
addEventListener('appinstalled', () => { installEvt = null; localStorage.setItem('pp-installed', '1'); refreshInstallRow(); toast('Gespeichert – du findest die Feier jetzt auf deinem Home-Bildschirm 🎉', 5000); });
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function installPlatform() {
  const dbg = localStorage.getItem('pp-install-debug'); if (dbg) return dbg;
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) return /FBAN|FBAV|Instagram|Line\//.test(ua) ? 'ios-inapp' : 'ios';
  if (installEvt) return 'prompt';
  if (/Android/.test(ua)) return /SamsungBrowser/.test(ua) ? 'samsung' : 'android';
  return 'desktop';
}
function refreshInstallRow() {
  $('#install-btn').hidden = isStandalone() || localStorage.getItem('pp-installed') === '1' || !state.me;
}
function openInstall() {
  const p = installPlatform();
  const share = `<svg class="i" aria-hidden="true"><use href="/shared/icons.svg#i-share"/></svg>`;
  const steps = {
    ios: `<ol class="install-steps"><li>Tippe auf ${share} <b>Teilen</b> (unten in Safari, in anderen Browsern oben)</li><li>Wähle <b>„Zum Home-Bildschirm“</b> – evtl. etwas nach unten scrollen</li><li>Tippe oben rechts auf <b>„Hinzufügen“</b></li></ol>`,
    'ios-inapp': `<ol class="install-steps"><li>Öffne die Seite zuerst in <b>Safari</b> (Menü ••• → „In Safari öffnen“)</li><li>Dort auf ${share} <b>Teilen</b> → <b>„Zum Home-Bildschirm“</b></li></ol>`,
    android: `<ol class="install-steps"><li>Tippe oben rechts auf das Menü <b>⋮</b></li><li>Wähle <b>„App installieren“</b> oder <b>„Zum Startbildschirm hinzufügen“</b></li></ol>`,
    samsung: `<ol class="install-steps"><li>Tippe unten auf das Menü <b>≡</b></li><li>Wähle <b>„Seite hinzufügen zu“</b> → <b>„Startbildschirm“</b></li></ol>`,
    desktop: `<p class="small muted">Am Handy geht das am einfachsten. Im Browser am Computer: im Menü „Installieren“ oder ein Lesezeichen setzen.</p>`,
    prompt: '',
  };
  $('#install-body').innerHTML = steps[p] ?? steps.android;
  $('#install-go').hidden = p !== 'prompt';
  $('#install-dlg').showModal();
}
$('#install-go').addEventListener('click', async () => {
  if (!installEvt) return;
  installEvt.prompt();
  const r = await installEvt.userChoice.catch(() => null);
  installEvt = null; $('#install-dlg').close();
  if (r?.outcome === 'accepted') localStorage.setItem('pp-installed', '1');
  refreshInstallRow();
});
$('#install-btn').addEventListener('click', () => { $('#menu').close(); openInstall(); });
/** Einmaliges Angebot nach der Anmeldung – nie gleichzeitig mit einem anderen Dialog (z. B. dem Selfie). */
function setupInstall() {
  const title = document.querySelector('meta[name="apple-mobile-web-app-title"]');
  if (title && state.event?.title) title.content = state.event.title.slice(0, 24);
  // Manifest nach der Anmeldung neu laden, damit die gespeicherte App angemeldet startet
  const man = document.querySelector('link[rel="manifest"]');
  if (man && state.me) man.href = `/manifest.webmanifest?g=${state.me.id}`;
  refreshInstallRow();
  if (isStandalone() || localStorage.getItem('pp-install-offered') || localStorage.getItem('pp-installed') === '1') return;
  let tries = 0;
  const offer = () => {
    if (isStandalone() || localStorage.getItem('pp-install-offered')) return;
    if (document.querySelector('dialog[open]') || document.hidden) { if (tries++ < 40) setTimeout(offer, 4000); return; }
    localStorage.setItem('pp-install-offered', '1');
    openInstall();
  };
  setTimeout(offer, state.justLoggedIn ? 12000 : 4000);
}


/* ================================================================ Auswählen und sichern
 * Handy: über das Teilen-Menü direkt in die Foto-App („Bilder sichern“ auf dem iPhone, Google Fotos / Galerie auf
 * Android) – in Portionen zu 20, weil Handys bei sehr vielen Fotos auf einmal abbrechen. Jede Portion braucht einen
 * Tipp, weil Browser das Teilen-Menü nur nach einem Tipp öffnen dürfen. Computer: ZIP. */
const sel = { on: false, ids: new Set(), all: null };   // all = Filter, wenn „Alle“ gewählt (dann ZIP ohne ID-Liste)
const CHUNK = 20;
const canShareFiles = () => { try { return !!navigator.canShare && navigator.canShare({ files: [new File([new Blob(['x'], { type: 'image/jpeg' })], 'x.jpg', { type: 'image/jpeg' })] }); } catch { return false; } };
const mobile = () => /Android|iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const mayPick = (p) => state.settings.guestDownload || p.mine;
function setSelecting(on) {
  sel.on = on; if (!on) { sel.ids.clear(); sel.all = null; }
  document.body.classList.toggle('selecting', on);
  $('#sel-bar').hidden = !on;
  $('#sel-toggle span').textContent = on ? 'Fertig' : 'Auswählen';
  for (const t of $$('#grid .tile')) t.classList.toggle('picked', sel.ids.has(Number(t.dataset.id)));
  renderSel();
}
function togglePick(id, t) {
  const p = state.gallery.photos.find((x) => x.id === id);
  if (p && !mayPick(p)) { toast('Bei dieser Feier kannst du nur deine eigenen Fotos herunterladen'); return; }
  sel.all = null;
  if (sel.ids.has(id)) sel.ids.delete(id); else sel.ids.add(id);
  t.classList.toggle('picked', sel.ids.has(id));
  renderSel();
}
function renderSel() {
  const n = sel.ids.size;
  $('#sel-count').textContent = n ? `${n} ${state.settings.videosOn ? '' : n === 1 ? 'Foto ' : 'Fotos '}ausgewählt` : state.settings.videosOn ? 'Tippe Fotos oder Videos an' : 'Tippe Fotos an';
  const share = mobile() && canShareFiles();
  $('#sel-save').disabled = !n;
  $('#sel-save span').textContent = share ? (n > CHUNK ? `${n} in die Fotos-App` : 'In die Fotos-App') : 'Herunterladen';
  $('#sel-save').hidden = !share && false;
  const zip = $('#sel-zip');
  zip.setAttribute('aria-disabled', String(!n));
  zip.href = n ? (sel.all ? `/api/zip?kind=${sel.all}` : `/api/zip?ids=${[...sel.ids].map((x) => x.toString(36)).join('.')}`) : '#';
  zip.hidden = !share ? true : false;   // am Computer macht „Herunterladen“ schon das ZIP
}
$('#sel-toggle').addEventListener('click', () => setSelecting(!sel.on));
$('#sel-done').addEventListener('click', () => setSelecting(false));
$('#sel-none').addEventListener('click', () => { sel.ids.clear(); sel.all = null; for (const t of $$('#grid .tile.picked')) t.classList.remove('picked'); renderSel(); });
$('#sel-all').addEventListener('click', async () => {
  try {
    const f = state.gallery.filter;
    const r = await api(`/api/downloadable?kind=${f}`);
    sel.ids = new Set(r.photos.map((p) => p.id)); sel.all = f;
    for (const t of $$('#grid .tile')) t.classList.toggle('picked', sel.ids.has(Number(t.dataset.id)));
    renderSel();
    if (!state.settings.guestDownload && f !== 'mine') toast('Ausgewählt sind deine eigenen Fotos – mehr erlaubt diese Feier nicht');
  } catch (e) { toast(e.message); }
});
$('#sel-save').addEventListener('click', () => {
  const ids = [...sel.ids];
  if (!(mobile() && canShareFiles())) { location.href = $('#sel-zip').href; return; }
  startSave(ids);
});

/* Portionen: laden → Knopf „20 Fotos sichern“ (Tipp öffnet das Teilen-Menü) → nächste Portion */
let saveRun = null;
async function startSave(ids) {
  const r = await api(`/api/downloadable?kind=all&ids=${ids.map((x) => x.toString(36)).join('.')}`).catch((e) => { toast(e.message); return null; });
  if (!r?.photos.length) return;
  const list = r.photos.slice().reverse();   // älteste zuerst – so landen sie in der richtigen Reihenfolge
  saveRun = { list, pos: 0, files: null, cancelled: false };
  $('#save-dlg').showModal();
  prepareChunk();
}
/** Nächste Portion: höchstens 20 Dateien; Videos zusammen bis 200 MB, damit das Handy nicht abstürzt (ein größeres kommt allein). */
function nextPart(run) {
  const part = []; let video = 0;
  for (const p of run.list.slice(run.pos, run.pos + CHUNK)) {
    if (p.video) { video += p.bytes; if (part.length && video > 200e6) break; }
    part.push(p);
  }
  return part;
}
async function prepareChunk() {
  const run = saveRun; if (!run) return;
  const part = run.part = nextPart(run);
  const vids = (l) => l.filter((p) => p.video).length;
  const total = run.list.length, from = run.pos + 1, to = run.pos + part.length;
  $('#save-title').textContent = total > part.length ? `${vids(run.list) ? '' : 'Fotos '}${from}–${to} von ${total}` : `${countLabel(total, vids(run.list))} sichern`;
  $('#save-text').textContent = 'Wird vorbereitet …';
  $('#save-go').disabled = true; $('#save-go').textContent = 'Lädt …';
  const files = [];
  for (const [i, p] of part.entries()) {
    if (run.cancelled) return;
    try {
      const b = await fetch(p.video ? `/vid/${p.file}.mp4?dl=1` : `/img/full/${p.file}.jpg`, { credentials: 'same-origin' }).then((x) => { if (!x.ok) throw new Error(); return x.blob(); });
      files.push(new File([b], p.name, { type: p.video ? 'video/mp4' : 'image/jpeg', lastModified: Date.parse(p.at) || Date.now() }));
    } catch { /* einzelnes Foto überspringen */ }
    $('#save-bar').style.width = `${Math.round(((run.pos + i + 1) / total) * 100)}%`;
  }
  run.files = files;
  $('#save-text').textContent = /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform)
    ? 'Tippe auf den Knopf und im nächsten Fenster auf „Sichern“ – dann sind sie in deiner Fotos-App.'
    : 'Tippe auf den Knopf und wähle z. B. „Google Fotos“ oder „In Galerie speichern“.';
  $('#save-go').disabled = !files.length;
  $('#save-go').textContent = `${countLabel(files.length, files.filter((f) => f.type === 'video/mp4').length)} sichern`;
}
$('#save-go').addEventListener('click', async () => {
  const run = saveRun; if (!run?.files?.length) return;
  try { await navigator.share({ files: run.files }); }
  catch (e) { if (e.name === 'AbortError') return; toast('Teilen ging nicht – lade alles als ZIP'); location.href = `/api/zip?ids=${run.part.map((p) => p.id.toString(36)).join('.')}`; return; }
  run.pos += run.part.length; run.files = null;
  if (run.pos >= run.list.length) {
    $('#save-dlg').close(); saveRun = null;
    toast(`✓ ${countLabel(run.list.length, run.list.filter((p) => p.video).length)} gesichert`, 4000);
    setSelecting(false);
    return;
  }
  $('#save-go').textContent = 'Weiter …';
  prepareChunk();
});
const stopSave = () => { if (saveRun) saveRun.cancelled = true; saveRun = null; $('#save-dlg').close(); };
$('#save-cancel').addEventListener('click', stopSave);
$('#save-dlg').addEventListener('cancel', stopSave);

// Einzelnes Foto in der Großansicht: am Handy direkt über das Teilen-Menü in die Fotos-App
$('.lb-dl').addEventListener('click', async (e) => {
  if (!(mobile() && canShareFiles())) return;     // Computer: normaler Download (Dateiname mit Datum)
  e.preventDefault();
  const p = state.gallery.photos[state.lbIndex]; if (!p) return;
  if (p.video) { startSave([p.id]); return; }   // große Datei: erst laden, dann per Knopf sichern
  try {
    const r = await api(`/api/downloadable?kind=all&ids=${p.id.toString(36)}`);
    const it = r.photos[0]; if (!it) return;
    const b = await fetch(`/img/full/${it.file}.jpg`).then((x) => x.blob());
    await navigator.share({ files: [new File([b], it.name, { type: 'image/jpeg', lastModified: Date.parse(it.at) || Date.now() })] });
  } catch (er) { if (er.name !== 'AbortError') location.href = e.currentTarget?.href ?? `/img/full/${p.file}.jpg?dl=1`; }
});
