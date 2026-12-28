// Verwaltung: Feiern, Design, Einstellungen, Aufgaben, Moderation, Gäste, Bibliothek.
import { $, $$, api, esc, timeAgo, toast, wireDialogs, icon, deriveTheme } from '/shared/common.js';

const initial = (n) => [...String(n ?? '').trim()][0] ?? '?';
const copyBtn = (value, label = 'Kopieren') => `<button class="icon-btn copy" type="button" data-copy="${esc(value)}" aria-label="${label}" title="${label}">${icon('copy')}</button>`;
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]'); if (!b) return;
  try { await navigator.clipboard.writeText(b.dataset.copy); toast('Kopiert'); } catch { toast(b.dataset.copy); }
});

const S = { me: null, events: [], pools: [], current: null, tab: 'overview', photoFilter: 'all', photos: [], photosEnd: false, stream: null };
const main = $('#main');

const PRESETS = [
  { name: 'Creme', primary: '#7a5c4f', accent: '#c9a27e', bg: '#fbf7f2', text: '#2e2723' },
  { name: 'Salbei', primary: '#5f7a61', accent: '#c8b88a', bg: '#f6f5ef', text: '#263028' },
  { name: 'Altrosa', primary: '#a05a6a', accent: '#e3b5a4', bg: '#fdf6f4', text: '#3a2a2e' },
  { name: 'Nachtblau & Gold', primary: '#1f3a5f', accent: '#c9a54c', bg: '#f7f5ef', text: '#1b2432' },
  { name: 'Terrakotta', primary: '#b4573a', accent: '#e8b77d', bg: '#fbf4ec', text: '#33221b' },
  { name: 'Bunt', primary: '#d6336c', accent: '#f59f00', bg: '#fff9f2', text: '#2b1d2a' },
  { name: 'Schwarz & Gold', primary: '#222222', accent: '#b08d57', bg: '#fafafa', text: '#111111' },
];
const WORDS = ['sonnenblume', 'glueckspilz', 'tanzflaeche', 'sternschnuppe', 'konfetti', 'lieblingsmensch', 'hochzeitstorte', 'seifenblase', 'gluecksklee', 'luftballon', 'sommerwind', 'herzklopfen'];
const slugify = (s) => s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .replace(/&/g, '-').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
const fmtBytes = (b) => b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`;
/** Art einer Aufgabe: normal, nur einmal, Rekord (höchster/niedrigster Wert gewinnt). */
const KINDS = [['normal', 'Normal'], ['once', 'Nur einmal'], ['max', 'Rekord ↑ (höchster Wert)'], ['min', 'Rekord ↓ (niedrigster Wert)']];
const kindOf = (t) => (t.record === 'max' || t.record === 'min' ? t.record : t.once ? 'once' : 'normal');
const kindSelect = (cls, sel = 'normal') => `<select class="${cls}" name="kind" title="Art der Aufgabe">${KINDS.map(([k, l]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
const unitInput = (cls, val = '', hidden = true) => `<input class="${cls}" name="unit" type="text" maxlength="20" placeholder="Einheit, z. B. Jahre" value="${esc(val)}" ${hidden ? 'hidden' : ''}>`;
/** Auswahl der Punkte, die eine erledigte Aufgabe in der Rangliste bringt. */
const ptsOptions = (sel = 1, list = [1, 2, 3, 4, 5, 10]) => list.map((p) => `<option value="${p}" ${p === sel ? 'selected' : ''}>${p} ${p === 1 ? 'Punkt' : 'Punkte'}</option>`).join('');

/* ================================================================ Start */
async function init() {
  wireDialogs();
  const me = await api('/api/admin/me').catch(() => null);
  if (!me) { location.href = '/login.html'; return; }
  S.me = me;
  $('#me').textContent = me.user;
  $('#me-role').textContent = me.role === 'host' ? 'Gastgeber' : 'Verwaltung';
  $('#me-av').textContent = initial(me.user);
  // Gastgeber: nur die eigene Feier, keine Bibliothek, keine neuen Feiern
  $('#new-btn').hidden = me.role === 'host';
  $('#lib-btn').hidden = me.role === 'host';
  await loadEvents();
  const m = /^#ev-(\d+)(?:-(\w+))?$/.exec(location.hash);
  if (me.role === 'host') openEvent(me.eventId, m && Number(m[1]) === me.eventId ? m[2] : 'overview');
  else if (m) openEvent(Number(m[1]), m[2]);
  else if (location.hash === '#bibliothek') openLibrary();
}
async function loadEvents() {
  S.events = (await api('/api/admin/events')).events;
  $('#ev-list').innerHTML = S.events.map((e) => `<button class="ev-item ${e.archived ? 'archived' : ''} ${S.current?.id === e.id ? 'active' : ''}" data-id="${e.id}" style="--dot:${esc(e.theme?.primary ?? '')}">
      <b>${esc(e.title)}</b><small>${esc(e.date || e.slug)} · ${e.photo_count} Fotos · ${e.guest_count} Gäste${e.archived ? ' · archiviert' : ''}</small></button>`).join('')
    || '<p class="ev-empty">Noch keine Feier.</p>';
}
$('#ev-list').addEventListener('click', (e) => { const b = e.target.closest('.ev-item'); if (b) { closeNav(); openEvent(Number(b.dataset.id)); } });
$('#logout').addEventListener('click', async () => { await api('/api/admin/logout', { method: 'POST' }).catch(() => {}); location.href = '/login.html'; });
$('#lib-btn').addEventListener('click', () => { closeNav(); openLibrary(); });

/* Mobile Seitenleiste (Schublade) */
const closeNav = () => { document.body.classList.remove('nav-open'); $('#scrim').hidden = true; $('#nav-toggle').setAttribute('aria-expanded', 'false'); };
$('#nav-toggle').addEventListener('click', () => {
  const open = !document.body.classList.contains('nav-open');
  document.body.classList.toggle('nav-open', open); $('#scrim').hidden = !open; $('#nav-toggle').setAttribute('aria-expanded', String(open));
});
$('#scrim').addEventListener('click', closeNav);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeNav(); });

/* ================================================================ Neue Feier */
$('#new-btn').addEventListener('click', async () => {
  closeNav();
  const f = $('#new-form'); f.reset();
  f.password.value = WORDS[Math.floor(Math.random() * WORDS.length)];
  $('#new-err').textContent = '';
  S.pools = (await api('/api/admin/pools')).pools;
  $('#new-pools').innerHTML = '<p class="list-label">Aufgaben-Pools übernehmen</p>' + S.pools.map((p) =>
    `<label class="check"><input type="checkbox" name="pool" value="${p.id}" ${p.name === 'Hochzeit' || p.name === 'Party allgemein' ? 'checked' : ''}><span>${esc(p.name)} <small>${p.tasks.length} Aufgaben – ${esc(p.description)}</small></span></label>`).join('');
  $('#new-dlg').showModal();
});
let slugTouched = false;
$('#new-form').title.addEventListener('input', (e) => { if (!slugTouched) $('#new-form').slug.value = slugify(e.target.value); updateSlugPrev(); });
$('#new-form').slug.addEventListener('input', () => { slugTouched = true; updateSlugPrev(); });
async function updateSlugPrev() { const me = await api('/api/admin/me'); $('#slug-prev').textContent = `${$('#new-form').slug.value || '…'}.${me.base}`; }
$('#new-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    const ev = await api('/api/admin/events', { method: 'POST', json: {
      title: f.title.value, slug: f.slug.value.trim(), password: f.password.value, date: f.date.value,
      pools: $$('input[name=pool]:checked', f).map((x) => Number(x.value)),
    } });
    $('#new-dlg').close(); slugTouched = false;
    await loadEvents(); openEvent(ev.id, 'settings');
    toast('Feier angelegt – jetzt Design und Texte anpassen');
  } catch (er) { $('#new-err').textContent = er.message; }
});

