// Metadaten der Fotos: Aufnahmedatum und Kamera bleiben immer erhalten, der Aufnahmeort (GPS) nur, wenn die Feier
// das erlaubt UND das Foto im Umkreis der Location entstanden ist. Alles andere (Seriennummern, Vorschaubild,
// Bearbeitungsspuren …) fällt weg, weil das EXIF gezielt neu geschrieben statt durchgereicht wird.
import exifReader from 'exif-reader';

export interface Venue { lat: number; lon: number; radius: number }
export interface PhotoMeta {
  ifd0: Record<string, string>;    // Kamera
  ifd2: Record<string, string>;    // Aufnahme (Datum, Belichtung, Objektiv)
  gps: { lat: number; lon: number; alt: number | null } | null;
}

const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/\0/g, '').trim().slice(0, 64) : '');
const exifDate = (d: unknown) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, ':') : '');
const rational = (x: unknown) => {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < 0) return '';
  if (x > 0 && x < 1) return `1/${Math.round(1 / x)}`;              // Belichtungszeit 1/125 statt 0.008
  return `${Math.round(x * 10000)}/10000`;
};

/** Liest die behaltenswerten Felder aus dem rohen EXIF (sharp metadata().exif). */
export function readPhotoMeta(raw: Buffer | undefined): PhotoMeta | null {
  if (!raw?.length) return null;
  let e: any;
  try { e = exifReader(raw); } catch { return null; }
  const ifd0: Record<string, string> = {}, ifd2: Record<string, string> = {};
  for (const k of ['Make', 'Model'] as const) { const v = clean(e.Image?.[k]); if (v) ifd0[k] = v; }
  const p = e.Photo ?? {};
  const dto = exifDate(p.DateTimeOriginal), dtd = exifDate(p.DateTimeDigitized);
  if (dto) ifd2.DateTimeOriginal = dto;
  if (dtd) ifd2.DateTimeDigitized = dtd;
  for (const k of ['OffsetTimeOriginal', 'OffsetTimeDigitized', 'LensMake', 'LensModel'] as const) { const v = clean(p[k]); if (v) ifd2[k] = v; }
  for (const k of ['ExposureTime', 'FNumber', 'FocalLength'] as const) { const v = rational(p[k]); if (v) ifd2[k] = v; }
  const iso = Array.isArray(p.ISOSpeedRatings) ? p.ISOSpeedRatings[0] : p.ISOSpeedRatings ?? p.PhotographicSensitivity;
  if (Number.isInteger(iso) && iso > 0) ifd2.ISOSpeedRatings = String(iso);
  if (Number.isInteger(p.FocalLengthIn35mmFilm) && p.FocalLengthIn35mmFilm > 0) ifd2.FocalLengthIn35mmFilm = String(p.FocalLengthIn35mmFilm);
  let gps: PhotoMeta['gps'] = null;
  const g = e.GPSInfo;
  const deg = (a: unknown) => (Array.isArray(a) && a.length === 3 && a.every((x) => typeof x === 'number' && Number.isFinite(x)) ? a[0] + a[1] / 60 + a[2] / 3600 : NaN);
  if (g) {
    const lat = deg(g.GPSLatitude) * (g.GPSLatitudeRef === 'S' ? -1 : 1), lon = deg(g.GPSLongitude) * (g.GPSLongitudeRef === 'W' ? -1 : 1);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0)) {
      const alt = typeof g.GPSAltitude === 'number' && Number.isFinite(g.GPSAltitude) ? g.GPSAltitude * (g.GPSAltitudeRef === 1 ? -1 : 1) : null;
      gps = { lat, lon, alt };
    }
  }
  return { ifd0, ifd2, gps };
}

/** Entfernung in Metern (Haversine). */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const dms = (x: number) => {
  const a = Math.abs(x), d = Math.floor(a), mf = (a - d) * 60, m = Math.floor(mf), s = Math.round((mf - m) * 60 * 10000);
  return `${d}/1 ${m}/1 ${s}/10000`;
};

