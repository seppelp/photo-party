// Bilder: Speichern (EXIF/GPS wird entfernt, Ausrichtung angewendet), Vorschaugrößen, Abfragen.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { readPhotoMeta, exifToWrite, type Venue, withFallbackDate, addJpegDate, readJpegDate, exifLocal } from './exif.ts';
import { db, now, eventDir, DATA_DIR, type EventRow, type Guest } from './db.ts';

sharp.cache(false);
sharp.concurrency(1);

export const SIZES = { full: 'jpg', preview: 'webp', thumb: 'webp' } as const;
export type Size = keyof typeof SIZES;
export const MAX_UPLOAD = 40 * 1024 * 1024;
/** „Teilen“ speichert in voller Auflösung bis zu dieser Kantenlänge (deckt Handys und die meisten Kameras ab). */
export const FULL_EDGE = 8000;

/* ---------- Verarbeitungs-Warteschlange ----------
 * Höchstens PROCESS_SLOTS Bilder gleichzeitig (Speicher: ein 48-MP-Foto braucht dekodiert ~150 MB).
 * Reihenfolge: zuerst Vorrang (Bingo-Fotos, Fotobox, Titelbild), dann reihum je Feier –
 * ein Massen-Upload auf Feier A bremst Feier B nicht aus.
 */
const SLOTS = Math.max(1, Number(process.env.PROCESS_SLOTS ?? 3));
let running = 0;
let seq = 0;
interface Waiter { prio: number; eventId: number; seq: number; go: () => void }
const waiting: Waiter[] = [];
const lastServed = new Map<number, number>();
function nextWaiter(): Waiter | undefined {
  if (!waiting.length) return undefined;
  const best = Math.max(...waiting.map((w) => w.prio));
  const cands = waiting.filter((w) => w.prio === best);
  // Feier, die am längsten nicht dran war; innerhalb der Feier der älteste Auftrag
  cands.sort((a, b) => (lastServed.get(a.eventId) ?? 0) - (lastServed.get(b.eventId) ?? 0) || a.seq - b.seq);
  const w = cands[0];
  waiting.splice(waiting.indexOf(w), 1);
  return w;
}
async function slot<T>(eventId: number, prio: number, fn: () => Promise<T>): Promise<T> {
  // Ein frei werdender Platz wird direkt übergeben (running bleibt gleich), damit sich niemand dazwischendrängt
  if (running >= SLOTS) await new Promise<void>((go) => waiting.push({ prio, eventId, seq: seq++, go }));
  else running++;
  lastServed.set(eventId, ++seq);
  try { return await fn(); } finally {
    const w = nextWaiter();
    if (w) w.go(); else running--;
  }
}
export const queueStats = () => ({ running, waiting: waiting.length, slots: SLOTS });

export const fileFor = (eventId: number, size: Size, file: string) => path.join(eventDir(eventId), size, `${file}.${SIZES[size]}`);

export const videoFile = (eventId: number, file: string) => path.join(eventDir(eventId), 'video', `${file}.mp4`);
export const playFile = (eventId: number, file: string) => path.join(eventDir(eventId), 'play', `${file}.mp4`);
/** Datei zum Herunterladen: Foto in voller Größe bzw. Video im Original. */
export const originalFile = (eventId: number, p: { file: string; video?: string | null }) => p.video ? videoFile(eventId, p.file) : fileFor(eventId, 'full', p.file);

/** Schreibt full/preview/thumb. In die Originaldatei (full) kommen nur ausgewählte Metadaten zurück: Aufnahmedatum
 *  und Kamera immer, der Aufnahmeort nur im Umkreis von venue (siehe exif.ts). Vorschau und Thumbnail haben keine.
 *  oriented = der Browser hat das Bild schon gedreht (EXIF-Orientierung nicht noch einmal anwenden). */
