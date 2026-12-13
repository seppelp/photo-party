// Verwaltung: Feiern, Design, Einstellungen, Aufgaben, Moderation, Gäste, Bibliothek.
import { $, $$, api, esc, timeAgo, toast, wireDialogs } from '/shared/common.js';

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
/** Auswahl der Punkte, die eine erledigte Bingo-Aufgabe in der Rangliste bringt. */
const ptsOptions = (sel = 1, list = [1, 2, 3, 4, 5, 10]) => list.map((p) => `<option value="${p}" ${p === sel ? 'selected' : ''}>${p} ${p === 1 ? 'Punkt' : 'Punkte'}</option>`).join('');

/* ================================================================ Start */
async function init() {
  wireDialogs();
  const me = await api('/api/admin/me').catch(() => null);
  if (!me) { location.href = '/login.html'; return; }
  S.me = me;
  $('#me').textContent = me.user + (me.role === 'host' ? ' (Gastgeber)' : '');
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
  $('#ev-list').innerHTML = S.events.map((e) => `<button class="ev-item ${e.archived ? 'archived' : ''} ${S.current?.id === e.id ? 'active' : ''}" data-id="${e.id}">
      <b>${esc(e.title)}</b><small>${esc(e.date || e.slug)} · ${e.photo_count} Fotos · ${e.guest_count} Gäste${e.archived ? ' · archiviert' : ''}</small></button>`).join('')
    || '<p class="muted small">Noch keine Feier.</p>';
}
$('#ev-list').addEventListener('click', (e) => { const b = e.target.closest('.ev-item'); if (b) openEvent(Number(b.dataset.id)); });
$('#logout').addEventListener('click', async () => { await api('/api/admin/logout', { method: 'POST' }).catch(() => {}); location.href = '/login.html'; });
$('#lib-btn').addEventListener('click', openLibrary);