/* ================================================================ Feier */
async function openEvent(id, tab = 'overview') {
  try { S.current = await api(`/api/admin/events/${id}`); } catch (e) { toast(e.message); return; }
  S.tab = tab;
  for (const b of $$('.ev-item')) b.classList.toggle('active', Number(b.dataset.id) === id);
  S.stream?.close();
  S.stream = new EventSource(`/api/admin/events/${id}/stream`);
  S.stream.addEventListener('photo', () => { if (S.tab === 'photos') loadPhotos(true); });
  renderEvent();
}
function renderEvent() {
  const ev = S.current;
  location.hash = `ev-${ev.id}-${S.tab}`;
  const TABS = [['overview', 'Übersicht'], ['settings', 'Design & Einstellungen'], ['tasks', 'Aufgaben'], ['photos', 'Fotos'], ['guests', 'Gäste']];
  if (ev.settings.greetingsOn) TABS.push(['greetings', 'Grüße']);
  if (S.tab === 'greetings' && !ev.settings.greetingsOn) S.tab = 'overview';
  main.innerHTML = `
    <div class="ev-head">
      <div><h2>${esc(ev.title)}</h2>
        <div class="ev-url-row"><a class="ev-url" href="${ev.url}" target="_blank" rel="noopener">${esc(ev.url.replace(/^https?:\/\//, '').replace(/\/$/, ''))}${icon('external')}</a>${copyBtn(ev.url, 'Adresse kopieren')}</div></div>
      <div class="row gap"><a class="btn" href="/karten.html?id=${ev.id}" target="_blank">${icon('printer')}Tischkarten</a>
      <a class="btn" href="${ev.show_url}" target="_blank" rel="noopener">${icon('slideshow')}Diashow</a></div>
    </div>
    <nav class="tabs">${TABS.map(([k, l]) => `<button data-tab="${k}" class="${S.tab === k ? 'active' : ''}">${l}${k === 'photos' && ev.stats.pending ? ` <span class="count">${ev.stats.pending}</span>` : ''}</button>`).join('')}</nav>
    <div id="tab"></div>`;
  for (const b of $$('.tabs button', main)) b.addEventListener('click', () => { S.tab = b.dataset.tab; renderEvent(); });
  ({ overview: renderOverview, settings: renderSettings, tasks: renderTasks, photos: renderPhotos, guests: renderGuests, greetings: renderGreetings })[S.tab]();
}

/* ---------- Übersicht ---------- */
async function renderOverview() {
  const ev = S.current, st = ev.stats;
  const boxUrl = `${ev.url}api/box/upload`;
  $('#tab').innerHTML = `
    <div class="grid2">
      <div class="card">
        <h3>So kommen Gäste rein</h3>
        <p class="bigurl">${esc(ev.url.replace(/^https?:\/\//, '').replace(/\/$/, ''))}${copyBtn(ev.url, 'Adresse kopieren')}</p>
        <div class="secret-row">Passwort <span class="secret">${esc(ev.password)}</span>${copyBtn(ev.password, 'Passwort kopieren')}</div>
        <div class="qr-row">
          <img class="qr-prev" src="/api/admin/events/${ev.id}/qr.svg?pw=1" alt="QR-Code">
          <p class="small muted">Der QR-Code enthält das Passwort – Scannen genügt, dann nur noch den Namen eingeben.</p>
        </div>
        <div class="actions">
          <a class="btn" href="/karten.html?id=${ev.id}" target="_blank">${icon('printer')}Tischkarten (A6)</a>
          <a class="btn" href="/karten.html?id=${ev.id}&format=poster" target="_blank">${icon('printer')}Aushang (A4)</a>
          <a class="btn" href="/api/admin/events/${ev.id}/qr.svg?pw=1" download="${ev.slug}-qr.svg">${icon('download')}QR als SVG</a>
          <button class="btn" type="button" data-copy="${esc(ev.show_url)}">${icon('copy')}Diashow-Link</button>
          <button class="btn" type="button" id="qr3d-btn">${icon('download')}QR für 3D-Druck</button>
        </div>
      </div>
      <div class="card">
        <h3>Zahlen</h3>
        <div class="kpis">
          <div class="kpi"><span>Fotos</span><b>${st.photos}</b><small>${fmtBytes(st.bytes)}</small></div>
          <div class="kpi"><span>Fotobox</span><b>${st.box ?? 0}</b></div>
          <button class="kpi ${st.pending ? 'warn' : ''}" type="button" id="kpi-pending"><span>Warten auf Freigabe</span><b>${st.pending ?? 0}</b></button>
          <div class="kpi"><span>Ausgeblendet</span><b>${st.hidden ?? 0}</b></div>
        </div>
        <div class="actions">
          <a class="btn primary" href="/api/admin/events/${ev.id}/zip">${icon('download')}Alle Fotos als ZIP</a>
          <a class="btn" href="${ev.url}" target="_blank" rel="noopener">${icon('external')}Gäste-Seite</a>
        </div>
      </div>
      ${S.me.role === 'admin' ? `<div class="card">
        <h3>${icon('user-plus')}Gastgeber-Zugang</h3>
        <p class="small muted">Für das Brautpaar o. Ä.: sieht nur diese Feier, kann Fotos moderieren, Aufgaben pflegen, Texte/Design ändern und das ZIP laden. Adresse und Gäste-Passwort bleiben bei dir.</p>
        <div id="hosts"></div>
        <form class="add-row" id="host-form"><input type="text" name="name" placeholder="Benutzername" value="${esc(ev.slug.slice(0, 32))}" required pattern="[A-Za-z0-9._\-]{2,32}"><button class="btn">Zugang anlegen</button></form>
      </div>` : ''}
      <div class="card">
        <h3>${icon('camera')}Fotobox</h3>
        ${ev.settings.boxGalleryUrl
          ? `<p class="small muted">Die Box lädt wie gewohnt per FTP hoch; diese Seite holt neue Bilder jede Minute aus ihrer Galerie.</p>
             <p class="small"><a href="${esc(ev.settings.boxGalleryUrl)}" target="_blank" rel="noopener">${esc(ev.settings.boxGalleryUrl)}</a></p>
             <dl class="kv" id="sync-state"><dt>Stand</dt><dd>…</dd></dl>
             <div class="actions"><button class="btn" id="sync-now">${icon('refresh')}<span>Jetzt abgleichen</span></button></div>`
          : `<p class="small muted">Noch nicht verknüpft. ${S.me.role === 'admin' ? 'Unter „Design &amp; Einstellungen → Fotos &amp; Galerie“ den Link zur Fotobox-Galerie eintragen (z.&nbsp;B. https://fotobox.example.com/galerie/lisa-tim/).' : 'Das richtet die Verwaltung ein.'}</p>`}
        ${S.me.role === 'admin' ? `<details style="margin-top:14px"><summary>${icon('chevron-down')}Alternative: direkter Upload per HTTP</summary>
          <dl class="kv"><dt>URL</dt><dd><code>${esc(boxUrl)}</code></dd><dt>Token</dt><dd><code>${esc(ev.box_token)}</code></dd></dl>
          <button class="btn small" id="rot-token">Neuen Token erzeugen</button></details>` : ''}
      </div>
      ${S.me.role === 'admin' ? `
<div class="card danger-zone">
        <h3>Archivieren / Löschen</h3>
        <p class="small muted">Archiviert: Seite für Gäste nicht mehr erreichbar, Fotos bleiben erhalten.</p>
        <div class="actions">
          <button class="btn" id="arch">${ev.archived ? 'Wieder aktivieren' : 'Archivieren'}</button>
          <button class="btn danger" id="del">Feier endgültig löschen</button>
        </div>
      </div>` : ''}
    </div>`;
  if (ev.settings.boxGalleryUrl) {
    showSync(await api(`/api/admin/events/${ev.id}/box-sync`));
    $('#sync-now').addEventListener('click', async (e) => {
      const btn = e.currentTarget; btn.disabled = true; btn.querySelector('span').textContent = 'Gleiche ab …';
      try { const st = await api(`/api/admin/events/${ev.id}/box-sync`, { method: 'POST' }); showSync(st); toast(st.error ? `Fehler: ${st.error}` : 'Abgleich fertig'); }
      catch (er) { toast(er.message); }
      btn.disabled = false; btn.querySelector('span').textContent = 'Jetzt abgleichen';
    });
  }
  $('#kpi-pending').addEventListener('click', () => { S.photoFilter = 'pending'; S.tab = 'photos'; renderEvent(); });
  if (S.me.role !== 'admin') return;
  renderHosts();
  $('#rot-token').addEventListener('click', async () => {
    if (!confirm('Neuen Token erzeugen? Die Fotobox muss dann den neuen bekommen.')) return;
    S.current = await api(`/api/admin/events/${ev.id}/box-token`, { method: 'POST' }); renderEvent();
  });
  $('#arch').addEventListener('click', async () => {
    S.current = await api(`/api/admin/events/${ev.id}`, { method: 'PUT', json: { archived: !ev.archived } });
    await loadEvents(); renderEvent();
  });
  $('#del').addEventListener('click', async () => {
    const c = prompt(`Alle ${st.photos} Fotos und Daten werden gelöscht – das lässt sich nicht rückgängig machen.\nZur Bestätigung die Adresse eintippen: ${ev.slug}`);
    if (c === null) return;
    try { await api(`/api/admin/events/${ev.id}`, { method: 'DELETE', json: { confirm: c.trim() } }); S.current = null; location.hash = ''; await loadEvents(); main.innerHTML = `<div class="empty-main"><div class="empty-icon">${icon('trash')}</div><h2>Gelöscht</h2><p>Die Feier und alle Fotos wurden entfernt.</p></div>`; }
    catch (e) { toast(e.message); }
  });
}