export async function renderImage(buf: Buffer, eventId: number, maxEdge: number, prio = 0, opts: { oriented?: boolean; venue?: Venue | null; uploadedAt?: Date; quality?: number } = {}): Promise<{ file: string; width: number; height: number; bytes: number; gpsKept: boolean }> {
  return slot(eventId, prio, async () => {
    const file = crypto.randomBytes(12).toString('hex');
    const input = sharp(buf, { failOn: 'none', limitInputPixels: 120_000_000 });
    const meta = readPhotoMeta((await input.metadata().catch(() => null))?.exif);
    // Ohne Aufnahmedatum der Kamera gilt die Upload-Zeit (Fotos sortieren sich in Handy-Galerien sonst falsch ein)
    const keep = opts.uploadedAt ? withFallbackDate(exifToWrite(meta, opts.venue ?? null), opts.uploadedAt) : exifToWrite(meta, opts.venue ?? null);
    const base = opts.oriented ? input : input.rotate();
    const dir = eventDir(eventId);
    for (const s of Object.keys(SIZES)) fs.mkdirSync(path.join(dir, s), { recursive: true });
    let fullImg = base.clone().resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true });
    if (keep) fullImg = fullImg.withExif(keep.exif as any);
    const full = await fullImg.jpeg({ quality: opts.quality ?? 88, chromaSubsampling: '4:4:4' }).toBuffer({ resolveWithObject: true });
    fs.writeFileSync(fileFor(eventId, 'full', file), full.data);
    await sharp(full.data).resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toFile(fileFor(eventId, 'preview', file));
    await sharp(full.data).resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true }).webp({ quality: 72 }).toFile(fileFor(eventId, 'thumb', file));
    return { file, width: full.info.width, height: full.info.height, bytes: full.data.length, gpsKept: !!keep?.gpsKept };
  });
}

export function removeFiles(eventId: number, file: string): void {
  for (const s of Object.keys(SIZES) as Size[]) fs.rmSync(fileFor(eventId, s, file), { force: true });
  for (const f of [videoFile(eventId, file), playFile(eventId, file)]) fs.rmSync(f, { force: true });
}

export interface PhotoInput { full?: boolean; guest: Guest | null; source: 'guest' | 'box'; taskId: number | null; hash: string | null; takenAt: string | null; origin?: string | null; comment?: string | null; value?: number | null; person?: { name: string; key: string; guestId: number; pairKey: string } | null; challengeId?: number | null; card?: { text: string; key: string | null } | null; oriented?: boolean }

