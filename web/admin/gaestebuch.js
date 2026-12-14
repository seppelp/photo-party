// Druckbares Gästebuch: Titelseite plus alle Grüße (mit Foto), sortiert nach Zeit. Drucken bzw. „Als PDF sichern“ im Browser.
import { $, api, applyTheme, esc } from '/shared/common.js';

const id = Number(new URLSearchParams(location.search).get('id'));
const [ev, { greetings }] = await Promise.all([api(`/api/admin/events/${id}`), api(`/api/admin/events/${id}/greetings`)]);
applyTheme(ev.theme);
document.title = `Gästebuch · ${ev.title}`;
const fmt = (iso) => new Date(iso).toLocaleString('de-DE', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

function render() {
  const photos = $('#photos-on').checked, withHidden = $('#hidden-on').checked;
  const list = greetings.filter((g) => g.approved && (withHidden || !g.hidden)).sort((a, b) => a.at.localeCompare(b.at));
  $('#book').innerHTML = `
    <section class="cover">
      ${ev.cover_url ? `<img class="cover-img" src="${ev.cover_url}" alt="">` : ''}
      <p class="kicker">Gästebuch</p>
      <h1>${esc(ev.title)}</h1>
      <p class="sub">${esc([ev.subtitle, ev.date].filter(Boolean).join(' · '))}</p>
      <p class="count">${list.length} ${list.length === 1 ? 'Gruß' : 'Grüße'} an ${esc(ev.settings.greetingsTo)}</p>
    </section>
    <section class="entries">
      ${list.map((g) => `
        <article class="entry ${photos && g.file ? 'has-photo' : ''}">
          ${photos && g.file ? `<img src="/admin-img/${id}/preview/${g.file}.webp" alt="">` : ''}
          <blockquote>${esc(g.text).replace(/\n/g, '<br>')}</blockquote>
          <p class="by">— ${esc(g.guest)} <span>${fmt(g.at)}</span></p>
        </article>`).join('') || '<p class="empty">Noch keine Grüße.</p>'}
    </section>`;
}
for (const el of ['#photos-on', '#hidden-on']) $(el).addEventListener('change', render);
$('#print').addEventListener('click', () => window.print());
render();