function showSync(st) {
  const el = $('#sync-state'); if (!el) return;
  el.innerHTML = `<dt>Letzter Abgleich</dt><dd>${st.lastRun ? timeAgo(st.lastRun) : 'noch keiner'}</dd>
    <dt>In der Galerie</dt><dd>${st.found} Bilder</dd>
    ${st.pending ? `<dt>noch zu holen</dt><dd>${st.pending}</dd>` : ''}
    ${st.error ? `<dt>Fehler</dt><dd style="color:var(--danger)">${esc(st.error)}</dd>` : ''}`;
}

async function renderHosts() {
  const ev = S.current;
  const { hosts } = await api(`/api/admin/events/${ev.id}/hosts`);
  $('#hosts').innerHTML = hosts.length
    ? `<div class="table-wrap"><table><tbody>${hosts.map((h) => `<tr data-n="${esc(h.name)}"><td><b>${esc(h.name)}</b><br><small class="muted">seit ${timeAgo(h.created_at)}</small></td>
        <td style="text-align:right;white-space:nowrap"><button class="btn small reset">Neues Passwort</button> <button class="btn small danger hdel">Löschen</button></td></tr>`).join('')}</tbody></table></div>`
    : '<p class="small muted">Noch kein Zugang angelegt.</p>';
  $('#hosts').onclick = async (e) => {
    const n = e.target.closest('tr')?.dataset.n; if (!n) return;
    if (e.target.closest('.reset')) {
      if (!confirm(`Neues Passwort für ${n}? Das alte gilt dann nicht mehr.`)) return;
      const r = await api(`/api/admin/events/${ev.id}/hosts/${encodeURIComponent(n)}/reset`, { method: 'POST' });
      showCredentials(n, r.password);
    }
    if (e.target.closest('.hdel') && confirm(`Zugang ${n} löschen?`)) { await api(`/api/admin/events/${ev.id}/hosts/${encodeURIComponent(n)}`, { method: 'DELETE' }); renderHosts(); }
  };
  $('#host-form').onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await api(`/api/admin/events/${ev.id}/hosts`, { method: 'POST', json: { name: e.target.name.value } }); showCredentials(r.name, r.password); renderHosts(); }
    catch (er) { toast(er.message); }
  };
}
function showCredentials(name, password) {
  const text = `Verwaltung eurer Feier: ${location.origin}\nBenutzer: ${name}\nPasswort: ${password}`;
  prompt('Zugangsdaten – werden nur jetzt angezeigt. Zum Weitergeben kopieren:', text.replace(/\n/g, ' · '));
}

