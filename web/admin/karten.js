// Tischkarten (4× A6 auf A4) bzw. Aushang (A4) mit QR-Code inkl. Passwort.
import { $, api, applyTheme, esc } from '/shared/common.js';

const q = new URLSearchParams(location.search);
const id = Number(q.get('id'));
const poster = q.get('format') === 'poster';
const ev = await api(`/api/admin/events/${id}`);
applyTheme(ev.theme);
document.title = `${poster ? 'Aushang' : 'Tischkarten'} · ${ev.title}`;
const qr = await (await fetch(`/api/admin/events/${id}/qr.svg?pw=1`)).text();
const host = ev.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
if (poster) $('#pages').value = 1;

function card() {
  const pwOn = $('#pw-on').checked;
  return `<div class="kcard">
    <h1>${esc(ev.title)}</h1>
    <p class="sub">${esc([ev.subtitle, ev.date].filter(Boolean).join(' · '))}</p>
    <p class="head">${esc($('#headline').value)}</p>
    <div class="qr">${qr}</div>
    <p class="url">${esc(host)}</p>
    ${pwOn ? `<p class="pw">Passwort: <b>${esc(ev.password)}</b></p>` : ''}
    <p class="steps">📷 Code scannen · Namen eingeben<br>${ev.settings.bingoOn || ev.settings.recordsOn || ev.settings.personsOn ? '🎯 Foto-Aufgaben lösen · ' : ''}🖼️ Bilder teilen${ev.settings.greetingsOn ? ' · 💌 Gruß schreiben' : ''}</p>
  </div>`;
}
function render() {
  const n = Math.max(1, Math.min(30, Number($('#pages').value) || 1));
  const per = poster ? 1 : 4;
  $('#sheets').innerHTML = Array.from({ length: n }, () => `<div class="sheet ${poster ? 'poster' : 'cards'}">${Array.from({ length: per }, card).join('')}</div>`).join('');
}
for (const el of ['#pages', '#pw-on', '#headline']) $(el).addEventListener('input', render);
render();
$('#print').addEventListener('click', () => window.print());