/* ================================================================ Neue Feier */
$('#new-btn').addEventListener('click', async () => {
  const f = $('#new-form'); f.reset();
  f.password.value = WORDS[Math.floor(Math.random() * WORDS.length)];
  $('#new-err').textContent = '';
  S.pools = (await api('/api/admin/pools')).pools;
  $('#new-pools').innerHTML = '<b class="small">Aufgaben-Pools übernehmen</b>' + S.pools.map((p) =>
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
  main.innerHTML = `
    <div class="ev-head">
      <div><h2>${esc(ev.title)}</h2><a href="${ev.url}" target="_blank" rel="noopener">${esc(ev.url)}</a></div>
      <div class="row gap"><a class="btn" href="/karten.html?id=${ev.id}" target="_blank">🖨 Tischkarten</a>
      <a class="btn" href="${ev.url}?k=${encodeURIComponent(ev.password)}&next=diashow" target="_blank" rel="noopener">📺 Diashow</a></div>
    </div>
    <nav class="tabs">${TABS.map(([k, l]) => `<button data-tab="${k}" class="${S.tab === k ? 'active' : ''}">${l}${k === 'photos' && ev.stats.pending ? ` (${ev.stats.pending} offen)` : ''}</button>`).join('')}</nav>
    <div id="tab"></div>`;
  for (const b of $$('.tabs button', main)) b.addEventListener('click', () => { S.tab = b.dataset.tab; renderEvent(); });
  ({ overview: renderOverview, settings: renderSettings, tasks: renderTasks, photos: renderPhotos, guests: renderGuests })[S.tab]();
}

/* ---------- Übersicht ---------- */
async function renderOverview() {
  const ev = S.current, st = ev.stats;
  const boxUrl = `${ev.url}api/box/upload`;
  $('#tab').innerHTML = `
    <div class="grid2">
      <div class="card">
        <h3>So kommen Gäste rein</h3>
        <p class="bigurl">${esc(ev.url.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</p>
        <dl class="kv"><dt>Passwort</dt><dd>${esc(ev.password)}</dd></dl>
        <div class="row gap" style="margin-top:1rem;align-items:flex-end">
          <img class="qr-prev" src="/api/admin/events/${ev.id}/qr.svg?pw=1" alt="QR-Code">
          <p class="small muted" style="flex:1;min-width:160px">Der QR-Code enthält das Passwort – Scannen genügt, dann nur noch den Namen eingeben.</p>
        </div>
        <div class="actions">
          <a class="btn" href="/karten.html?id=${ev.id}" target="_blank">🖨 Tischkarten (A6)</a>
          <a class="btn" href="/karten.html?id=${ev.id}&format=poster" target="_blank">🖼 Aushang (A4)</a>
          <a class="btn" href="/api/admin/events/${ev.id}/qr.svg?pw=1" download="${ev.slug}-qr.svg">QR als SVG</a>
        </div>
      </div>
      <div class="card">
        <h3>Zahlen</h3>
        <dl class="kv">
          <dt>Fotos</dt><dd>${st.photos} (${fmtBytes(st.bytes)})</dd>
          <dt>davon Fotobox</dt><dd>${st.box ?? 0}</dd>
          <dt>warten auf Freigabe</dt><dd>${st.pending ?? 0}</dd>
          <dt>ausgeblendet</dt><dd>${st.hidden ?? 0}</dd>
        </dl>
        <div class="actions">
          <a class="btn primary" href="/api/admin/events/${ev.id}/zip">⬇︎ Alle Fotos als ZIP</a>
          <a class="btn" href="${ev.url}" target="_blank" rel="noopener">Gäste-Seite öffnen</a>
        </div>
      </div>
      ${S.me.role === 'admin' ? `<div class="card">
        <h3>Gastgeber-Zugang</h3>
        <p class="small muted">Für das Brautpaar o. Ä.: sieht nur diese Feier, kann Fotos moderieren, Aufgaben pflegen, Texte/Design ändern und das ZIP laden. Adresse und Gäste-Passwort bleiben bei dir.</p>
        <div id="hosts"></div>
        <form class="add-row" id="host-form"><input type="text" name="name" placeholder="Benutzername" value="${esc(ev.slug.slice(0, 32))}" required pattern="[A-Za-z0-9._\-]{2,32}"><button class="btn">Zugang anlegen</button></form>
      </div>` : ''}
      <div class="card">
        <h3>📸 Fotobox</h3>
        ${ev.settings.boxGalleryUrl
          ? `<p class="small muted">Die Box lädt wie gewohnt per FTP hoch; diese Seite holt neue Bilder jede Minute aus ihrer Galerie.</p>
             <p class="small"><a href="${esc(ev.settings.boxGalleryUrl)}" target="_blank" rel="noopener">${esc(ev.settings.boxGalleryUrl)}</a></p>
             <dl class="kv" id="sync-state"><dt>Stand</dt><dd>…</dd></dl>
             <div class="actions"><button class="btn" id="sync-now">🔄 Jetzt abgleichen</button></div>`
          : `<p class="small muted">Noch nicht verknüpft. ${S.me.role === 'admin' ? 'Unter „Design &amp; Einstellungen → Fotos &amp; Galerie“ den Link zur Fotobox-Galerie eintragen (z.&nbsp;B. https://fotobox.example.com/galerie/lisa-tim/).' : 'Das richtet die Verwaltung ein.'}</p>`}
        ${S.me.role === 'admin' ? `<details class="small" style="margin-top:.8rem"><summary class="muted">Alternative: direkter Upload per HTTP</summary>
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
      e.target.disabled = true; e.target.textContent = '⏳ Gleiche ab …';
      try { const st = await api(`/api/admin/events/${ev.id}/box-sync`, { method: 'POST' }); showSync(st); toast(st.error ? `Fehler: ${st.error}` : 'Abgleich fertig'); }
      catch (er) { toast(er.message); }
      e.target.disabled = false; e.target.textContent = '🔄 Jetzt abgleichen';
    });
  }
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
    try { await api(`/api/admin/events/${ev.id}`, { method: 'DELETE', json: { confirm: c.trim() } }); S.current = null; location.hash = ''; await loadEvents(); main.innerHTML = '<div class="empty-main"><h2>Gelöscht</h2></div>'; }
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
    ? `<table><tbody>${hosts.map((h) => `<tr data-n="${esc(h.name)}"><td><b>${esc(h.name)}</b><br><small class="muted">seit ${timeAgo(h.created_at)}</small></td>
        <td style="text-align:right"><button class="btn small reset">Neues Passwort</button> <button class="btn small ghost danger hdel">Löschen</button></td></tr>`).join('')}</tbody></table>`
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
        <label>Titelbild</label>
        <div class="row gap" style="align-items:flex-start">
          ${ev.cover_url ? `<img class="cover-prev" src="${ev.cover_url}" alt="">` : '<div class="cover-prev"></div>'}
          <div><input type="file" id="cover-in" accept="image/*" hidden>
            <button type="button" class="btn" id="cover-btn">Bild wählen …</button>
            ${ev.cover_url ? '<button type="button" class="btn ghost" id="cover-del">Entfernen</button>' : ''}
            <p class="small muted">Querformat wirkt am besten, wird oben auf der Startseite gezeigt.</p></div>
        </div>
      </fieldset>
      <fieldset><legend>Fotos &amp; Galerie</legend>
        <label>Wer sieht welche Bilder?<select name="visibility">
          <option value="all" ${s.visibility === 'all' ? 'selected' : ''}>Alle Gäste sehen alle Bilder</option>
          <option value="own" ${s.visibility === 'own' ? 'selected' : ''}>Gäste sehen nur ihre eigenen (Diashow zeigt trotzdem alle)</option></select></label>
        ${chk('premoderate', 'Erst nach Freigabe sichtbar', 'Neue Gäste-Fotos erscheinen erst, wenn du sie unter „Fotos“ freigibst.')}
        ${chk('guestDownload', 'Gäste dürfen Bilder herunterladen', 'In voller Größe aus der Großansicht.')}
        ${chk('boxVisible', 'Fotobox-Bilder in der Galerie zeigen', 'Gäste können außerdem nach Bingo, Geteilt und Fotobox filtern.')}
        <label>Fotobox-Galerie (Link) <input name="boxGalleryUrl" type="url" value="${esc(s.boxGalleryUrl ?? '')}" placeholder="https://fotobox.example.com/galerie/lisa-tim/" ${S.me.role === 'host' ? 'readonly' : ''}>
          <small class="muted">Die Galerie, auf die die Fotobox per FTP hochlädt. Neue Bilder werden jede Minute übernommen; leer = kein Abgleich.</small></label>
        <div class="form-grid">
          <label>Längste Kante beim Speichern (px)<input type="number" name="maxEdge" min="1024" max="8000" step="1" value="${s.maxEdge}"><small class="muted">3000 ≈ 1–2 MB je Foto; Handys verkleinern vor dem Hochladen.</small></label>
          <label>Hochladen möglich bis (leer = unbegrenzt)<input type="date" name="uploadUntil" value="${s.uploadUntil}"></label>
        </div>
      </fieldset>
      <fieldset><legend>Foto-Bingo</legend>
        ${chk('guestTasks', 'Gäste dürfen eigene Aufgaben anlegen', 'Landen sofort im Pool; du kannst sie unter „Aufgaben“ ausblenden.')}
        ${chk('leaderboard', 'Rangliste zeigen', 'In der App und in der Diashow.')}
        <div class="form-grid">
          <label>Sichtbare Aufgaben je Gast<input type="number" name="handSize" min="1" max="6" value="${s.handSize}"></label>
          <label>Diashow: Sekunden je Bild<input type="number" name="slideshowSeconds" min="3" max="60" value="${s.slideshowSeconds}"></label>
        </div>
      </fieldset>
      <div class="savebar"><button class="btn primary" type="submit">Speichern</button><span class="muted small" id="save-state"></span></div>
    </form>`;
  const f = $('#sf');
  for (const b of $$('.preset', f)) b.addEventListener('click', () => {
    const p = PRESETS[Number(b.dataset.i)];
    for (const k of ['primary', 'accent', 'bg', 'text']) f[`c_${k}`].value = p[k];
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
        visibility: f.visibility.value, premoderate: f.premoderate.checked, guestDownload: f.guestDownload.checked, boxVisible: f.boxVisible.checked, boxGalleryUrl: f.boxGalleryUrl.value.trim(),
        guestTasks: f.guestTasks.checked, leaderboard: f.leaderboard.checked, maxEdge: Number(f.maxEdge.value), uploadUntil: f.uploadUntil.value,
        handSize: Number(f.handSize.value), slideshowSeconds: Number(f.slideshowSeconds.value),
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
    <p class="muted">${active} aktive Aufgaben. Gäste sehen davon je ${ev.settings.handSize} gleichzeitig. <b>Punkte</b>: so viel zählt die Aufgabe in der Rangliste, wenn ein Gast sie mit einem Foto erledigt (schwierige Aufgaben ruhig höher bewerten). <b>Nur einmal</b>: wer sie zuerst erledigt, bekommt die Punkte – danach verschwindet sie für alle.</p>
    <div class="add-row">
      <select id="pool-sel">${pools.map((p) => `<option value="${p.id}">${esc(p.name)} (${p.tasks.length})</option>`).join('')}</select>
      <button class="btn" id="import">Pool übernehmen</button>
    </div>
    <form class="add-row" id="add-task">
      <input type="text" name="text" placeholder="Neue Aufgabe, z. B. „Ein Foto mit dem Trauzeugen“" maxlength="200" required>
      <select name="points" title="Punkte für die Rangliste">${ptsOptions(1, [1, 2, 3, 5])}</select>
      <label class="check" style="margin:0"><input type="checkbox" name="once"> nur einmal</label>
      <button class="btn primary">Hinzufügen</button>
    </form>
    <table><thead><tr><th>Aufgabe</th><th>Punkte</th><th>Nur einmal</th><th>Aktiv</th><th>Erledigt</th><th>Herkunft</th><th></th></tr></thead>
    <tbody>${tasks.map((t) => `<tr data-id="${t.id}" class="${t.hidden ? 'hidden-row' : ''}">
      <td><span class="txt">${esc(t.text)}</span></td>
      <td><select class="pts" title="Punkte für die Rangliste">${ptsOptions(t.points)}</select></td>
      <td><input type="checkbox" class="once" ${t.once ? 'checked' : ''}></td>
      <td><input type="checkbox" class="act" ${t.hidden ? '' : 'checked'}></td>
      <td>${t.done}×</td>
      <td><span class="tag">${t.guest ? `Gast: ${esc(t.guest)}` : esc(t.source || '–')}</span></td>
      <td><button class="btn small ghost del">🗑</button></td></tr>`).join('')}</tbody></table>`;
  const patch = (id, json) => api(`/api/admin/events/${ev.id}/tasks/${id}`, { method: 'PATCH', json }).catch((e) => toast(e.message));
  $('#import').addEventListener('click', async () => {
    const r = await api(`/api/admin/events/${ev.id}/import`, { method: 'POST', json: { poolId: Number($('#pool-sel').value) } });
    toast(`${r.imported} Aufgaben übernommen`); renderTasks();
  });
  $('#add-task').addEventListener('submit', async (e) => {
    e.preventDefault(); const f = e.target;
    try { await api(`/api/admin/events/${ev.id}/tasks`, { method: 'POST', json: { text: f.text.value, points: Number(f.points.value), once: f.once.checked } }); renderTasks(); }
    catch (er) { toast(er.message); }
  });
  const tb = $('tbody', $('#tab'));
  tb.addEventListener('change', async (e) => {
    const id = Number(e.target.closest('tr').dataset.id);
    if (e.target.matches('.pts')) await patch(id, { points: Number(e.target.value) });
    if (e.target.matches('.once')) await patch(id, { once: e.target.checked });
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
    <div class="seg">${[['all', 'Alle'], ['bingo', '🎯 Bingo'], ['shared', '📷 Geteilt'], ['box', '📸 Fotobox'], ['pending', 'Warten auf Freigabe'], ['hidden', 'Ausgeblendet']].map(([k, l]) => `<button data-f="${k}" class="${S.photoFilter === k ? 'active' : ''}">${l}</button>`).join('')}</div>
    <div class="mod-grid" id="mod"></div>
    <p class="center"><button class="btn" id="more" hidden>Mehr laden</button></p>`;
  for (const b of $$('.seg button', $('#tab'))) b.addEventListener('click', () => { S.photoFilter = b.dataset.f; renderPhotos(); });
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
  <img src="/admin-img/${S.current.id}/thumb/${p.file}.webp" loading="lazy" alt="" data-full="/admin-img/${S.current.id}/preview/${p.file}.webp">
  <div class="meta"><b>${esc(p.guest)}</b><span>${p.task ? `🎯 ${esc(p.task)}` : timeAgo(p.created_at)}</span></div>
  <div class="btns">
    ${!p.approved ? '<button data-a="approve" title="Freigeben">✅</button>' : ''}
    <button data-a="toggle" title="${p.hidden ? 'Wieder zeigen' : 'Ausblenden'}">${p.hidden ? '👁' : '🙈'}</button>
    <a href="/admin-img/${S.current.id}/full/${p.file}.jpg?dl=1" title="Herunterladen" class="btn ghost small" style="border:0;flex:1">⬇︎</a>
    <button data-a="delete" title="Löschen">🗑</button>
  </div></div>`;
async function onModClick(e) {
  const el = e.target.closest('.mod'); if (!el) return;
  const id = Number(el.dataset.id); const p = S.photos.find((x) => x.id === id);
  if (e.target.matches('img')) { window.open(e.target.dataset.full, '_blank'); return; }
  const a = e.target.closest('button')?.dataset.a; if (!a) return;
  const url = `/api/admin/events/${S.current.id}/photos/${id}`;
  try {
    if (a === 'delete') { if (!confirm('Foto endgültig löschen?')) return; await api(url, { method: 'DELETE' }); S.photos = S.photos.filter((x) => x.id !== id); el.remove(); return; }
    const upd = await api(url, { method: 'PATCH', json: a === 'approve' ? { approved: true } : { hidden: !p.hidden } });
    Object.assign(p, upd); el.outerHTML = modTile(p);
  } catch (er) { toast(er.message); }
}

/* ---------- Gäste ---------- */
async function renderGuests() {
  const ev = S.current;
  const r = await api(`/api/admin/events/${ev.id}/guests`);
  const pts = new Map(r.leaderboard.map((x) => [x.id, x]));
  $('#tab').innerHTML = `<p class="muted">${r.guests.length} Anmeldungen. Gesperrte Gäste können nichts mehr hochladen und fallen aus der Rangliste.</p>
    <table><thead><tr><th>Name</th><th>Fotos</th><th>Punkte</th><th>Zuletzt aktiv</th><th>Angemeldet</th><th>Gesperrt</th></tr></thead><tbody>
    ${r.guests.map((g) => `<tr data-id="${g.id}" class="${g.blocked ? 'hidden-row' : ''}"><td><b>${esc(g.name)}</b></td><td>${g.photos}</td><td>${pts.get(g.id)?.points ?? 0}</td>
      <td>${timeAgo(g.last_seen)}</td><td>${timeAgo(g.created_at)}</td><td><input type="checkbox" class="blk" ${g.blocked ? 'checked' : ''}></td></tr>`).join('')}</tbody></table>`;
  $('tbody', $('#tab')).addEventListener('change', async (e) => {
    if (!e.target.matches('.blk')) return;
    const tr = e.target.closest('tr');
    await api(`/api/admin/events/${ev.id}/guests/${tr.dataset.id}`, { method: 'PATCH', json: { blocked: e.target.checked } });
    tr.classList.toggle('hidden-row', e.target.checked);
  });
}

/* ================================================================ Bibliothek */
async function openLibrary() {
  S.current = null; S.stream?.close();
  for (const b of $$('.ev-item')) b.classList.remove('active');
  location.hash = 'bibliothek';
  const { pools } = await api('/api/admin/pools');
  main.innerHTML = `<div class="ev-head"><div><h2>📚 Aufgaben-Bibliothek</h2><p class="muted">Vorlagen für alle Feiern. Beim Anlegen einer Feier oder unter „Aufgaben“ übernimmst du einen Pool als Kopie – Änderungen hier betreffen bestehende Feiern nicht.</p></div></div>
    <form class="add-row" id="new-pool"><input type="text" name="name" placeholder="Neuer Pool, z. B. „Sommerfest“" required maxlength="60"><button class="btn">Pool anlegen</button></form>
    ${pools.map((p) => `<div class="card pool" data-pool="${p.id}">
      <div class="pool-head"><h3>${esc(p.name)} <small class="muted">${p.tasks.length} Aufgaben</small></h3><button class="btn small ghost del-pool">Pool löschen</button></div>
      <p class="small muted">${esc(p.description)}</p>
      <table><tbody>${p.tasks.map((t) => `<tr data-id="${t.id}"><td><span class="txt">${esc(t.text)}</span></td>
        <td style="width:120px"><select class="pts" title="Punkte für die Rangliste">${ptsOptions(t.points)}</select></td>
        <td style="width:120px"><label class="check" style="margin:0"><input type="checkbox" class="once" ${t.once ? 'checked' : ''}> nur einmal</label></td>
        <td style="width:50px"><button class="btn small ghost del">🗑</button></td></tr>`).join('')}</tbody></table>
      <form class="add-row add-lib"><input type="text" name="text" placeholder="Aufgabe hinzufügen" maxlength="200" required><select name="points" title="Punkte für die Rangliste">${ptsOptions(1, [1, 2, 3, 5])}</select>
        <label class="check" style="margin:0"><input type="checkbox" name="once"> nur einmal</label><button class="btn">＋</button></form>
    </div>`).join('')}`;
  $('#new-pool').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/admin/pools', { method: 'POST', json: { name: e.target.name.value } }); openLibrary(); } catch (er) { toast(er.message); } });
  for (const card of $$('.pool', main)) {
    const pid = Number(card.dataset.pool);
    $('.del-pool', card).addEventListener('click', async () => { if (confirm('Pool mit allen Vorlagen löschen? (Feiern behalten ihre Kopien.)')) { await api(`/api/admin/pools/${pid}`, { method: 'DELETE' }); openLibrary(); } });
    $('.add-lib', card).addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target;
      try { await api(`/api/admin/pools/${pid}/tasks`, { method: 'POST', json: { text: f.text.value, points: Number(f.points.value), once: f.once.checked } }); openLibrary(); } catch (er) { toast(er.message); }
    });
    card.addEventListener('change', async (e) => {
      const tr = e.target.closest('tr'); if (!tr) return; const id = Number(tr.dataset.id);
      if (e.target.matches('.pts')) await api(`/api/admin/library/${id}`, { method: 'PATCH', json: { points: Number(e.target.value) } });
      if (e.target.matches('.once')) await api(`/api/admin/library/${id}`, { method: 'PATCH', json: { once: e.target.checked } });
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

init();