/* ---------- Design & Einstellungen ---------- */
function renderSettings() {
  const ev = S.current, s = ev.settings, t = ev.theme;
  const chk = (k, label, hint) => `<label class="check"><input type="checkbox" name="${k}" ${s[k] ? 'checked' : ''}><span>${label}<small>${hint}</small></span></label>`;
  $('#tab').innerHTML = `
    <form id="sf">
      <fieldset><legend>Texte</legend>
        <div class="form-grid">
          <label>Titel <input name="title" value="${esc(ev.title)}" maxlength="120" required></label>
          <label>Untertitel <input name="subtitle" value="${esc(ev.subtitle)}" placeholder="Wir haben uns getraut!"></label>
          <label>Datum (Text) <input name="date" value="${esc(ev.date)}" placeholder="20. Dezember 2026"></label>
        </div>
        <label>Begrüßung auf der Startseite <textarea name="welcome" rows="4" placeholder="Schön, dass ihr da seid! Teilt hier eure Fotos …">${esc(ev.welcome)}</textarea></label>
      </fieldset>
      <fieldset><legend>Zugang</legend>
        <div class="form-grid">
          <label>Adresse (Subdomain) <input name="slug" value="${esc(ev.slug)}" ${S.me.role === 'host' ? 'readonly' : ''} required pattern="[a-z0-9][a-z0-9-]{1,46}[a-z0-9]"><small class="muted">Achtung: Ändern macht gedruckte QR-Codes ungültig.</small></label>
          <label>Passwort für Gäste <input name="password" value="${esc(ev.password)}" ${S.me.role === 'host' ? 'readonly' : ''} required minlength="4"><small class="muted">Groß/Klein egal. Ändern meldet alle Gäste ab.</small></label>
        </div>
      </fieldset>
      <fieldset><legend>Design</legend>
        <div class="presets">${PRESETS.map((p, i) => `<button type="button" class="preset" data-i="${i}"><i style="background:${p.primary}"></i><i style="background:${p.accent}"></i>${p.name}</button>`).join('')}</div>
        <div class="colors">
          ${[['primary', 'Hauptfarbe'], ['accent', 'Akzent'], ['bg', 'Hintergrund'], ['text', 'Schrift']].map(([k, l]) => `<label>${l}<input type="color" name="c_${k}" value="${t[k]}"></label>`).join('')}
          <label>Schriftart<select name="font">
            <option value="elegant" ${t.font === 'elegant' ? 'selected' : ''}>Elegant (Serif)</option>
            <option value="modern" ${t.font === 'modern' ? 'selected' : ''}>Modern</option>
            <option value="verspielt" ${t.font === 'verspielt' ? 'selected' : ''}>Verspielt</option></select></label>
        </div>
        <div class="theme-preview">
          ${['light', 'dark'].map((m) => `<div class="tp font-${t.font}" data-theme="${m}">
            <div class="tp-mode">${m === 'light' ? 'Hell' : 'Dunkel'}</div>
            <p class="tp-title">${esc(ev.title)}</p>
            <div class="tp-card"><span class="badge">2 Punkte</span><p>Ein Selfie mit dem Brautpaar</p><span class="btn">Foto machen</span></div>
            <div class="tp-dock"><span class="on"></span><span></span><span></span><span></span></div>
          </div>`).join('')}
        </div>
        <p class="preview-note">Vorschau der Gäste-Seite. Im Dunkelmodus werden die Farben automatisch angepasst, damit alles lesbar bleibt.</p>
        <label>Titelbild</label>
        <div class="cover-row">
          ${ev.cover_url ? `<img class="cover-prev" src="${ev.cover_url}" alt="">` : `<div class="cover-prev">${icon('gallery')}</div>`}
          <div><input type="file" id="cover-in" accept="image/*" hidden>
            <button type="button" class="btn" id="cover-btn">${icon('gallery')}Bild wählen …</button>
            ${ev.cover_url ? '<button type="button" class="btn ghost" id="cover-del">Entfernen</button>' : ''}
            <p class="small muted">Querformat wirkt am besten, wird oben auf der Startseite gezeigt.</p></div>
        </div>
      </fieldset>
      <fieldset><legend>Fotos &amp; Galerie</legend>
        <label>Startseite für Gäste<select name="startTab">
          <option value="bingo" ${s.startTab !== 'share' ? 'selected' : ''}>Foto-Aufgaben – Aufgaben lösen und Punkte sammeln</option>
          <option value="share" ${s.startTab === 'share' ? 'selected' : ''}>Fotos teilen – einfach hochladen, Aufgaben als Extra</option></select>
          <small class="muted">Was Gäste nach dem Anmelden zuerst sehen; der Bereich steht dann auch vorne in der Navigation.</small></label>
        <label>Wer sieht welche Bilder?<select name="visibility">
          <option value="all" ${s.visibility === 'all' ? 'selected' : ''}>Alle Gäste sehen alle Bilder</option>
          <option value="own" ${s.visibility === 'own' ? 'selected' : ''}>Gäste sehen nur ihre eigenen (Diashow zeigt trotzdem alle)</option></select></label>
        ${chk('premoderate', 'Erst nach Freigabe sichtbar', 'Neue Gäste-Fotos erscheinen erst, wenn du sie unter „Fotos“ freigibst.')}
        ${chk('guestDownload', 'Gäste dürfen Bilder herunterladen', 'Einzeln, als Auswahl oder alle – am Handy direkt in die Fotos-App, am Computer als ZIP. Aus: nur die eigenen Fotos.')}
        ${chk('shareFull', 'Teilen: volle Auflösung', 'Über „Teilen“ hochgeladene Fotos bleiben in Originalgröße (mehr Datenvolumen auf der Feier). Aus: verkleinert auf die längste Kante unten.')}
        ${chk('tasksFull', 'Aufgaben: volle Auflösung', 'Fotos zu Aufgaben, Challenges und „Foto mit …“ in Originalgröße. Aus (empfohlen): verkleinert – dann geht es schneller und der Gast bekommt sofort seine nächste Aufgabe.')}
        ${chk('boxVisible', 'Fotobox-Bilder in der Galerie zeigen', 'Gäste können außerdem nach Aufgaben, Geteilt und Fotobox filtern.')}
        <p class="small muted" style="margin:4px 0 8px">Aufnahmedatum und Kamera bleiben in den Originalen immer erhalten; alle anderen Metadaten werden entfernt.</p>
        ${chk('keepGps', 'Aufnahmeort behalten (nur auf der Feier)', 'GPS bleibt nur bei Fotos, die im Umkreis von 1 km um die Location entstanden sind – Fotos von zu Hause, aus dem Urlaub usw. verlieren ihn weiterhin. Gäste sehen einen Hinweis.')}
        <label>Ort der Feier (Koordinaten)<input name="venue" value="${s.venueLat !== null && s.venueLat !== undefined ? `${s.venueLat}, ${s.venueLon}` : ''}" placeholder="50.5812, 8.6721" inputmode="decimal">
          <small class="muted">In Google Maps rechts auf die Location klicken und die Zahlen oben im Menü anklicken – dann hier einfügen. Ohne Ort bleibt GPS immer aus.</small></label>
        <label>Fotobox-Galerie (Link) <input name="boxGalleryUrl" type="url" value="${esc(s.boxGalleryUrl ?? '')}" placeholder="https://fotobox.example.com/galerie/lisa-tim/" ${S.me.role === 'host' ? 'readonly' : ''}>
          <small class="muted">Die Galerie, auf die die Fotobox per FTP hochlädt. Neue Bilder werden jede Minute übernommen; leer = kein Abgleich.</small></label>
        <div class="form-grid">
          <label>Längste Kante beim Speichern (px)<input type="number" name="maxEdge" min="1024" max="8000" step="1" value="${s.maxEdge}"><small class="muted">Gilt für die Fotobox und für Teilen bzw. Aufgaben, wenn deren Schalter „volle Auflösung“ aus ist (3000 ≈ 1–2 MB).</small></label>
          <label>Hochladen möglich bis (leer = unbegrenzt)<input type="date" name="uploadUntil" value="${s.uploadUntil}"></label>
        </div>
      </fieldset>
      <fieldset><legend>Funktionen</legend>
        <p class="small muted" style="margin:0 0 8px">Was Gäste bei dieser Feier sehen. Ist kein Spiel an, verschwindet der Aufgaben-Bereich ganz und Gäste landen direkt beim Teilen.</p>
        ${chk('bingoOn', 'Foto-Aufgaben', 'Aufgabenkarten mit Punkten (Aufgaben pflegen unter „Aufgaben“).')}
        ${chk('recordsOn', 'Rekord-Jagd', 'Ältester Gast, weiteste Anreise … – der beste Wert holt die Punkte.')}
        ${chk('personsOn', '„Foto mit …“', 'Namen anderer Gäste, je Paar einmal Punkte für beide.')}
        ${chk('challengesOn', 'Blitz-Challenges', 'Du startest live eine Aufgabe für alle, mit Countdown und Bonuspunkten (unter „Aufgaben“).')}
        ${chk('cardsOn', 'Analoge Fotoaufgaben', 'Für Aufgaben auf Karten am Tisch: Gäste laden das Foto hoch und können dazuschreiben, welche Aufgabe es ist – Punkte gibt es nur ab 4 Wörtern (je Aufgabe und Gast einmal).')}
        <div class="form-grid">
          <label>Punkte je Karte<input type="number" name="cardPoints" min="1" max="20" value="${s.cardPoints ?? 1}"></label>
          <label>Beschriftung des Knopfs<input name="cardLabel" maxlength="40" value="${esc(s.cardLabel ?? 'Aufgabe von der Karte')}" placeholder="Aufgabe von der Karte"></label>
        </div>
        ${chk('leaderboard', 'Rangliste', 'In der App und in der Diashow.')}
        ${chk('teamsOn', 'Tisch-Teams', 'Gäste wählen beim Anmelden ihren Tisch; dazu gibt es eine Tisch-Rangliste.')}
        <label>Tische (einer pro Zeile)<textarea name="tables" rows="4" placeholder="Tisch 1&#10;Tisch 2&#10;Brautpaar-Tisch">${esc((s.tables ?? []).join('\n'))}</textarea>
          <small class="muted">Nur nötig, wenn Tisch-Teams an sind. Umbenennen trennt bereits gewählte Tische.</small></label>
        ${chk('videosOn', 'Videos', 'Gäste können unter „Teilen“ auch Videos hochladen. In der Diashow laufen sie ohne Ton.')}
        <label>Platz für alle Videos (GB)<input type="number" name="videoMaxGb" min="1" max="10000" value="${s.videoMaxGb ?? 100}"><small class="muted">Belegt: ${((ev.stats.video_bytes ?? 0) / 1e9).toLocaleString('de-DE', { maximumFractionDigits: 1 })} GB. Ist der Platz voll, gehen nur noch Fotos.</small></label>
        ${chk('greetingsOn', 'Grüße', 'Gäste schreiben einen Gruß (gern mit Foto) – läuft in der Diashow und wird zum Gästebuch.')}
        <label>Grüße an …<input name="greetingsTo" maxlength="60" value="${esc(s.greetingsTo ?? 'das Brautpaar')}" placeholder="das Brautpaar"><small class="muted">z. B. „das Brautpaar“, „Oma Erna“, „das Geburtstagskind“.</small></label>
        ${chk('musicOn', 'Musikwünsche', 'Eigener Reiter „Musik“ unten im Menü mit einem Knopf zur Musikwunsch-Seite (z. B. vom DJ).')}
        <label>Link zur Musikwunsch-Seite<input name="musicUrl" type="url" value="${esc(s.musicUrl ?? '')}" placeholder="https://musikwunschapp.de/login/1234"><small class="muted">Wird in einem eigenen Fenster geöffnet – solche Seiten lassen sich nicht in die App einbetten.</small></label>
        <label>Text im Reiter<input name="musicText" maxlength="200" value="${esc(s.musicText ?? '')}"></label>
      </fieldset>
      <fieldset><legend>Foto-Aufgaben</legend>
        ${chk('guestTasks', 'Gäste dürfen eigene Aufgaben anlegen', 'Landen sofort im Pool; du kannst sie unter „Aufgaben“ ausblenden.')}
        <div class="form-grid">
          <label>Sichtbare Aufgaben je Gast<input type="number" name="handSize" min="1" max="6" value="${s.handSize}"></label>
          <label>Diashow: Sekunden je Bild<input type="number" name="slideshowSeconds" min="3" max="60" value="${s.slideshowSeconds}"></label>
          <label>„Foto mit …“: Namen je Gast<input type="number" name="personTasks" min="0" max="6" value="${s.personTasks ?? 2}"><small class="muted">Eigener Bereich mit Namen anderer angemeldeter Gäste (nicht tauschbar); 0 = aus.</small></label>
          <label>„Nicht mehr da“ nach … Meldungen<input type="number" name="goneReports" min="1" max="20" value="${s.goneReports ?? 3}"><small class="muted">So viele verschiedene Gäste müssen eine Person als nicht mehr da melden, bis sie aus allen Listen fällt. Ist sie danach wieder aktiv, kommt sie automatisch zurück.</small></label>
          <label>Punkte je „Foto mit …“<input type="number" name="personPoints" min="1" max="10" value="${s.personPoints ?? 1}"><small class="muted">Für beide, je Paar einmal: Wer zusammen ein Foto hat, bekommt sich gegenseitig nicht mehr vorgeschlagen. Wer selten drauf ist, kommt zuerst dran.</small></label>
        </div>
      </fieldset>
      <div class="savebar"><button class="btn primary" type="submit">Speichern</button><span class="muted small" id="save-state"></span></div>
    </form>`;
  const f = $('#sf');
  const preview = () => {
    const vars = deriveTheme({ primary: f.c_primary.value, accent: f.c_accent.value, bg: f.c_bg.value, text: f.c_text.value });
    for (const tp of $$('.tp', f)) {
      for (const [k, v] of Object.entries(vars)) tp.style.setProperty(k, v);
      tp.classList.remove('font-elegant', 'font-modern', 'font-verspielt'); tp.classList.add(`font-${f.font.value}`);
    }
  };
  preview();
  f.addEventListener('input', (e) => { if (e.target.name?.startsWith('c_') || e.target.name === 'font') preview(); });
  f.addEventListener('change', (e) => { if (e.target.name === 'font') preview(); });
  for (const b of $$('.preset', f)) b.addEventListener('click', () => {
    const p = PRESETS[Number(b.dataset.i)];
    for (const k of ['primary', 'accent', 'bg', 'text']) f[`c_${k}`].value = p[k];
    preview();
  });
  $('#cover-btn').addEventListener('click', () => $('#cover-in').click());
  $('#cover-in').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    toast('Lade Titelbild hoch …');
    try { S.current = await api(`/api/admin/events/${ev.id}/cover`, { method: 'POST', body: file, headers: { 'Content-Type': file.type || 'image/jpeg' } }); renderEvent(); toast('Titelbild gespeichert'); }
    catch (er) { toast(er.message); }
  });
  $('#cover-del')?.addEventListener('click', async () => { S.current = await api(`/api/admin/events/${ev.id}/cover`, { method: 'DELETE' }); renderEvent(); });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (f.slug.value !== ev.slug && !confirm('Die Adresse ändert sich – bereits gedruckte QR-Codes funktionieren dann nicht mehr. Fortfahren?')) return;
    const body = {
      title: f.title.value, subtitle: f.subtitle.value, date: f.date.value, welcome: f.welcome.value, slug: f.slug.value.trim(), password: f.password.value,
      theme: { primary: f.c_primary.value, accent: f.c_accent.value, bg: f.c_bg.value, text: f.c_text.value, font: f.font.value },
      settings: {
        startTab: f.startTab.value, keepGps: f.keepGps.checked, venue: f.venue.value, visibility: f.visibility.value, premoderate: f.premoderate.checked, guestDownload: f.guestDownload.checked, shareFull: f.shareFull.checked, tasksFull: f.tasksFull.checked, boxVisible: f.boxVisible.checked, boxGalleryUrl: f.boxGalleryUrl.value.trim(),
        guestTasks: f.guestTasks.checked, leaderboard: f.leaderboard.checked, maxEdge: Number(f.maxEdge.value), uploadUntil: f.uploadUntil.value,
        handSize: Number(f.handSize.value), slideshowSeconds: Number(f.slideshowSeconds.value),
        personTasks: Number(f.personTasks.value), personPoints: Number(f.personPoints.value), goneReports: Number(f.goneReports.value),
        bingoOn: f.bingoOn.checked, recordsOn: f.recordsOn.checked, personsOn: f.personsOn.checked, challengesOn: f.challengesOn.checked,
        cardsOn: f.cardsOn.checked, cardPoints: Number(f.cardPoints.value), cardLabel: f.cardLabel.value,
        teamsOn: f.teamsOn.checked, tables: f.tables.value.split('\n').map((x) => x.trim()).filter(Boolean), greetingsOn: f.greetingsOn.checked, greetingsTo: f.greetingsTo.value,
        videosOn: f.videosOn.checked, videoMaxGb: Number(f.videoMaxGb.value),
        musicOn: f.musicOn.checked, musicUrl: f.musicUrl.value.trim(), musicText: f.musicText.value,
      },
    };
    try { S.current = await api(`/api/admin/events/${ev.id}`, { method: 'PUT', json: body }); await loadEvents(); renderEvent(); toast('Gespeichert ✓'); }
    catch (er) { toast(er.message, 5000); }
  });
}

