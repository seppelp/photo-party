// Videos: Upload in Teilen (fortsetzbar), Aufbereiten mit ffmpeg, Platz je Feier.
//   video/<file>.mp4  Original ohne Metadaten (Aufnahmeort weg, Datum bleibt) – Bild und Ton unverändert, zum Herunterladen
//   play/<file>.mp4   nur wenn nötig: H.264 bis 1920 px, läuft in jedem Browser (iPhone-HEVC, HDR und 4K tun das nicht)
//   preview/, thumb/  Standbild wie bei Fotos
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import sharp from 'sharp';
import { db, now, eventDir, DATA_DIR, type EventRow, type Guest } from './db.ts';
import { fileFor, videoFile, playFile, removeFiles } from './photos.ts';

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg';
export const videosAvailable = (() => { try { return spawnSync(FFMPEG, ['-version'], { stdio: 'ignore' }).status === 0; } catch { return false; } })();
/** Größter Teil je Anfrage (der Browser schickt 8 MB). */
export const MAX_PART = 16 * 1024 * 1024;
const GB = 1e9;
/** So viel bleibt auf der Platte immer frei: Datenbank und Fotos liegen auf demselben Laufwerk. */
const DISK_RESERVE = 5 * GB;

export class VideoError extends Error {
  status: number;
  constructor(status: number, msg: string) { super(msg); this.status = status; }
}

/* ---------- Platz ---------- */
export function videoUsage(eventId: number): { count: number; bytes: number } {
  const p = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes + play_bytes), 0) AS b FROM photos WHERE event_id = ? AND video IS NOT NULL').get(eventId) as any;
  return { count: p.n, bytes: p.b };
}
const openBytes = (eventId: number) => (db.prepare('SELECT COALESCE(SUM(size), 0) AS b FROM video_uploads WHERE event_id = ?').get(eventId) as any).b as number;

/* ---------- Upload in Teilen ---------- */
export interface VideoUpload { id: string; event_id: number; guest_id: number; hash: string; size: number }
const partFile = (u: { id: string; event_id: number }) => path.join(eventDir(u.event_id), 'tmp', `${u.id}.part`);
const partSize = (u: VideoUpload) => { try { return fs.statSync(partFile(u)).size; } catch { return 0; } };
const busy = new Set<string>();

