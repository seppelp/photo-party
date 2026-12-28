// Live-Diashow für Beamer/TV. Neue Fotos kommen per Server-Sent Events und werden sofort als Nächstes gezeigt.
import { $, $$, api, applyTheme, esc } from '/shared/common.js';

let settings = { slideshowSeconds: 7, leaderboard: true };
let photos = [];          // alle bekannten Fotos (neueste zuerst)
let order = [];           // Abspielreihenfolge (Indizes über IDs)
let fresh = [];           // neue Fotos, die zuerst drankommen
let current = null, paused = false, timer = null, front = 'a';
let greetings = [], freshGreetings = [], greetIdx = 0, slideNo = 0, greetTo = '';
let challenge = null, chTimer = null;

async function init() {
  const d = await api('/api/event');
  applyTheme(d.event.theme);
  if (!d.viewer) return askPassword(d.event);
  document.title = `Diashow · ${d.event.title}`;
  for (const el of $$('.ev-title')) el.textContent = d.event.title;
  for (const el of $$('.ev-sub')) el.textContent = [d.event.subtitle, d.event.date].filter(Boolean).join(' · ');
  $('#host').innerHTML = esc(location.host).replace(/\./g, '.<wbr>'); // Umbruch nur an Punkten
  $('#qr').innerHTML = await (await fetch('/api/qr.svg', { headers: { 'X-Party': '1' } })).text();
  const pw = await api('/api/password').catch(() => null);
  $('#pw').textContent = pw?.password ?? '';
  if (localStorage.getItem('show-pw') === '0') $('#pw-line').hidden = true;
  if (localStorage.getItem('show-side') === '0') $('#side').classList.add('off');
  await refresh();
  connect();
  next();
  try { await navigator.wakeLock?.request('screen'); } catch { /* egal */ }
}

/* Ohne geheimen Diashow-Link: nur das Feier-Passwort, kein Name */
function askPassword(ev) {
  document.title = `Diashow · ${ev.title}`;
  const box = document.createElement('form');
  box.className = 'show-login';
  box.innerHTML = `<h1>${esc(ev.title)}</h1><p>Diashow starten – nur das Passwort der Feier eingeben.</p>
    <input type="password" id="show-pw" autocomplete="off" placeholder="Passwort" required>
    <button class="btn primary big">Diashow starten</button><p class="err" id="show-err"></p>`;
  document.body.append(box);
  $('#show-pw').focus();
  box.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/show-login', { method: 'POST', json: { password: $('#show-pw').value } }); location.reload(); }
    catch (er) { $('#show-err').textContent = er.message; }
  });
}

function renderCount() {
  const n = photos.length, v = photos.filter((p) => p.video).length;
  $('#count').textContent = `${n} ${!v ? (n === 1 ? 'Foto' : 'Fotos') : v === n ? (n === 1 ? 'Video' : 'Videos') : 'Fotos & Videos'}`;
}
async function refresh() {
  const r = await api('/api/slideshow');
  settings = r.settings;
  photos = r.photos;
  renderBoard(r.leaderboard);
  renderTeams(r.teams);
  $('#board-box').hidden = !settings.leaderboard || !(settings.bingoOn || settings.recordsOn || settings.personsOn || settings.challengesOn || settings.cardsOn);
  greetings = r.greetings ?? []; greetTo = settings.greetingsTo ?? '';
  setChallenge(r.challenge);
  renderCount();
  $('#waiting').hidden = photos.length > 0;
}
function renderBoard(list) {
  $('#board').innerHTML = (list ?? []).map((x) => `<li><span class="n">${esc(x.name)}</span><span class="p">${x.points}</span></li>`).join('') || '<li><span class="n">Noch keine Punkte</span></li>';
}

function renderTeams(list) {
  $('#team-box').hidden = !list?.length;
  $('#team-board').innerHTML = (list ?? []).map((x) => `<li><span class="n">${esc(x.team)}</span><span class="p">${x.points}</span></li>`).join('');
}