/* ---------- Aufgaben ---------- */
async function renderTasks() {
  const ev = S.current;
  const [{ tasks }, { pools }] = await Promise.all([api(`/api/admin/events/${ev.id}/tasks`), api('/api/admin/pools')]);
  S.pools = pools;
  const active = tasks.filter((t) => !t.hidden).length;
  $('#tab').innerHTML = `
    ${ev.settings.challengesOn ? '<section class="card challenge-card" id="challenge-box"></section>' : ''}
    <p class="help-line">${active} aktive Aufgaben · Gäste sehen je ${ev.settings.handSize} gleichzeitig.</p>
    <details class="help-box"><summary>${icon('chevron-down')}So funktionieren Punkte, „Nur einmal“ und Rekorde</summary><p><b>Punkte</b>: so viel zählt die Aufgabe in der Rangliste, wenn ein Gast sie mit einem Foto erledigt (schwierige Aufgaben ruhig höher bewerten). <b>Nur einmal</b>: wer sie zuerst erledigt, bekommt die Punkte – danach verschwindet sie aus den Karten. Wer sie noch offen hatte, kann trotzdem ein Foto dazu hochladen; das landet in der Galerie, bringt aber keine Punkte mehr. <b>Rekord</b>: Gäste geben beim Foto einen Wert an (z. B. Alter, Ehejahre, km Anreise); der beste Wert hält den Rekord und bekommt die Punkte, überbieten ist jederzeit erlaubt. Rekorde stehen für alle sichtbar in der „Rekord-Jagd“ statt in den Bingo-Karten.</p></details>
    <div class="add-row">
      <select id="pool-sel">${pools.map((p) => `<option value="${p.id}">${esc(p.name)} (${p.tasks.length})</option>`).join('')}</select>
      <button class="btn" id="import">${icon('download')}Pool übernehmen</button>
    </div>
    <form class="add-row" id="add-task">
      <input type="text" name="text" placeholder="Neue Aufgabe, z. B. „Ein Foto mit dem Trauzeugen“" maxlength="200" required>
      <select name="points" title="Punkte für die Rangliste">${ptsOptions(1, [1, 2, 3, 5])}</select>
      ${kindSelect('kind-sel')}${unitInput('unit-in')}
      <button class="btn primary">${icon('plus')}Hinzufügen</button>
    </form>
    <div class="table-wrap"><table><thead><tr><th>Aufgabe</th><th>Punkte</th><th>Art</th><th>Aktiv</th><th class="num">Erledigt</th><th>Herkunft</th><th></th></tr></thead>
    <tbody>${tasks.map((t) => `<tr data-id="${t.id}" class="${t.hidden ? 'hidden-row' : ''}">
      <td><span class="txt">${esc(t.text)}</span></td>
      <td><select class="pts" title="Punkte für die Rangliste">${ptsOptions(t.points)}</select></td>
      <td>${kindSelect('kind', kindOf(t))}${unitInput('unit', t.unit, !t.record)}</td>
      <td><input type="checkbox" class="act switch" ${t.hidden ? '' : 'checked'} aria-label="Aktiv"></td>
      <td class="num">${t.done}×</td>
      <td><span class="tag">${t.guest ? `Gast: ${esc(t.guest)}` : esc(t.source || '–')}</span></td>
      <td><button class="icon-btn del" aria-label="Löschen" title="Löschen">${icon('trash')}</button></td></tr>`).join('')}</tbody></table></div>`;
  const patch = (id, json) => api(`/api/admin/events/${ev.id}/tasks/${id}`, { method: 'PATCH', json }).catch((e) => toast(e.message));
  renderChallengeBox();
  $('#import').addEventListener('click', async () => {
    const r = await api(`/api/admin/events/${ev.id}/import`, { method: 'POST', json: { poolId: Number($('#pool-sel').value) } });
    toast(`${r.imported} Aufgaben übernommen`); renderTasks();
  });
  $('#add-task').addEventListener('submit', async (e) => {
    e.preventDefault(); const f = e.target;
    if ((f.kind.value === 'max' || f.kind.value === 'min') && !f.unit.value.trim()) { toast('Bitte eine Einheit für den Rekord angeben, z. B. „Jahre“'); f.unit.focus(); return; }
    try { await api(`/api/admin/events/${ev.id}/tasks`, { method: 'POST', json: { text: f.text.value, points: Number(f.points.value), kind: f.kind.value, unit: f.unit.value } }); renderTasks(); }
    catch (er) { toast(er.message); }
  });
  const tb = $('tbody', $('#tab'));
  tb.addEventListener('change', async (e) => {
    const id = Number(e.target.closest('tr').dataset.id);
    if (e.target.matches('.pts')) await patch(id, { points: Number(e.target.value) });
    if (e.target.matches('.kind')) {
      const u = e.target.closest('td').querySelector('.unit');
      u.hidden = !['max', 'min'].includes(e.target.value);
      await patch(id, { kind: e.target.value, unit: u.value });
      if (!u.hidden && !u.value) { u.focus(); toast('Jetzt noch die Einheit eintragen, z. B. „Jahre“'); }
    }
    if (e.target.matches('.unit')) await patch(id, { unit: e.target.value });
    if (e.target.matches('.act')) { await patch(id, { hidden: !e.target.checked }); e.target.closest('tr').classList.toggle('hidden-row', !e.target.checked); }
  });
  tb.addEventListener('click', async (e) => {
    const tr = e.target.closest('tr'); if (!tr) return;
    const id = Number(tr.dataset.id);
    if (e.target.closest('.del') && confirm('Aufgabe löschen? Fotos bleiben, verlieren aber die Zuordnung und Punkte.')) {
      await api(`/api/admin/events/${ev.id}/tasks/${id}`, { method: 'DELETE' }); tr.remove();
    }
    if (e.target.matches('.txt')) {
      const text = prompt('Aufgabe bearbeiten', e.target.textContent);
      if (text && text.trim() !== e.target.textContent) { await patch(id, { text }); e.target.textContent = text.trim(); }
    }
  });
}