/** Kommentar eines Gastes: Steuerzeichen raus, Leerraum zusammenfassen, max. 280 Zeichen; leer = null. */
export const COMMENT_MAX = 280;
export function cleanComment(c: unknown): string | null {
  if (typeof c !== 'string') return null;
  const s = c.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, COMMENT_MAX);
  return s || null;
}
/** Umkreis um die Location, in dem der Aufnahmeort erhalten bleibt. */
export const VENUE_RADIUS_M = 1000;
export async function savePhoto(ev: EventRow, buf: Buffer, inp: PhotoInput): Promise<{ id: number; duplicate: boolean }> {
  if (inp.hash) {
    const dup = db.prepare('SELECT id FROM photos WHERE event_id = ? AND hash = ?').get(ev.id, inp.hash) as any;
    if (dup) return { id: dup.id, duplicate: true };
  }
  // Vorrang: Bingo-Fotos (der Gast wartet auf seine neue Karte) und die Fotobox
  const s = ev.settings;
  const venue = s.keepGps && s.venueLat !== null && s.venueLon !== null ? { lat: s.venueLat, lon: s.venueLon, radius: VENUE_RADIUS_M } : null;
  // Volle Auflösung und hohe Qualität, wenn der Schalter der Feier es vorsieht; sonst längste Kante der Feier
  const full = !!inp.full && inp.source === 'guest';   // Schalter der Feier: geprüft beim Upload (Teilen / Aufgaben getrennt)
  const r = await renderImage(buf, ev.id, full ? FULL_EDGE : s.maxEdge, inp.taskId || inp.person || inp.challengeId || inp.source === 'box' ? 1 : 0, { oriented: inp.oriented, venue, uploadedAt: new Date(), quality: full ? 92 : 88 });
  const approved = inp.source === 'guest' && ev.settings.premoderate ? 0 : 1;
  try {
    const res = db.prepare(`INSERT INTO photos (event_id, guest_id, source, task_id, file, width, height, bytes, taken_at, created_at, approved, hash, origin, comment, value, person, person_key, person_guest_id, pair_key, challenge_id, card, card_key)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      ev.id, inp.guest?.id ?? null, inp.source, inp.taskId, r.file, r.width, r.height, r.bytes, inp.takenAt, now(), approved, inp.hash, inp.origin ?? null,
      inp.comment ?? null, inp.value ?? null, inp.person?.name ?? null, inp.person?.key ?? null, inp.person?.guestId ?? null, inp.person?.pairKey ?? null, inp.challengeId ?? null, inp.card?.text ?? null, inp.card?.key ?? null);
    return { id: Number(res.lastInsertRowid), duplicate: false };
  } catch (e: any) {
    removeFiles(ev.id, r.file);
    // Gleichzeitig zweimal dasselbe Bild hochgeladen
    const dup = inp.hash ? db.prepare('SELECT id FROM photos WHERE event_id = ? AND hash = ?').get(ev.id, inp.hash) as any : null;
    if (dup) return { id: dup.id, duplicate: true };
    throw e;
  }
}

const SELECT = `SELECT p.id, p.file, p.video, p.duration, p.width, p.height, p.source, p.created_at, p.taken_at, p.hidden, p.approved, p.guest_id,
  p.comment, p.value, p.task_id, p.person, p.card, ch.text AS challenge, COALESCE(g.name, p.guest_name) AS guest, t.text AS task, t.points AS points, t.record AS record, t.unit AS unit
  FROM photos p LEFT JOIN guests g ON g.id = p.guest_id LEFT JOIN tasks t ON t.id = p.task_id LEFT JOIN challenges ch ON ch.id = p.challenge_id`;

export function photoById(eventId: number, id: number): any {
  return db.prepare(`${SELECT} WHERE p.event_id = ? AND p.id = ?`).get(eventId, id);
}

/** Was darf dieser Gast sehen? */
export function visibleToGuest(ev: EventRow, g: Guest, p: any): boolean {
  if (!p || p.hidden) return false;
  if (p.guest_id === g.id) return true;
  if (!p.approved) return false;
  if (p.source === 'box' && !ev.settings.boxVisible) return false;
  return ev.settings.visibility === 'all';
}

/** Galerie für Gäste, neueste zuerst, seitenweise über before=<id>. */
export type Kind = 'all' | 'mine' | 'bingo' | 'shared' | 'video' | 'box';
export function guestPhotos(ev: EventRow, g: Guest, opts: { before?: number; limit?: number; mine?: boolean; after?: number; kind?: Kind }): any[] {
  const limit = Math.min(200, Math.max(1, opts.limit ?? 60));
  const where = ['p.event_id = ?', 'p.hidden = 0'];
  const args: any[] = [ev.id];
  if (opts.mine || ev.settings.visibility === 'own') { where.push('p.guest_id = ?'); args.push(g.id); }
  else {
    where.push('(p.approved = 1 OR p.guest_id = ?)'); args.push(g.id);
    if (!ev.settings.boxVisible) where.push("p.source <> 'box'");
  }
  if (opts.kind) for (const w of kindWhere(opts.kind)) where.push(w);
  if (opts.before) { where.push('p.id < ?'); args.push(opts.before); }
  if (opts.after) { where.push('p.id > ?'); args.push(opts.after); }
  return db.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY p.id DESC LIMIT ?`).all(...args, limit) as any[];
}

/** Fotos, die ein Gast herunterladen darf (für „Auswählen“/„Alle sichern“): sichtbar für ihn und – wenn die Feier den
 *  Download abgeschaltet hat – nur die eigenen. Neueste zuerst, höchstens 5000. */
export function guestDownloadable(ev: EventRow, g: Guest, kind: Kind = 'all', ids?: number[]): any[] {
  const where = ['p.event_id = ?', 'p.hidden = 0'];
  const args: any[] = [ev.id];
  if (kind === 'mine' || ev.settings.visibility === 'own' || !ev.settings.guestDownload) { where.push('p.guest_id = ?'); args.push(g.id); }
  else { where.push('(p.approved = 1 OR p.guest_id = ?)'); args.push(g.id); if (!ev.settings.boxVisible) where.push("p.source <> 'box'"); }
  for (const w of kindWhere(kind)) where.push(w);
  if (ids) { if (!ids.length) return []; where.push(`p.id IN (${ids.map(() => '?').join(',')})`); args.push(...ids); }
  return db.prepare(`SELECT p.id, p.file, p.video, p.bytes, p.source, p.created_at, p.taken_at, COALESCE(g.name, p.guest_name) AS guest FROM photos p
    LEFT JOIN guests g ON g.id = p.guest_id WHERE ${where.join(' AND ')} ORDER BY p.id DESC LIMIT 5000`).all(...args) as any[];
}
/** Aufnahmedatum eines gespeicherten Fotos so, wie es im Bild steht (danach sortieren Foto-Apps).
 *  local = Ortszeit, at = Zeitpunkt (ISO). Fehlt es im Bild: Upload-Zeit. Ergebnis wird zwischengespeichert. */
const dateCache = new Map<string, { local: string; at: string }>();
export function photoDate(eventId: number, p: { file: string; created_at: string; video?: string | null; taken_at?: string | null }): { local: string; at: string } {
  const hit = dateCache.get(p.file); if (hit) return hit;
  let r: { local: string; at: string } | null = null;
  if (!p.video) try {
    const fd = fs.openSync(fileFor(eventId, 'full', p.file), 'r');
    const buf = Buffer.alloc(128 * 1024); const n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
    const d = readJpegDate(buf.subarray(0, n));
    if (d) {
      const off = d.offset ?? exifLocal(new Date(`${d.local}Z`)).offset;
      r = { local: d.local, at: new Date(`${d.local}${off}`).toISOString() };
    }
  } catch { /* Datei fehlt */ }
  if (!r) { const c = new Date((p.video && p.taken_at) || p.created_at), l = exifLocal(c); r = { local: l.date.replace(/^(\d{4}):(\d{2}):(\d{2}) /, '$1-$2-$3T'), at: c.toISOString() }; }
  if (dateCache.size > 20000) dateCache.clear();
  dateCache.set(p.file, r);
  return r;
}
/** Dateiname zum Herunterladen: „2026-12-20_21-14_Lisa_123.jpg“ – sortiert sich überall richtig. */
export function downloadName(p: { id: number; local: string; guest?: string | null; source?: string; video?: string | null }): string {
  const local = p.local.slice(0, 16).replace('T', '_').replace(':', '-');
  const who = (p.source === 'box' ? 'Fotobox' : p.guest ?? 'Gast').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, '-').slice(0, 30) || 'Gast';
  return `${local}_${who}_${p.id}.${p.video ? 'mp4' : 'jpg'}`;
}

