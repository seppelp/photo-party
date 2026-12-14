// Live-Diashow für Beamer/TV. Neue Fotos kommen per Server-Sent Events und werden sofort als Nächstes gezeigt.
import { $, $$, api, applyTheme, esc } from '/shared/common.js';

let settings = { slideshowSeconds: 7, leaderboard: true };
let photos = [];          // alle bekannten Fotos (neueste zuerst)
let order = [];           // Abspielreihenfolge (Indizes über IDs)
let fresh = [];           // neue Fotos, die zuerst drankommen
let current = null, paused = false, timer = null, front = 'a';

async function init() {
  const d = await api('/api/event');
  if (!d.guest) { location.href = '/?next=diashow'; return; }
  applyTheme(d.event.theme);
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

async function refresh() {
  const r = await api('/api/slideshow');
  settings = r.settings;
  photos = r.photos;
  renderBoard(r.leaderboard);
  $('#board-box').hidden = !settings.leaderboard;
  $('#count').textContent = `${photos.length} ${photos.length === 1 ? 'Foto' : 'Fotos'}`;
  $('#waiting').hidden = photos.length > 0;
}
function renderBoard(list) {
  $('#board').innerHTML = (list ?? []).map((x) => `<li><span class="n">${esc(x.name)}</span><span class="p">${x.points}</span></li>`).join('') || '<li><span class="n">Noch keine Punkte</span></li>';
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
  current = item.p;
  const back = front === 'a' ? 'b' : 'a';
  const img = $(`.layer.${back}`);
  img.onload = () => {
    img.classList.remove('kb'); void img.offsetWidth; img.classList.add('on', 'kb');
    $(`.layer.${front}`).classList.remove('on');
    front = back;
    const cap = $('.caption'); cap.hidden = false;
    $('.cap-guest').textContent = item.p.source === 'box' ? '📸 Fotobox' : item.p.guest;
    const val = item.p.record && item.p.value !== null ? ` · ${String(Math.round(item.p.value * 100) / 100).replace('.', ',')}${item.p.unit ? ' ' + item.p.unit : ''}` : '';
    $('.cap-task').textContent = item.p.task ? `${item.p.record ? '🏆' : '🎯'} ${item.p.task}${val}` : item.p.person ? `👥 mit ${item.p.person}` : '';
    $('.cap-comment').textContent = item.p.comment ? `„${item.p.comment}“` : '';
    $('.cap-new').hidden = !item.isNew;
  };
  img.src = `/img/preview/${item.p.file}.webp`;
  $('#waiting').hidden = true;
}

function next() {
  clearTimeout(timer);
  if (!paused) show(pick());
  timer = setTimeout(next, (settings.slideshowSeconds || 7) * 1000);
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
    $('#count').textContent = `${photos.length} Fotos`;
    if (photos.length === 1) next();
  });
  es.addEventListener('removed', (e) => {
    const id = JSON.parse(e.data).id;
    photos = photos.filter((p) => p.id !== id);
    if (current?.id === id) next();
  });
  es.addEventListener('updated', (e) => { const u = JSON.parse(e.data); const p = photos.find((x) => x.id === u.id); if (p) Object.assign(p, u); });
  es.addEventListener('leaderboard', async () => { const r = await api('/api/leaderboard').catch(() => null); if (r) renderBoard(r.leaderboard.slice(0, 5)); });
  es.addEventListener('event', () => location.reload());
}

// Bedienung
document.addEventListener('keydown', (e) => {
  if (e.key === ' ') { paused = !paused; document.body.classList.toggle('paused', paused); e.preventDefault(); }
  if (e.key === 'ArrowRight') { show(pick()); clearTimeout(timer); timer = setTimeout(next, settings.slideshowSeconds * 1000); }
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