/* Blitz-Challenge groß einblenden, mit Countdown und Zahl der Fotos */
function setChallenge(c) {
  challenge = c; clearInterval(chTimer);
  $('#ch-overlay').hidden = !c;
  if (!c) return;
  $('#ch-o-text').textContent = c.text;
  const count = () => photos.filter((p) => p.challenge === c.text).length;
  const tick = () => {
    const s = Math.max(0, Math.round((Date.parse(c.endsAt) - Date.now()) / 1000));
    $('#ch-o-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    const n = count(); $('#ch-o-count').textContent = `${n} ${n === 1 ? 'Foto' : 'Fotos'}`;
    $('#ch-overlay').classList.toggle('urgent', s <= 60);
    if (!s) { clearInterval(chTimer); setTimeout(() => setChallenge(null), 4000); }
  };
  tick(); chTimer = setInterval(tick, 1000);
}

/* Grüße zwischen den Fotos: neue sofort, sonst etwa jedes sechste Bild */
function nextGreeting() {
  if (freshGreetings.length) return freshGreetings.shift();
  if (!greetings.length) return null;
  return greetings[greetIdx++ % greetings.length];
}
/* Videos laufen stumm über ihrem Standbild, höchstens VIDEO_MAX Sekunden. Spielt eines nicht, bleibt das Standbild stehen. */
const VIDEO_MAX = 30;
const vid = $('.layer.v');
function stopVideo() { vid.classList.remove('on'); vid.pause(); if (vid.getAttribute('src')) { vid.removeAttribute('src'); vid.load(); } }
function startVideo(p) { vid.muted = true; vid.src = `/vid/${p.file}.mp4?v=${p.video.v}`; vid.play().catch(() => {}); }
vid.addEventListener('playing', () => { if (current?.video) vid.classList.add('on'); });
/** So lange steht der Eintrag: Fotos wie eingestellt, Videos bis zum Ende. */
const holdMs = (p) => Math.max(settings.slideshowSeconds || 7, p?.video ? Math.min(p.video.s + 1, VIDEO_MAX) : 0) * 1000;

function showGreeting(g) {
  stopVideo();
  $(`.layer.${front}`).classList.remove('on');
  $('.caption').hidden = true;
  const img = $('#greet-img');
  img.hidden = !g.file;
  if (g.file) img.src = `/img/preview/${g.file}.webp`;
  $('#greet-to').textContent = greetTo;
  $('#greet-text').textContent = `„${g.text}“`;
  $('#greet-by').textContent = `— ${g.guest}`;
  const card = $('#greet-card');
  card.hidden = false; card.classList.remove('in'); void card.offsetWidth; card.classList.add('in');
  $('#waiting').hidden = true;
}

function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

function pick() {
  while (fresh.length) { const id = fresh.shift(); const p = photos.find((x) => x.id === id); if (p) return { p, isNew: true }; }
  if (!photos.length) return null;
  if (!order.length) order = shuffle(photos.map((p) => p.id));
  while (order.length) { const id = order.shift(); const p = photos.find((x) => x.id === id); if (p && (photos.length < 2 || p.id !== current?.id)) return { p, isNew: false }; }
  return { p: photos[0], isNew: false };
}

function show(item) {
  if (!item) return;
  $('#greet-card').hidden = true;
  stopVideo();
  current = item.p;
  const back = front === 'a' ? 'b' : 'a';
  const img = $(`.layer.${back}`);
  img.onload = () => {
    img.classList.remove('kb'); void img.offsetWidth; img.classList.add('on'); img.classList.toggle('kb', !item.p.video);
    $(`.layer.${front}`).classList.remove('on');
    front = back;
    if (item.p.video && current?.id === item.p.id) startVideo(item.p);
    const cap = $('.caption'); cap.hidden = false;
    $('.cap-guest').textContent = item.p.source === 'box' ? '📸 Fotobox' : item.p.guest;
    const val = item.p.record && item.p.value !== null ? ` · ${String(Math.round(item.p.value * 100) / 100).replace('.', ',')}${item.p.unit ? ' ' + item.p.unit : ''}` : '';
    $('.cap-task').textContent = item.p.task ? `${item.p.record ? '🏆' : '🎯'} ${item.p.task}${val}` : item.p.person ? `👥 mit ${item.p.person}` : item.p.challenge ? `⚡ ${item.p.challenge}` : item.p.card != null ? `📇 ${item.p.card || 'Fotoaufgabe'}` : '';
    $('.cap-comment').textContent = item.p.comment ? `„${item.p.comment}“` : '';
    $('.cap-new').hidden = !item.isNew;
  };
  img.src = `/img/preview/${item.p.file}.webp`;
  $('#waiting').hidden = true;
}

function next() {
  clearTimeout(timer);
  let extra = 0;
  if (!paused) {
    slideNo++;
    const g = (freshGreetings.length || (greetings.length && slideNo % 6 === 0)) ? nextGreeting() : null;
    if (g) { showGreeting(g); extra = Math.min(8, Math.round(g.text.length / 40)) * 1000; }
    else { show(pick()); extra = holdMs(current) - holdMs(null); }
  }
  timer = setTimeout(next, (settings.slideshowSeconds || 7) * 1000 + extra);
}
function prev() {
  // einfache Rückwärts-Navigation über die Liste
  const i = photos.findIndex((p) => p.id === current?.id);
  if (i >= 0 && i < photos.length - 1) show({ p: photos[i + 1], isNew: false });
}

function connect() {
  const es = new EventSource('/api/stream');
  es.addEventListener('photo', (e) => {
    const p = JSON.parse(e.data);
    if (photos.some((x) => x.id === p.id)) return;
    photos.unshift(p); fresh.push(p.id);
    renderCount();
    if (photos.length === 1) next();
  });
  es.addEventListener('removed', (e) => {
    const id = JSON.parse(e.data).id;
    photos = photos.filter((p) => p.id !== id);
    if (current?.id === id) next();
  });
  es.addEventListener('updated', (e) => { const u = JSON.parse(e.data); const p = photos.find((x) => x.id === u.id); if (p) Object.assign(p, u); });
  es.addEventListener('leaderboard', async () => { const r = await api('/api/leaderboard').catch(() => null); if (r) { renderBoard(r.leaderboard.slice(0, 5)); renderTeams((r.teams ?? []).slice(0, 5)); } });
  es.addEventListener('challenge', () => refresh().catch(() => {}));
  es.addEventListener('greeting', (e) => { const g = JSON.parse(e.data); if (!greetings.some((x) => x.id === g.id)) { greetings.push(g); freshGreetings.push(g); } });
  es.addEventListener('greetings', () => refresh().catch(() => {}));
  es.addEventListener('event', () => location.reload());
}

// Bedienung
document.addEventListener('keydown', (e) => {
  if (e.key === ' ') { paused = !paused; document.body.classList.toggle('paused', paused); e.preventDefault(); }
  if (e.key === 'ArrowRight') { show(pick()); clearTimeout(timer); timer = setTimeout(next, holdMs(current)); }
  if (e.key === 'ArrowLeft') prev();
  if (e.key === 's' || e.key === 'S') { const off = $('#side').classList.toggle('off'); localStorage.setItem('show-side', off ? '0' : '1'); }
  if (e.key === 'p' || e.key === 'P') { const h = !$('#pw-line').hidden; $('#pw-line').hidden = h; localStorage.setItem('show-pw', h ? '0' : '1'); }
  if (e.key === 'f' || e.key === 'F') toggleFull();
});
document.querySelector('.stage').addEventListener('click', toggleFull);
function toggleFull() { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => {}); }
let idle;
document.addEventListener('mousemove', () => { document.body.classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => document.body.classList.add('idle'), 2500); });
idle = setTimeout(() => document.body.classList.add('idle'), 4000);
// Alle 10 Minuten komplett neu laden (Freigaben/Löschungen, die verpasst wurden)
setInterval(() => refresh().catch(() => {}), 10 * 60 * 1000);

init().catch((e) => { document.body.innerHTML = `<p style="padding:2rem">Diashow konnte nicht starten: ${esc(e.message)}</p>`; });