/** Filter nach Herkunft: Bingo = Gäste-Foto mit Aufgabe, Geteilt = Gäste-Foto ohne Aufgabe, Fotobox. */
function kindWhere(kind: string): string[] {
  if (kind === 'bingo') return ["p.source = 'guest'", '(p.task_id IS NOT NULL OR p.person IS NOT NULL OR p.challenge_id IS NOT NULL OR p.card IS NOT NULL)'];
  if (kind === 'shared') return ["p.source = 'guest'", 'p.task_id IS NULL', 'p.person IS NULL', 'p.challenge_id IS NULL', 'p.card IS NULL'];
  if (kind === 'video') return ['p.video IS NOT NULL'];
  if (kind === 'box') return ["p.source = 'box'"];
  return [];
}
export function kindCounts(ev: EventRow, g: Guest) {
  const own = ev.settings.visibility === 'own';
  return db.prepare(`SELECT
      SUM(CASE WHEN source = 'guest' AND (task_id IS NOT NULL OR person IS NOT NULL OR challenge_id IS NOT NULL OR card IS NOT NULL) THEN 1 ELSE 0 END) AS bingo,
      SUM(CASE WHEN source = 'guest' AND task_id IS NULL AND person IS NULL AND challenge_id IS NULL AND card IS NULL THEN 1 ELSE 0 END) AS shared,
      SUM(CASE WHEN video IS NOT NULL THEN 1 ELSE 0 END) AS video,
      SUM(CASE WHEN source = 'box' THEN 1 ELSE 0 END) AS box,
      SUM(CASE WHEN guest_id = ? THEN 1 ELSE 0 END) AS mine
    FROM photos WHERE event_id = ? AND hidden = 0 AND (approved = 1 OR guest_id = ?)
      ${own ? 'AND guest_id = ?' : ''} ${ev.settings.boxVisible ? '' : "AND source <> 'box'"}`).get(...(own ? [g.id, ev.id, g.id, g.id] : [g.id, ev.id, g.id]));
}

/** Diashow: alle öffentlich sichtbaren Bilder (unabhängig von visibility=own – die Diashow läuft auf der Leinwand). */
export function slideshowPhotos(ev: EventRow, after = 0, limit = 400): any[] {
  return db.prepare(`${SELECT} WHERE p.event_id = ? AND p.hidden = 0 AND p.approved = 1 ${ev.settings.boxVisible ? '' : "AND p.source <> 'box'"}
    AND p.id > ? ORDER BY p.id DESC LIMIT ?`).all(ev.id, after, limit) as any[];
}

