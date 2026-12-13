// Gemeinsame Helfer für Gäste-Seite, Diashow und Verwaltung.
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export async function api(path, opts = {}) {
  const init = { method: opts.method ?? 'GET', headers: { 'X-Party': '1', ...(opts.headers ?? {}) }, credentials: 'same-origin' };
  if (opts.json !== undefined) { init.body = JSON.stringify(opts.json); init.headers['Content-Type'] = 'application/json'; }
  else if (opts.body !== undefined) init.body = opts.body;
  const r = await fetch(path, init);
  let data = null;
  try { data = await r.json(); } catch { /* kein JSON */ }
  if (!r.ok) { const e = new Error(data?.error ?? `Fehler ${r.status}`); e.status = r.status; throw e; }
  return data;
}

export function applyTheme(theme, root = document.documentElement) {
  if (!theme) return;
  for (const k of ['primary', 'accent', 'bg', 'text']) if (theme[k]) root.style.setProperty(`--${k}`, theme[k]);
  root.style.setProperty('--on-primary', contrastText(theme.primary));
  document.body.classList.remove('font-elegant', 'font-modern', 'font-verspielt');
  document.body.classList.add(`font-${theme.font ?? 'elegant'}`);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme.primary;
}

export function contrastText(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? '');
  if (!m) return '#fff';
  const [r, g, b] = m.slice(1).map((x) => { const c = parseInt(x, 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? '#1d1a18' : '#ffffff';
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function timeAgo(iso) {
  const d = new Date(iso); const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return 'gerade eben';
  if (s < 3600) return `vor ${Math.floor(s / 60)} Min.`;
  if (s < 86400 && d.getDate() === new Date().getDate()) return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' Uhr';
  return d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

let toastTimer;
export function toast(msg, ms = 3200) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

/** Schließt Dialoge über [data-close] und über einen echten Klick auf den Hintergrund.
 *  Wer im Dialog die Maus drückt (z. B. Text markiert) und erst daneben loslässt, schließt ihn NICHT. */
export function wireDialogs() {
  for (const d of document.querySelectorAll('dialog')) {
    const outside = (e) => {
      const r = d.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let downOutside = false;
    d.addEventListener('pointerdown', (e) => { downOutside = e.target === d && outside(e); });
    d.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) { d.close(); return; }
      if (downOutside && e.target === d && outside(e)) d.close();
      downOutside = false;
    });
  }
}
