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
  if (!r.ok) { const e = new Error(data?.error ?? `Fehler ${r.status}`); e.status = r.status; e.data = data; throw e; }
  return data;
}

/* ---------- Farben ableiten: Feierfarben → gut lesbare Töne je Modus (OKLCH) ----------
 * Die vier Feierfarben sind nur Eingaben. Für hell und dunkel werden Helligkeit/Sättigung begrenzt,
 * damit jede Feier in beiden Modi genug Kontrast hat (z. B. wird eine dunkle Hauptfarbe im Dunkelmodus aufgehellt). */
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
export function hexToOklch(hex) {
  const h = /^#?([0-9a-f]{6})$/i.exec(hex ?? '')?.[1] ?? '7a5c4f';
  const [r, g, b] = [0, 2, 4].map((i) => lin(parseInt(h.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}
export function oklchToHex([L, C, H]) {
  const A = C * Math.cos(H), B = C * Math.sin(H);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3;
  const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
  return '#' + rgb.map((v) => Math.round(Math.min(1, Math.max(0, gam(v))) * 255).toString(16).padStart(2, '0')).join('');
}
const tone = (hex, { minL = 0, maxL = 1, maxC = 0.37 } = {}) => {
  const [L, C, H] = hexToOklch(hex);
  return oklchToHex([Math.min(maxL, Math.max(minL, L)), Math.min(C, maxC), H]);
};

export function deriveTheme(t = {}) {
  const P = t.primary || '#7a5c4f', A = t.accent || '#c9a27e';
  const darkBase = hexToOklch(P)[1] < 0.03 ? A : P; // Schwarz/Grau als Hauptfarbe → im Dunkeln den Akzent nehmen
  const accL = tone(P, { maxL: 0.52 });
  return {
    '--party-primary': P, '--party-accent': A, '--party-bg': t.bg || '#faf7f2', '--party-text': t.text || '#2e2723',
    '--p-accent-l': accL, '--p-on-accent-l': contrastText(accL),
    '--p-accent-d': tone(darkBase, { minL: 0.74, maxL: 0.86, maxC: 0.15 }), '--p-on-accent-d': '#15110f',
    '--p-accent2-l': tone(A, { minL: 0.62, maxL: 0.85 }),
    '--p-accent2-text-l': tone(A, { maxL: 0.48 }),
    '--p-accent2-d': tone(A, { minL: 0.76, maxC: 0.14 }),
    '--p-bg-l': tone(t.bg || '#faf7f2', { minL: 0.955, maxC: 0.025 }),
    '--p-text-l': tone(t.text || '#2e2723', { maxL: 0.30, maxC: 0.04 }),
    '--p-hue-tint': darkBase,
  };
}

let themeColorFrom = null;
export function applyTheme(theme, root = document.documentElement) {
  if (!theme) return;
  const v = deriveTheme(theme);
  for (const [k, val] of Object.entries(v)) root.style.setProperty(k, val);
  if (root === document.documentElement) {
    document.body.classList.remove('font-elegant', 'font-modern', 'font-verspielt');
    document.body.classList.add(`font-${theme.font ?? 'elegant'}`);
    themeColorFrom = v; syncThemeColor();
  }
}
/** <meta name="theme-color"> folgt dem Hintergrund (wirkt auf dem Handy wie eine native App). */
export function syncThemeColor() {
  const meta = document.querySelector('meta[name="theme-color"]'); if (!meta) return;
  const dark = document.documentElement.dataset.theme === 'dark';
  const isAdmin = document.body?.classList.contains('admin');
  meta.content = isAdmin ? (dark ? '#111113' : '#fbfbfa') : dark ? '#131110' : (themeColorFrom?.['--p-bg-l'] ?? '#faf7f2');
}
document.addEventListener('themechange', syncThemeColor);

/** Inline-SVG-Icon aus dem Sprite. */
export const icon = (name, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="/shared/icons.svg#i-${name}"/></svg>`;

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