/* ---------- Fotos / Moderation ---------- */
function renderPhotos() {
  $('#tab').innerHTML = `
    <div class="segmented photo-filter">${[['all', 'Alle'], ['bingo', 'Aufgaben'], ['shared', 'Geteilt'], ['video', 'Videos'], ['box', 'Fotobox'], ['pending', 'Warten auf Freigabe'], ['hidden', 'Ausgeblendet']].map(([k, l]) => `<button data-f="${k}" class="${S.photoFilter === k ? 'active' : ''}">${l}</button>`).join('')}</div>
    <div class="mod-grid" id="mod"></div>
    <p class="center"><button class="btn" id="more" hidden>Mehr laden</button></p>`;
  for (const b of $$('.photo-filter button', $('#tab'))) b.addEventListener('click', () => { S.photoFilter = b.dataset.f; renderPhotos(); });
  $('#more').addEventListener('click', () => loadPhotos(false));
  $('#mod').addEventListener('click', onModClick);
  loadPhotos(true);
}
async function loadPhotos(reset) {
  const ev = S.current;
  if (reset) { S.photos = []; S.photosEnd = false; }
  const before = !reset && S.photos.length ? S.photos[S.photos.length - 1].id : 0;
  const r = await api(`/api/admin/events/${ev.id}/photos?filter=${S.photoFilter}&limit=120${before ? `&before=${before}` : ''}`);
  S.photos = reset ? r.photos : S.photos.concat(r.photos);
  S.photosEnd = r.photos.length < 120;
  const grid = $('#mod'); if (!grid) return;
  grid.innerHTML = S.photos.map(modTile).join('') || '<p class="muted">Keine Fotos in dieser Ansicht.</p>';
  $('#more').hidden = S.photosEnd;
}
const modTile = (p) => `<div class="mod ${p.hidden ? 'is-hidden' : ''} ${!p.approved && !p.hidden ? 'is-pending' : ''}" data-id="${p.id}">
  <img src="/admin-img/${S.current.id}/thumb/${p.file}.webp" loading="lazy" alt="" data-full="${p.video ? `/admin-vid/${S.current.id}/${p.file}.mp4` : `/admin-img/${S.current.id}/preview/${p.file}.webp`}">
  ${p.video ? `<span class="mod-video">▶ ${Math.floor(Math.round(p.video.s) / 60)}:${String(Math.round(p.video.s) % 60).padStart(2, '0')}</span>` : ''}
  ${p.hidden ? '<span class="mod-flag">Ausgeblendet</span>' : !p.approved ? '<span class="mod-flag">Wartet auf Freigabe</span>' : ''}
  <div class="meta"><b>${esc(p.guest)}</b><span>${p.task ? `${p.record ? '🏆' : '🎯'} ${esc(p.task)}${p.record && p.value !== null ? ` · ${esc(String(p.value).replace('.', ','))} ${esc(p.unit ?? '')}` : ''}` : p.person ? `👥 mit ${esc(p.person)}` : p.card != null ? `📇 ${esc(p.card || 'Fotoaufgabe')}` : timeAgo(p.created_at)}</span>
    ${p.comment ? `<span class="mod-comment" title="${esc(p.comment)}">${icon('message')}${esc(p.comment)}</span>` : ''}</div>
  <div class="btns">
    ${!p.approved ? `<button data-a="approve" title="Freigeben" aria-label="Freigeben">${icon('check')}Freigeben</button>` : ''}
    <button data-a="toggle" title="${p.hidden ? 'Wieder zeigen' : 'Ausblenden'}" aria-label="${p.hidden ? 'Wieder zeigen' : 'Ausblenden'}">${icon(p.hidden ? 'eye' : 'eye-off')}</button>
    ${p.comment ? `<button data-a="uncomment" title="Kommentar entfernen" aria-label="Kommentar entfernen">${icon('message-x')}</button>` : ''}
    <a href="${p.video ? `/admin-vid/${S.current.id}/${p.file}.mp4` : `/admin-img/${S.current.id}/full/${p.file}.jpg`}?dl=1" title="Herunterladen" aria-label="Herunterladen">${icon('download')}</a>
    <button data-a="delete" title="Löschen" aria-label="Löschen">${icon('trash')}</button>
  </div></div>`;
async function onModClick(e) {
  const el = e.target.closest('.mod'); if (!el) return;
  const id = Number(el.dataset.id); const p = S.photos.find((x) => x.id === id);
  if (e.target.matches('img')) { window.open(e.target.dataset.full, '_blank'); return; }
  const a = e.target.closest('button')?.dataset.a; if (!a) return;
  const url = `/api/admin/events/${S.current.id}/photos/${id}`;
  try {
    if (a === 'delete') { if (!confirm(`${p.video ? 'Video' : 'Foto'} endgültig löschen?`)) return; await api(url, { method: 'DELETE' }); S.photos = S.photos.filter((x) => x.id !== id); el.remove(); return; }
    const upd = await api(url, { method: 'PATCH', json: a === 'approve' ? { approved: true } : a === 'uncomment' ? { comment: '' } : { hidden: !p.hidden } });
    Object.assign(p, upd); el.outerHTML = modTile(p);
  } catch (er) { toast(er.message); }
}