/** EXIF für sharp.withExif(): Kamera und Datum immer, GPS nur im Umkreis der Location. null = nichts zu schreiben. */
export function exifToWrite(meta: PhotoMeta | null, venue: Venue | null): { exif: Record<string, Record<string, string>>; gpsKept: boolean } | null {
  if (!meta) return null;
  const exif: Record<string, Record<string, string>> = {};
  if (Object.keys(meta.ifd0).length) exif.IFD0 = meta.ifd0;
  if (Object.keys(meta.ifd2).length) exif.IFD2 = meta.ifd2;
  let gpsKept = false;
  if (meta.gps && venue && distanceM(meta.gps, venue) <= venue.radius) {
    exif.IFD3 = {
      GPSLatitudeRef: meta.gps.lat < 0 ? 'S' : 'N', GPSLatitude: dms(meta.gps.lat),
      GPSLongitudeRef: meta.gps.lon < 0 ? 'W' : 'E', GPSLongitude: dms(meta.gps.lon),
      ...(meta.gps.alt !== null ? { GPSAltitudeRef: meta.gps.alt < 0 ? '1' : '0', GPSAltitude: `${Math.round(Math.abs(meta.gps.alt) * 100)}/100` } : {}),
    };
    gpsKept = true;
  }
  return Object.keys(exif).length ? { exif, gpsKept } : null;
}

/** „50.5812, 8.6721“ (auch mit Komma als Dezimalzeichen und Leerzeichen) → Koordinaten oder null. */
export function parseLatLon(s: unknown): { lat: number; lon: number } | null {
  if (typeof s !== 'string') return null;
  const m = /^\s*(-?\d{1,2}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*$/.exec(s);
  if (!m) return null;
  const lat = Number(m[1].replace(',', '.')), lon = Number(m[2].replace(',', '.'));
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}


/* ---------- Aufnahmedatum, wenn die Kamera keins mitgibt (z. B. iPhone-HEIC, manche Fotoboxen) ----------
 * Dann gilt der Zeitpunkt des Uploads – auf der Feier ist das fast genau die Aufnahmezeit. So sortieren sich
 * heruntergeladene Fotos in den Handy-Galerien richtig ein. */
const TZ = process.env.TZ || 'Europe/Berlin';
/** Ortszeit als EXIF-Text „2026:12:20 21:14:05“ und Zeitzone „+01:00“. */
export function exifLocal(d: Date): { date: string; offset: string } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  const off = /GMT([+-]\d{2}:\d{2})/.exec(p.timeZoneName ?? '')?.[1] ?? '+00:00';
  return { date: `${p.year}:${p.month}:${p.day} ${p.hour}:${p.minute}:${p.second}`, offset: off };
}
/** Ergänzt das Datum in den Feldern für sharp.withExif(), falls es fehlt. */
export function withFallbackDate(w: { exif: Record<string, Record<string, string>>; gpsKept: boolean } | null, d: Date) {
  const out = w ?? { exif: {}, gpsKept: false };
  if (out.exif.IFD2?.DateTimeOriginal) return out;
  const { date, offset } = exifLocal(d);
  out.exif.IFD2 = { ...(out.exif.IFD2 ?? {}), DateTimeOriginal: date, DateTimeDigitized: date, OffsetTimeOriginal: offset };
  return out;
}

