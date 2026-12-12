// Abgleich mit der Fotobox-Galerie: Die Box lädt wie gewohnt nur per FTP (z. B. all-inkl) hoch.
// Diese Seite liest regelmäßig die Galerie-Übersicht (index.php listet alle Bilder als Links auf .../images/<name>.jpg)
// und übernimmt neue Bilder als Fotobox-Fotos. Bereits gesehene Dateinamen merkt sie sich in box_seen –
// auch gelöschte Fotos kommen dadurch nicht wieder.
import crypto from 'node:crypto';
import { db, now, eventById, boxGalleryAllowed, type EventRow } from './db.ts';
import { savePhoto, MAX_UPLOAD } from './photos.ts';

db.exec(`CREATE TABLE IF NOT EXISTS box_seen (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  photo_id INTEGER,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (event_id, name)
)`);

export interface SyncStatus { running: boolean; lastRun: string | null; lastOk: string | null; found: number; imported: number; pending: number; error: string | null }
const status = new Map<number, SyncStatus>();
const INTERVAL_MS = Math.max(15, Number(process.env.BOX_SYNC_SECONDS ?? 60)) * 1000;
const PER_RUN = 40;           // höchstens so viele neue Bilder je Durchlauf (Rest beim nächsten Mal)
const NAME_RE = /^[A-Za-z0-9._-]{1,120}\.(?:jpe?g|png|webp)$/i;
const UA = 'party-fotos-sync/1';

export const syncStatus = (eventId: number): SyncStatus =>
  status.get(eventId) ?? { running: false, lastRun: null, lastOk: null, found: 0, imported: 0, pending: 0, error: null };

async function fetchLimited(url: string, limit: number, timeoutMs: number): Promise<{ type: string; body: Buffer }> {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`HTTP ${r.status} bei ${new URL(url).pathname}`);
  const len = Number(r.headers.get('content-length') ?? 0);
  if (len > limit) throw new Error('Datei zu groß');
  const body = Buffer.from(await r.arrayBuffer());
  if (body.length > limit) throw new Error('Datei zu groß');
  return { type: r.headers.get('content-type') ?? '', body };
}

/** Dateinamen aller Bilder, die die Galerie-Seite unter <galerie>/images/ verlinkt (in Reihenfolge des Namens = Aufnahmezeit). */
export function parseGallery(html: string, galleryUrl: string): string[] {
  const base = new URL('images/', galleryUrl).href;
  const names = new Set<string>();
  for (const m of html.matchAll(/(?:href|src|data-src)\s*=\s*["']([^"']+)["']/gi)) {
    let abs: string;
    try { abs = new URL(m[1].replace(/&amp;/g, '&'), galleryUrl).href; } catch { continue; }
    if (!abs.startsWith(base)) continue;
    const name = decodeURIComponent(abs.slice(base.length).split(/[?#]/)[0]);
    if (NAME_RE.test(name)) names.add(name);
  }
  return [...names].sort();
}

/** Photobooth benennt Bilder JJJJMMTT_hhmmss.jpg (Ortszeit der Box). */
export function takenFromName(name: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/.exec(name);
  if (!m) return null;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`); // Zeitzone des Containers (TZ=Europe/Berlin)
  return isNaN(d.getTime()) ? null : d.toISOString();
}

export async function syncEvent(ev: EventRow, onPhoto: (photoId: number) => void): Promise<SyncStatus> {
  const st = syncStatus(ev.id);
  if (st.running) return st;
  const url = ev.settings.boxGalleryUrl;
  if (!url || !boxGalleryAllowed(url)) return st;
  st.running = true; st.lastRun = now(); status.set(ev.id, st);
  try {
    const page = await fetchLimited(url, 5 * 1024 * 1024, 20000);
    const names = parseGallery(page.body.toString('utf8'), url);
    const seen = new Set((db.prepare('SELECT name FROM box_seen WHERE event_id = ?').all(ev.id) as any[]).map((r) => r.name));
    const todo = names.filter((n) => !seen.has(n));
    st.found = names.length; st.pending = todo.length;
    const mark = db.prepare('INSERT OR REPLACE INTO box_seen (event_id, name, photo_id, seen_at) VALUES (?, ?, ?, ?)');
    let imported = 0;
    for (const name of todo.slice(0, PER_RUN)) {
      const img = await fetchLimited(new URL(`images/${encodeURIComponent(name)}`, url).href, MAX_UPLOAD, 60000);
      if (!/^image\//.test(img.type)) { mark.run(ev.id, name, null, now()); continue; }
      const hash = crypto.createHash('sha256').update(img.body).digest('hex');
      let saved: { id: number; duplicate: boolean } | null = null;
      try { saved = await savePhoto(eventById(ev.id) ?? ev, img.body, { guest: null, source: 'box', taskId: null, hash, takenAt: takenFromName(name), origin: name }); }
      catch { /* unlesbares Bild: merken und überspringen */ }
      mark.run(ev.id, name, saved?.id ?? null, now());
      if (saved && !saved.duplicate) { imported++; onPhoto(saved.id); }
      st.pending--;
    }
    st.imported += imported; st.lastOk = now(); st.error = null;
  } catch (e) {
    st.error = (e as Error).message;
  } finally {
    st.running = false;
  }
  return st;
}

/** Alle aktiven Feiern mit Galerie-Link reihum abgleichen. */
export function startBoxSync(onPhoto: (eventId: number, photoId: number) => void): void {
  const tick = async () => {
    const evs = db.prepare(`SELECT id FROM events WHERE archived = 0 AND json_extract(settings, '$.boxGalleryUrl') <> ''`).all() as any[];
    for (const { id } of evs) {
      const ev = eventById(id);
      if (ev) await syncEvent(ev, (pid) => onPhoto(id, pid)).catch(() => {});
    }
  };
  setTimeout(tick, 5000).unref();
  setInterval(tick, INTERVAL_MS).unref();
}