/* ---------- Gäste ---------- */
async function renderGuests() {
  const ev = S.current;
  const r = await api(`/api/admin/events/${ev.id}/guests`);
  const pts = new Map(r.leaderboard.map((x) => [x.id, x]));
  const dup = r.duplicates ?? [];
  $('#tab').innerHTML = `<div class="guest-tools">
      <p class="help-line">${r.guests.length} Anmeldungen · Wer sich mit einem vorhandenen Namen anmeldet, wird gefragt, ob er das ist, und macht dann als derselbe Gast weiter.</p>
      <div class="row gap">${dup.length ? `<button class="btn primary small" id="g-merge">${icon('users')}Doppelte zusammenführen (${dup.map((d) => `${esc(d.name)} ${d.ids.length}×`).join(', ')})</button>` : ''}
        <button class="btn danger small" id="g-reset">${icon('trash')}Alle Gäste zurücksetzen</button></div>
    </div>
    <div class="table-wrap"><table><thead><tr><th>Name</th>${ev.settings.teamsOn ? '<th>Tisch</th>' : ''}<th class="num">Fotos</th><th class="num">Punkte</th><th>Zuletzt aktiv</th><th>Angemeldet</th><th>„Nicht mehr da“</th><th>Gesperrt</th><th></th></tr></thead><tbody>
    ${r.guests.map((g) => `<tr data-id="${g.id}" class="${g.blocked ? 'hidden-row' : ''}"><td><span class="guest-cell"><span class="avatar sm">${esc(initial(g.name))}</span><b>${esc(g.name)}</b></span></td>${ev.settings.teamsOn ? `<td>${esc(g.team ?? '–')}</td>` : ''}<td class="num">${g.photos}</td><td class="num">${pts.get(g.id)?.points ?? 0}</td>
      <td>${timeAgo(g.last_seen)}</td><td>${timeAgo(g.created_at)}</td>
      <td>${g.goneReports ? `<span class="badge ${g.gone ? 'warn' : ''}">${g.goneReports}/${r.goneThreshold}${g.gone ? ' · ausgeblendet' : ''}</span> <button class="btn ghost small gone-reset" type="button">Zurücksetzen</button>` : '<span class="muted">–</span>'}</td>
      <td><input type="checkbox" class="blk switch" ${g.blocked ? 'checked' : ''} aria-label="Gesperrt"></td>
      <td><button class="icon-btn g-del" type="button" title="Gast löschen" aria-label="Gast löschen">${icon('trash')}</button></td></tr>`).join('')}</tbody></table></div>`;
  $('#g-merge')?.addEventListener('click', async () => {
    if (!confirm(`Gleiche Namen zu je einem Gast zusammenführen?\n\n${dup.map((d) => `• ${d.name}: ${d.ids.length} Einträge`).join('\n')}\n\nFotos, Punkte und Grüße landen beim Eintrag mit den meisten Fotos. Alle Geräte bleiben angemeldet.`)) return;
    try { const x = await api(`/api/admin/events/${ev.id}/guests/merge`, { method: 'POST' }); toast(`${x.merged} doppelte Einträge zusammengeführt ✓`); renderGuests(); } catch (er) { toast(er.message); }
  });
  $('#g-reset').addEventListener('click', async () => {
    const c = prompt(`Alle ${r.guests.length} Gäste löschen (z. B. Testanmeldungen vor der Feier)? Alle werden abgemeldet; Design, Einstellungen, Aufgaben und Passwort bleiben.\n\nZur Bestätigung die Adresse eintippen: ${ev.slug}`);
    if (c === null) return;
    if (c.trim() !== ev.slug) { toast('Adresse stimmt nicht – nichts gelöscht'); return; }
    const photos = confirm('Auch alle Fotos, Grüße und Blitz-Challenges löschen?\n\nOK = ja, alles leeren (z. B. Testfotos)\nAbbrechen = Fotos behalten (mit Namen)');
    try { const x = await api(`/api/admin/events/${ev.id}/guests/reset`, { method: 'POST', json: { confirm: c.trim(), photos } }); toast(`${x.guests} Gäste${photos ? ` und ${x.photos} Fotos` : ''} gelöscht ✓`); renderGuests(); } catch (er) { toast(er.message); }
  });
  $('tbody', $('#tab')).addEventListener('click', async (e) => {
    const del = e.target.closest('.g-del');
    if (del) {
      const tr = del.closest('tr'), name = tr.querySelector('b').textContent;
      if (!confirm(`Gast „${name}“ löschen?\n\nSeine Fotos und Grüße bleiben mit dem Namen erhalten, seine Punkte verfallen. Auf seinem Handy wird er abgemeldet.`)) return;
      try { await api(`/api/admin/events/${ev.id}/guests/${tr.dataset.id}`, { method: 'DELETE' }); toast('Gelöscht'); renderGuests(); } catch (er) { toast(er.message); }
      return;
    }
    if (!e.target.closest('.gone-reset')) return;
    const tr = e.target.closest('tr');
    await api(`/api/admin/events/${ev.id}/guests/${tr.dataset.id}/gone`, { method: 'DELETE' }).catch((er) => toast(er.message));
    renderGuests();
  });
  $('tbody', $('#tab')).addEventListener('change', async (e) => {
    if (!e.target.matches('.blk')) return;
    const tr = e.target.closest('tr');
    await api(`/api/admin/events/${ev.id}/guests/${tr.dataset.id}`, { method: 'PATCH', json: { blocked: e.target.checked } });
    tr.classList.toggle('hidden-row', e.target.checked);
  });
}