export function startVideo(ev: EventRow, g: Guest, b: any): { id: string; offset: number } | { duplicate: number } {
  if (!videosAvailable) throw new VideoError(400, 'Videos sind auf diesem Server nicht eingerichtet');
  const size = Number(b?.size), hash = String(b?.hash ?? '');
  if (!Number.isSafeInteger(size) || size < 1000 || !/^[0-9a-f]{64}$/.test(hash)) throw new VideoError(400, 'Ungültige Eingabe');
  const dup = db.prepare('SELECT id FROM photos WHERE event_id = ? AND hash = ?').get(ev.id, hash) as any;
  if (dup) return { duplicate: dup.id };
  // Abgebrochener Upload desselben Videos: dort weitermachen
  const old = db.prepare('SELECT * FROM video_uploads WHERE event_id = ? AND guest_id = ? AND hash = ? AND size = ?').get(ev.id, g.id, hash, size) as unknown as VideoUpload | undefined;
  if (old) {
    db.prepare('UPDATE video_uploads SET updated_at = ? WHERE id = ?').run(now(), old.id);
    return { id: old.id, offset: partSize(old) };
  }
  const max = ev.settings.videoMaxGb * GB;
  if (videoUsage(ev.id).bytes + openBytes(ev.id) + size > max) throw new VideoError(413, `Der Platz für Videos ist voll (${ev.settings.videoMaxGb} GB)`);
  const fsst = fs.statfsSync(DATA_DIR);
  // Beim Aufbereiten liegt das Video kurz doppelt auf der Platte
  if (fsst.bavail * fsst.bsize - openBytes(ev.id) - size * 2 < DISK_RESERVE) throw new VideoError(413, 'Auf dem Server ist gerade zu wenig Platz für dieses Video');
  const u = { id: crypto.randomBytes(12).toString('hex'), event_id: ev.id };
  fs.mkdirSync(path.dirname(partFile(u)), { recursive: true });
  fs.writeFileSync(partFile(u), '');
  db.prepare('INSERT INTO video_uploads (id, event_id, guest_id, hash, size, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(u.id, ev.id, g.id, hash, size, now());
  return { id: u.id, offset: 0 };
}
function uploadOf(ev: EventRow, g: Guest, id: string): VideoUpload {
  const u = db.prepare('SELECT * FROM video_uploads WHERE id = ? AND event_id = ? AND guest_id = ?').get(id, ev.id, g.id) as unknown as VideoUpload | undefined;
  if (!u) throw new VideoError(410, 'Upload abgelaufen – bitte das Video noch einmal auswählen');
  return u;
}
/** Hängt einen Teil an. Passt die Stelle nicht (z. B. Teil kam nach einem Funkloch doch an), bleibt alles, wie es ist;
 *  die Antwort nennt immer, wie viel schon da ist – der Browser macht dort weiter. */
export async function appendVideo(ev: EventRow, g: Guest, id: string, offset: number, body: Readable): Promise<number> {
  const u = uploadOf(ev, g, id);
  if (busy.has(id)) throw new VideoError(503, 'Upload läuft noch');
  const have = partSize(u);
  if (offset !== have) { body.resume(); return have; }
  busy.add(id);
  try {
    let left = Math.min(MAX_PART, u.size - have);
    const limit = new Transform({ transform(c: Buffer, _e, cb) { left -= c.length; if (left < 0) cb(new VideoError(413, 'Teil zu groß')); else cb(null, c); } });
    await pipeline(body, limit, fs.createWriteStream(partFile(u), { flags: 'a' }));
    db.prepare('UPDATE video_uploads SET updated_at = ? WHERE id = ?').run(now(), id);
    return partSize(u);
  } finally { busy.delete(id); }
}
function dropUpload(u: { id: string; event_id: number }): void {
  db.prepare('DELETE FROM video_uploads WHERE id = ?').run(u.id);
  fs.rmSync(partFile(u), { force: true });
}
/** Alles da: aufbereiten und als Eintrag in die Galerie. */
export async function finishVideo(ev: EventRow, g: Guest, id: string): Promise<{ id: number; duplicate: boolean }> {
  const u = uploadOf(ev, g, id);
  if (busy.has(id)) throw new VideoError(503, 'Video wird schon verarbeitet');
  if (partSize(u) > u.size) { dropUpload(u); throw new VideoError(410, 'Upload fehlerhaft – bitte das Video noch einmal auswählen'); }
  if (partSize(u) !== u.size) throw new VideoError(503, 'Es fehlen noch Teile');
  busy.add(id);
  try {
    const file = crypto.randomBytes(12).toString('hex');
    let r;
    try { r = await prepSlot(() => prepareVideo(ev.id, partFile(u), file)); }
    catch (e) {
      console.error('Video nicht lesbar:', (e as Error).message);
      removeFiles(ev.id, file); dropUpload(u);
      throw new VideoError(422, 'Dieses Video konnte nicht gelesen werden');
    }
    try {
      const res = db.prepare(`INSERT INTO photos (event_id, guest_id, source, file, width, height, bytes, taken_at, created_at, approved, hash, video, duration)
        VALUES (?, ?, 'guest', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(ev.id, g.id, file, r.width, r.height, r.bytes, r.at, now(), ev.settings.premoderate ? 0 : 1, u.hash, r.convert ? 'convert' : 'ok', r.duration);
      dropUpload(u);
      const pid = Number(res.lastInsertRowid);
      if (r.convert) queueConvert(pid);
      return { id: pid, duplicate: false };
    } catch (e) {
      removeFiles(ev.id, file); dropUpload(u);
      const dup = db.prepare('SELECT id FROM photos WHERE event_id = ? AND hash = ?').get(ev.id, u.hash) as any;
      if (dup) return { id: dup.id, duplicate: true };
      throw e;
    }
  } finally { busy.delete(id); }
}

/* ---------- ffmpeg ---------- */
// Nur lokale Dateien und übliche Videoformate – keine Playlisten, die auf andere Dateien oder Adressen zeigen
const INPUT = ['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov,mp4,matroska,webm,avi,mpegts,mpeg'];
function ff(args: string[], timeoutMs: number, okCodes = [0]): Promise<{ out: Buffer; log: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-nostdin', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    // Der Server soll flott bleiben: ffmpeg bekommt nur übrige Rechenzeit und wird bei Speichernot zuerst beendet
    if (p.pid) {
      try { os.setPriority(p.pid, 15); } catch { /* egal */ }
      try { fs.writeFileSync(`/proc/${p.pid}/oom_score_adj`, '1000'); } catch { /* kein Linux */ }
    }
    const out: Buffer[] = []; let log = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (c) => out.push(c));
    p.stderr.on('data', (c) => { if (log.length < 200_000) log += c; });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code, sig) => {
      clearTimeout(t);
      if (code !== null && okCodes.includes(code)) resolve({ out: Buffer.concat(out), log });
      else reject(new Error(`ffmpeg ${sig ?? code}: ${log.trim().split('\n').slice(-2).join(' | ')}`));
    });
  });
}

export interface VideoInfo { duration: number; codec: string; audio: string | null; edge: number; sdr420: boolean; hdr: boolean; at: string | null }
/** Liest die Angaben, die „ffmpeg -i“ ausgibt. */
export function parseInfo(log: string): VideoInfo | null {
  const line = log.split('\n').find((l) => /Stream #0:\d+.*: Video: /.test(l) && !/attached pic/.test(l));
  const size = line && /, (\d{2,5})x(\d{2,5})\b/.exec(line);
  if (!line || !size) return null;
  const d = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(log);
  let at: string | null = null;
  for (const m of [/com\.apple\.quicktime\.creationdate\s*: (\S+)/.exec(log), /creation_time\s*: (\S+)/.exec(log)]) {
    const t = m ? Date.parse(m[1].replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) : NaN;
    // Kameras ohne gestellte Uhr schreiben 1904/1970
    if (!at && Number.isFinite(t) && t > Date.UTC(2000, 0) && t < Date.now() + 864e5) at = new Date(t).toISOString();
  }
  return {
    duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0,
    codec: /: Video: (\w+)/.exec(line)![1], audio: /Stream #0:\d+.*: Audio: (\w+)/.exec(log)?.[1] ?? null,
    edge: Math.max(Number(size[1]), Number(size[2])), sdr420: /\byuvj?420p\b/.test(line), hdr: /arib-std-b67|smpte2084/.test(line), at,
  };
}
const TONEMAP = ',zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv';
const scale = (edge: number, hdr: boolean) => `scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2${hdr ? TONEMAP : ''}`;
const h264 = (hdr: boolean) => ['-vf', `${scale(1920, hdr)},format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-threads', '2', '-c:a', 'aac', '-b:a', '160k', '-ac', '2'];

export async function prepareVideo(eventId: number, src: string, file: string): Promise<{ width: number; height: number; bytes: number; duration: number; at: string; convert: boolean }> {
  const info = parseInfo((await ff([...INPUT, '-i', src], 60_000, [0, 1])).log);
  if (!info) throw new Error('keine Videospur');
  for (const d of ['video', 'play', 'preview', 'thumb']) fs.mkdirSync(path.join(eventDir(eventId), d), { recursive: true });
  // Ohne Aufnahmedatum gilt wie bei Fotos die Upload-Zeit
  const at = info.at ?? now();
  const dst = videoFile(eventId, file);
  const pack = (codec: string[]) => ff(['-threads', '2', ...INPUT, '-i', src, '-map', '0:V:0', '-map', '0:a:0?', ...codec, '-map_metadata', '-1', '-map_chapters', '-1',
    '-metadata', `creation_time=${at}`, '-movflags', '+faststart', '-f', 'mp4', dst], 2 * 3600_000);
  const copy = ['-c:v', 'copy', ...(info.codec === 'hevc' ? ['-tag:v', 'hvc1'] : [])];
  let converted = false;
  // Umpacken ohne Neuberechnung; passt der Ton (oder das Bild) nicht in MP4, wird nur das Nötige umgerechnet
  try { await pack([...copy, '-c:a', 'copy']); }
  catch {
    try { await pack([...copy, '-c:a', 'aac', '-b:a', '192k']); }
    catch { await pack(h264(info.hdr)); converted = true; }
  }
  const still = (ss: number, hdr: boolean) => ff(['-threads', '2', ...INPUT, '-ss', String(ss), '-i', dst, '-map', '0:V:0', '-frames:v', '1', '-vf', scale(1600, hdr), '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], 120_000).then((r) => { if (!r.out.length) throw new Error('kein Standbild'); return r.out; });
  const hdr = info.hdr && !converted;
  const png = await still(Math.min(1, info.duration / 2), hdr).catch(() => still(0, false));
  const pre = await sharp(png).webp({ quality: 80 }).toFile(fileFor(eventId, 'preview', file));
  await sharp(png).resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true }).webp({ quality: 72 }).toFile(fileFor(eventId, 'thumb', file));
  const plays = converted || (info.codec === 'h264' && info.sdr420 && info.edge <= 1920 && (!info.audio || info.audio === 'aac' || info.audio === 'mp3'));
  return { width: pre.width, height: pre.height, bytes: fs.statSync(dst).size, duration: info.duration, at, convert: !plays };
}

/* ---------- Warteschlangen: Aufbereiten (kurz) geht vor, Umrechnen (lang) läuft einzeln im Hintergrund ---------- */
function slots(n: number) {
  let running = 0; const waiting: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (running >= n) await new Promise<void>((go) => waiting.push(go)); else running++;
    try { return await fn(); } finally { const w = waiting.shift(); if (w) w(); else running--; }
  };
}
const prepSlot = slots(2), convertSlot = slots(1);
let onReady: (eventId: number, photoId: number) => void = () => {};

export function queueConvert(photoId: number): Promise<void> {
  return convertSlot(async () => {
    const row = () => db.prepare('SELECT id, event_id, file FROM photos WHERE id = ?').get(photoId) as any;
    const p = row(); if (!p) return;                       // inzwischen gelöscht
    const src = videoFile(p.event_id, p.file), dst = playFile(p.event_id, p.file), tmp = `${dst}.tmp`;
    let state = 'ok', bytes = 0;
    try {
      const info = parseInfo((await ff([...INPUT, '-i', src], 60_000, [0, 1])).log);
      const run = (hdr: boolean) => ff(['-threads', '2', ...INPUT, '-i', src, '-map', '0:V:0', '-map', '0:a:0?', ...h264(hdr), '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', tmp], 4 * 3600_000);
      await run(!!info?.hdr).catch((e) => { if (info?.hdr) return run(false); throw e; });
      if (!row()) { fs.rmSync(tmp, { force: true }); return; }
      fs.renameSync(tmp, dst); bytes = fs.statSync(dst).size;
    } catch (e) {
      console.error(`Video ${photoId} nicht umgerechnet:`, (e as Error).message);
      fs.rmSync(tmp, { force: true }); state = 'fail';     // abgespielt wird dann das Original
    }
    db.prepare('UPDATE photos SET video = ?, play_bytes = ? WHERE id = ?').run(state, bytes, photoId);
    onReady(p.event_id, photoId);
  }).catch((e) => console.error('Video:', e.message));
}

/** Beim Start: unterbrochene Umrechnungen fortsetzen; stündlich liegen gebliebene Uploads (über 24 h) wegräumen. */
export function startVideos(ready: typeof onReady): void {
  onReady = ready;
  if (videosAvailable) for (const p of db.prepare("SELECT id FROM photos WHERE video = 'convert' ORDER BY id").all() as any[]) queueConvert(p.id);
  else console.log('ffmpeg fehlt: Video-Upload ist nicht möglich');
  const clean = () => { for (const u of db.prepare('SELECT * FROM video_uploads WHERE updated_at < ?').all(new Date(Date.now() - 864e5).toISOString()) as any[]) if (!busy.has(u.id)) dropUpload(u); };
  clean(); setInterval(clean, 3600_000).unref();
}