export function adminPhotos(eventId: number, filter: string, before = 0, limit = 120): any[] {
  const where = ['p.event_id = ?']; const args: any[] = [eventId];
  if (filter === 'hidden') where.push('p.hidden = 1');
  else if (filter === 'pending') where.push('p.approved = 0 AND p.hidden = 0');
  else if (filter === 'box' || filter === 'bingo' || filter === 'shared' || filter === 'video') where.push(...kindWhere(filter));
  if (before) { where.push('p.id < ?'); args.push(before); }
  return db.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY p.id DESC LIMIT ?`).all(...args, Math.min(500, limit)) as any[];
}

export function setPhotoFlags(eventId: number, id: number, b: { hidden?: boolean; approved?: boolean; comment?: string }): boolean {
  const p = db.prepare('SELECT id FROM photos WHERE event_id = ? AND id = ?').get(eventId, id);
  if (!p) return false;
  if (typeof b.hidden === 'boolean') db.prepare('UPDATE photos SET hidden = ? WHERE id = ?').run(Number(b.hidden), id);
  if (typeof b.approved === 'boolean') db.prepare('UPDATE photos SET approved = ? WHERE id = ?').run(Number(b.approved), id);
  if (typeof b.comment === 'string') db.prepare('UPDATE photos SET comment = ? WHERE id = ?').run(cleanComment(b.comment), id);
  return true;
}

export function deletePhoto(eventId: number, id: number): boolean {
  const p = db.prepare('SELECT file FROM photos WHERE event_id = ? AND id = ?').get(eventId, id) as any;
  if (!p) return false;
  db.prepare('DELETE FROM photos WHERE id = ?').run(id);
  removeFiles(eventId, p.file);
  return true;
}

export function eventStats(eventId: number) {
  return db.prepare(`SELECT COUNT(*) AS photos, COALESCE(SUM(bytes + play_bytes), 0) AS bytes,
    SUM(CASE WHEN video IS NOT NULL THEN 1 ELSE 0 END) AS videos, COALESCE(SUM(CASE WHEN video IS NOT NULL THEN bytes + play_bytes END), 0) AS video_bytes,
    SUM(CASE WHEN hidden = 1 THEN 1 ELSE 0 END) AS hidden,
    SUM(CASE WHEN approved = 0 AND hidden = 0 THEN 1 ELSE 0 END) AS pending,
    SUM(CASE WHEN source = 'box' THEN 1 ELSE 0 END) AS box
    FROM photos WHERE event_id = ?`).get(eventId);
}

/* ---------- Selfies (Profilbild der Gäste) ----------
   Quadratisch 320 px, WebP, ohne Metadaten; liegt unter events/<id>/avatar/ und gehört nicht zur Galerie. */
export const avatarFile = (eventId: number, file: string) => path.join(eventDir(eventId), 'avatar', `${file}.webp`);
export async function saveAvatar(eventId: number, buf: Buffer): Promise<string> {
  const file = crypto.randomBytes(12).toString('hex');
  fs.mkdirSync(path.join(eventDir(eventId), 'avatar'), { recursive: true });
  await sharp(buf, { failOn: 'none', limitInputPixels: 120_000_000 }).rotate()
    .resize({ width: 320, height: 320, fit: 'cover', position: 'attention' }).webp({ quality: 80 }).toFile(avatarFile(eventId, file));
  return file;
}
export function setGuestAvatar(eventId: number, guestId: number, file: string | null): void {
  const old = (db.prepare('SELECT avatar FROM guests WHERE id = ? AND event_id = ?').get(guestId, eventId) as any)?.avatar;
  db.prepare('UPDATE guests SET avatar = ? WHERE id = ? AND event_id = ?').run(file, guestId, eventId);
  if (old && old !== file) fs.rmSync(avatarFile(eventId, old), { force: true });
}


/** Einmalig für vorhandene Fotos: fehlendes Aufnahmedatum = Upload-Zeit (created_at) ins Original eintragen,
 *  ohne das Bild neu zu berechnen. Läuft im Hintergrund; eine Markierungsdatei verhindert Wiederholungen. */
export async function backfillPhotoDates(): Promise<{ checked: number; fixed: number }> {
  const mark = path.join(DATA_DIR, '.exif-dates-v1');
  if (fs.existsSync(mark)) return { checked: 0, fixed: 0 };
  let checked = 0, fixed = 0;
  for (const p of db.prepare('SELECT id, event_id, file, created_at FROM photos WHERE video IS NULL').all() as any[]) {
    checked++;
    const f = fileFor(p.event_id, 'full', p.file);
    try {
      const out = addJpegDate(fs.readFileSync(f), new Date(p.created_at));
      if (!out) continue;
      fs.writeFileSync(`${f}.tmp`, out); fs.renameSync(`${f}.tmp`, f); dateCache.delete(p.file);
      db.prepare('UPDATE photos SET bytes = ? WHERE id = ?').run(out.length, p.id);
      fixed++;
    } catch { /* Datei fehlt: überspringen */ }
    if (checked % 200 === 0) await new Promise((r) => setImmediate(r));
  }
  fs.writeFileSync(mark, `${new Date().toISOString()} geprüft ${checked}, ergänzt ${fixed}\n`);
  return { checked, fixed };
}
