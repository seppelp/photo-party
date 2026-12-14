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