/** Bytes des EXIF-Blocks (APP1 „Exif“) einer JPEG-Datei: [Start, Ende) oder null. */
function findExifApp1(b: Buffer): [number, number] | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 < b.length && b[i] === 0xff) {
    const m = b[i + 1];
    if (m === 0xda || m === 0xd9) break;            // Bilddaten beginnen
    const len = b.readUInt16BE(i + 2);
    if (m === 0xe1 && b.toString('latin1', i + 4, i + 10) === 'Exif\0\0') return [i, i + 2 + len];
    i += 2 + len;
  }
  return null;
}
/** Kleiner TIFF/EXIF-Block (Little Endian): Kamera (IFD0) und Aufnahmedatum (Exif-IFD). */
function buildExif(ifd0: { Make?: string; Model?: string }, date: string, offset: string): Buffer {
  type E = { tag: number; type: number; count: number; data: Buffer };
  const ascii = (tag: number, v: string): E => { const data = Buffer.from(`${v}\0`, 'latin1'); return { tag, type: 2, count: data.length, data }; };
  const e0: E[] = [];
  if (ifd0.Make) e0.push(ascii(0x010f, ifd0.Make));
  if (ifd0.Model) e0.push(ascii(0x0110, ifd0.Model));
  e0.push({ tag: 0x8769, type: 4, count: 1, data: Buffer.alloc(4) });   // Zeiger auf Exif-IFD (wird unten gesetzt)
  const e1: E[] = [ascii(0x9003, date), ascii(0x9004, date), ascii(0x9011, offset)];
  const ifdSize = (n: number) => 2 + n * 12 + 4;
  const ifd0At = 8, ifd1At = ifd0At + ifdSize(e0.length);
  let dataAt = ifd1At + ifdSize(e1.length);
  const parts: Buffer[] = [];
  const writeIfd = (entries: E[]) => {
    const t = Buffer.alloc(ifdSize(entries.length));
    t.writeUInt16LE(entries.length, 0);
    entries.forEach((e, k) => {
      const o = 2 + k * 12;
      t.writeUInt16LE(e.tag, o); t.writeUInt16LE(e.type, o + 2); t.writeUInt32LE(e.count, o + 4);
      if (e.data.length <= 4) e.data.copy(t, o + 8);
      else { t.writeUInt32LE(dataAt, o + 8); parts.push(e.data.length % 2 ? Buffer.concat([e.data, Buffer.alloc(1)]) : e.data); dataAt += parts[parts.length - 1].length; }
    });
    return t;
  };
  e0[e0.length - 1].data.writeUInt32LE(ifd1At, 0);
  const head = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
  const t0 = writeIfd(e0), t1 = writeIfd(e1);
  return Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), head, t0, t1, ...parts]);
}
/** Trägt das Aufnahmedatum in eine fertige JPEG-Datei ein, ohne das Bild neu zu berechnen. null = hat schon eins.
 *  Kamera-Angaben (Hersteller/Modell) bleiben erhalten. */
export function addJpegDate(jpeg: Buffer, d: Date): Buffer | null {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return null;
  const seg = findExifApp1(jpeg);
  let make: string | undefined, model: string | undefined;
  if (seg) {
    try {
      const e: any = exifReader(jpeg.subarray(seg[0] + 4, seg[1]));
      if (e?.Photo?.DateTimeOriginal) return null;
      make = clean(e?.Image?.Make) || undefined; model = clean(e?.Image?.Model) || undefined;
    } catch { /* kaputter Block: ersetzen */ }
  }
  const { date, offset } = exifLocal(d);
  const payload = buildExif({ Make: make, Model: model }, date, offset);
  const app1 = Buffer.alloc(4); app1[0] = 0xff; app1[1] = 0xe1; app1.writeUInt16BE(payload.length + 2, 2);
  const rest = seg ? Buffer.concat([jpeg.subarray(2, seg[0]), jpeg.subarray(seg[1])]) : jpeg.subarray(2);
  return Buffer.concat([jpeg.subarray(0, 2), app1, payload, rest]);
}

/** Aufnahmedatum aus einer JPEG-Datei: Ortszeit „2026-12-20T19:05:00“ und Zeitzone (falls angegeben), sonst null. */
export function readJpegDate(jpeg: Buffer): { local: string; offset: string | null } | null {
  const seg = findExifApp1(jpeg);
  if (!seg) return null;
  try {
    const e: any = exifReader(jpeg.subarray(seg[0] + 4, seg[1]));
    const d = e?.Photo?.DateTimeOriginal;
    if (!(d instanceof Date) || Number.isNaN(d.getTime())) return null;
    const off = typeof e.Photo.OffsetTimeOriginal === 'string' && /^[+-]\d{2}:\d{2}$/.test(e.Photo.OffsetTimeOriginal.trim()) ? e.Photo.OffsetTimeOriginal.trim() : null;
    return { local: d.toISOString().slice(0, 19), offset: off };   // exif-reader liest die Ortszeit als UTC ein
  } catch { return null; }
}