/* ================================================================ Blitz-Challenges */
const CH_IDEAS = ['Alle mit Sonnenbrille!', 'Ein Gruppenfoto mit mindestens 8 Leuten', 'Das beste Tanzfoto', 'Der schönste Kuss', 'Etwas Blaues', 'Ein Selfie mit dem Brautpaar', 'Die verrückteste Grimasse', 'Alle Hände hoch!'];
let chTimer;
async function renderChallengeBox() {
  const ev = S.current, box = $('#challenge-box');
  if (!box) return;
  clearInterval(chTimer);
  const r = await api(`/api/admin/events/${ev.id}/challenges`).catch(() => null);
  if (!r || !$('#challenge-box')) return;
  const a = r.active;
  const past = r.list.filter((c) => !a || c.id !== a.id);
  box.innerHTML = `
    <h3>${icon('bolt')}Blitz-Challenge</h3>
    ${a ? `<div class="ch-live"><span class="ch-dot"></span><div><b>${esc(a.text)}</b><small><span id="ch-left"></span> · ${a.points} Bonuspunkte · ${r.list.find((c) => c.id === a.id)?.photos ?? 0} Fotos</small></div>
      <button class="btn" id="ch-end">Beenden</button></div>`
    : `<p class="small muted">Startet eine Aufgabe für alle – sie erscheint sofort bei allen Gästen oben und groß in der Diashow, mit Countdown. Jeder Gast bekommt die Bonuspunkte einmal.</p>`}
    <form id="ch-form" class="ch-form">
      <input name="text" maxlength="160" required placeholder="z. B. „Alle mit Sonnenbrille!“" list="ch-ideas">
      <datalist id="ch-ideas">${CH_IDEAS.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
      <label class="ch-num">Minuten<input name="minutes" type="number" min="1" max="120" value="10"></label>
      <label class="ch-num">Punkte<input name="points" type="number" min="1" max="20" value="3"></label>
      <button class="btn primary">${icon('bolt')}${a ? 'Neue starten' : 'Starten'}</button>
    </form>
    ${past.length ? `<details class="ch-past"><summary>${past.length} bisherige</summary><ul>${past.map((c) => `<li><b>${esc(c.text)}</b> <span class="muted small">${timeAgo(c.starts_at)} · ${c.photos} Fotos von ${c.guests} Gästen · ${c.points} P.</span></li>`).join('')}</ul></details>` : ''}`;
  if (a) {
    const tick = () => { const s = Math.max(0, Math.round((Date.parse(a.ends_at) - Date.now()) / 1000)); const el = $('#ch-left'); if (!el) return clearInterval(chTimer); el.textContent = `noch ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; if (!s) { clearInterval(chTimer); renderChallengeBox(); } };
    tick(); chTimer = setInterval(tick, 1000);
    $('#ch-end').addEventListener('click', async () => { await api(`/api/admin/events/${ev.id}/challenges/${a.id}/end`, { method: 'POST' }); renderChallengeBox(); });
  }
  $('#ch-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    if (a && !confirm('Die laufende Challenge wird beendet. Neue starten?')) return;
    try { await api(`/api/admin/events/${ev.id}/challenges`, { method: 'POST', json: { text: f.text.value, minutes: Number(f.minutes.value), points: Number(f.points.value) } }); toast('Challenge läuft ⚡'); renderChallengeBox(); }
    catch (er) { toast(er.message); }
  });
}

/* ================================================================ Grüße */
async function renderGreetings() {
  const ev = S.current;
  const r = await api(`/api/admin/events/${ev.id}/greetings`);
  const g = r.greetings;
  $('#tab').innerHTML = `
    <div class="row gap" style="justify-content:space-between;align-items:center;margin-bottom:12px">
      <p class="help-line" style="margin:0">${g.length} ${g.length === 1 ? 'Gruß' : 'Grüße'} an ${esc(ev.settings.greetingsTo)}${g.some((x) => !x.approved) ? ` · ${g.filter((x) => !x.approved).length} warten auf Freigabe` : ''}</p>
      <a class="btn primary" href="/gaestebuch.html?id=${ev.id}" target="_blank">${icon('printer')}Gästebuch drucken</a>
    </div>
    ${g.length ? `<div class="greet-list">${g.map((x) => `
      <article class="greet ${x.hidden ? 'is-hidden' : ''} ${x.approved ? '' : 'is-pending'}" data-id="${x.id}">
        ${x.file ? `<img src="/admin-img/${ev.id}/thumb/${x.file}.webp" alt="" loading="lazy">` : ''}
        <div class="greet-body"><p>${esc(x.text).replace(/\n/g, '<br>')}</p><small class="muted">${esc(x.guest)} · ${timeAgo(x.at)}</small></div>
        <div class="greet-actions">
          ${x.approved ? '' : `<button class="btn primary small g-ok">${icon('check')}Freigeben</button>`}
          <button class="btn small g-hide">${x.hidden ? 'Einblenden' : 'Ausblenden'}</button>
          <button class="icon-btn danger g-del" title="Löschen" aria-label="Löschen">${icon('trash')}</button>
        </div>
      </article>`).join('')}</div>` : '<div class="empty">Noch keine Grüße. Gäste finden „Gruß schreiben“ unter „Teilen“ und im Menü.</div>'}`;
  $('.greet-list')?.addEventListener('click', async (e) => {
    const el = e.target.closest('.greet'); if (!el) return;
    const id = el.dataset.id, x = g.find((y) => String(y.id) === id);
    if (e.target.closest('.g-ok')) await api(`/api/admin/events/${ev.id}/greetings/${id}`, { method: 'PATCH', json: { approved: true } });
    else if (e.target.closest('.g-hide')) await api(`/api/admin/events/${ev.id}/greetings/${id}`, { method: 'PATCH', json: { hidden: !x.hidden } });
    else if (e.target.closest('.g-del')) { if (!confirm('Diesen Gruß endgültig löschen?')) return; await api(`/api/admin/events/${ev.id}/greetings/${id}`, { method: 'DELETE' }); }
    else return;
    renderGreetings();
  });
}

/* ================================================================ Bibliothek */
async function openLibrary() {
  S.current = null; S.stream?.close();
  for (const b of $$('.ev-item')) b.classList.remove('active');
  location.hash = 'bibliothek';
  const { pools } = await api('/api/admin/pools');
  main.innerHTML = `<div class="ev-head"><div><h2 class="lib-title">${icon('book')}Aufgaben-Bibliothek</h2><p class="ev-sub">Vorlagen für alle Feiern. Beim Anlegen einer Feier oder unter „Aufgaben“ übernimmst du einen Pool als Kopie – Änderungen hier betreffen bestehende Feiern nicht.</p></div></div>
    <form class="add-row" id="new-pool"><input type="text" name="name" placeholder="Neuer Pool, z. B. „Sommerfest“" required maxlength="60"><button class="btn">${icon('plus')}Pool anlegen</button></form>
    ${pools.map((p) => `<div class="card pool" data-pool="${p.id}">
      <div class="pool-head"><h3>${esc(p.name)} <small class="muted">${p.tasks.length} Aufgaben</small></h3><button class="btn small ghost del-pool">Pool löschen</button></div>
      <p class="small muted">${esc(p.description)}</p>
      <div class="table-wrap"><table><tbody>${p.tasks.map((t) => `<tr data-id="${t.id}"><td><span class="txt">${esc(t.text)}</span></td>
        <td style="width:120px"><select class="pts" title="Punkte für die Rangliste">${ptsOptions(t.points)}</select></td>
        <td style="width:260px">${kindSelect('kind', kindOf(t))}${unitInput('unit', t.unit, !t.record)}</td>
        <td style="width:50px"><button class="icon-btn del" aria-label="Löschen" title="Löschen">${icon('trash')}</button></td></tr>`).join('')}</tbody></table></div>
      <form class="add-row add-lib"><input type="text" name="text" placeholder="Aufgabe hinzufügen" maxlength="200" required><select name="points" title="Punkte für die Rangliste">${ptsOptions(1, [1, 2, 3, 5])}</select>
        ${kindSelect('kind-sel')}${unitInput('unit-in')}<button class="btn" aria-label="Hinzufügen">${icon('plus')}</button></form>
    </div>`).join('')}`;
  $('#new-pool').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/admin/pools', { method: 'POST', json: { name: e.target.name.value } }); openLibrary(); } catch (er) { toast(er.message); } });
  for (const card of $$('.pool', main)) {
    const pid = Number(card.dataset.pool);
    $('.del-pool', card).addEventListener('click', async () => { if (confirm('Pool mit allen Vorlagen löschen? (Feiern behalten ihre Kopien.)')) { await api(`/api/admin/pools/${pid}`, { method: 'DELETE' }); openLibrary(); } });
    $('.add-lib', card).addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target;
      try { await api(`/api/admin/pools/${pid}/tasks`, { method: 'POST', json: { text: f.text.value, points: Number(f.points.value), kind: f.kind.value, unit: f.unit.value } }); openLibrary(); } catch (er) { toast(er.message); }
    });
    card.addEventListener('change', async (e) => {
      const tr = e.target.closest('tr'); if (!tr) return; const id = Number(tr.dataset.id);
      if (e.target.matches('.pts')) await api(`/api/admin/library/${id}`, { method: 'PATCH', json: { points: Number(e.target.value) } });
      if (e.target.matches('.kind')) {
        const u = e.target.closest('td').querySelector('.unit');
        u.hidden = !['max', 'min'].includes(e.target.value);
        await api(`/api/admin/library/${id}`, { method: 'PATCH', json: { kind: e.target.value, unit: u.value } });
      }
      if (e.target.matches('.unit')) await api(`/api/admin/library/${id}`, { method: 'PATCH', json: { unit: e.target.value } });
    });
    card.addEventListener('click', async (e) => {
      const tr = e.target.closest('tr'); if (!tr) return; const id = Number(tr.dataset.id);
      if (e.target.closest('.del')) { await api(`/api/admin/library/${id}`, { method: 'DELETE' }); tr.remove(); }
      if (e.target.matches('.txt')) {
        const text = prompt('Aufgabe bearbeiten', e.target.textContent);
        if (text && text.trim() !== e.target.textContent) { try { await api(`/api/admin/library/${id}`, { method: 'PATCH', json: { text } }); e.target.textContent = text.trim(); } catch (er) { toast(er.message); } }
      }
    });
  }
}

// Einheit nur bei Rekord-Aufgaben zeigen (Formulare „hinzufügen“)
document.addEventListener('change', (e) => {
  if (!e.target.matches('.kind-sel')) return;
  const u = e.target.form?.querySelector('.unit-in');
  if (u) { u.hidden = !['max', 'min'].includes(e.target.value); if (!u.hidden) u.focus(); }
});

init();

/* ---------- QR-Code für den 3D-Druck (3MF) ---------- */
let qr3dEv = null, qr3dTimer = 0, qr3dSeq = 0;
function qr3dQuery() {
  const f = $('#qr3d-form');
  return new URLSearchParams({ mode: f.mode.value, size: f.size.value, layer: f.layer.value, baseLayers: f.baseLayers.value, codeLayers: f.codeLayers.value, label: f.label.value }).toString();
}
async function qr3dRefresh() {
  if (!qr3dEv) return;
  const q = qr3dQuery(), seq = ++qr3dSeq;
  $('#qr3d-dl').href = `/api/admin/events/${qr3dEv.id}/qr3d.3mf?${q}`;
  $('#qr3d-dl').setAttribute('download', `${qr3dEv.slug}-qr.3mf`);
  try {
    const d = await api(`/api/admin/events/${qr3dEv.id}/qr3d.json?${q}`);
    if (seq !== qr3dSeq) return;
    $('#qr3d-prev').innerHTML = d.svg;
    const mm = (x) => String(x).replace('.', ',');
    $('#qr3d-info').innerHTML = `<b>${mm(d.width)} × ${mm(d.height)} × ${mm(d.total)} mm</b> · Modul ${mm(d.module)} mm (${d.modules}×${d.modules})${d.labelPixel ? ` · Schrift-Pixel ${mm(d.labelPixel)} mm` : ''}<br>`
      + (d.mode === 'flush'
        ? `Code liegt plan in <b>Schicht 1–${d.codeLayers}</b> – Schauseite ist die Unterseite.`
        : `Farbwechsel ab <b>${mm(d.changeAt)} mm</b> (Schicht ${d.layerNo}) – nur einmal.`);
    $('#qr3d-base-lbl').textContent = d.mode === 'flush' ? 'Stärke gesamt (Schichten)' : 'Platte (Schichten)';
    $('#qr3d-help').textContent = d.mode === 'flush'
      ? 'Platte und Code sind zwei Teile eines Objekts: im Slicer dem Teil „QR-Code“ die zweite Farbe geben und so drucken, wie es liegt – die Unterseite (Druckbett) ist die Schauseite, das Motiv ist dafür gespiegelt. Auf einer texturierten Platte wird sie matt und edel. Farbwechsel gibt es nur in den ersten Schichten.'
      : 'Platte und Code sind zwei Teile eines Objekts. Mit Mehrfarbsystem dem Teil „QR-Code“ die zweite Farbe geben – sonst im Slicer einen Farbwechsel (Pause) auf der angezeigten Höhe setzen. Am besten schwarz auf weiß, matt.';
    $('#qr3d-warn').textContent = d.warnings.join(' ');
  } catch (e) { $('#qr3d-warn').textContent = e.message; }
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('#qr3d-btn') || !S.current) return;
  qr3dEv = S.current;
  const f = $('#qr3d-form');
  f.label.value = qr3dEv.title;
  $('#qr3d-prev').innerHTML = '';
  $('#qr3d-dlg').showModal();
  qr3dRefresh();
});
$('#qr3d-form').addEventListener('input', () => { clearTimeout(qr3dTimer); qr3dTimer = setTimeout(qr3dRefresh, 250); });
$('#qr3d-form').addEventListener('submit', (e) => e.preventDefault());
