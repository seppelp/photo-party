// Texterkennung für analoge Fotoaufgaben: liest den Text einer Aufgabenkarte im Foto (Tesseract auf dem eigenen Server,
// kein fremder Dienst). Ergebnis ist nur ein Vorschlag – der Gast prüft und korrigiert ihn vor dem Hochladen.
import { execFile, spawn } from 'node:child_process';
import sharp from 'sharp';

const BIN = process.env.TESSERACT_BIN || 'tesseract';

/** Ähnlichkeit zweier Texte 0…1 (Levenshtein): fängt Lesefehler wie „F0to-Aufgabe“ oder „Brautigam“ ab. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}
const fold = (t: string) => t.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/0/g, 'o');
const MAX_PARALLEL = 2;
let ready = false;
let running = 0;

/** Beim Start einmal prüfen, ob Tesseract mit deutscher Sprache da ist – sonst bleibt die Erkennung still aus. */
execFile(BIN, ['--list-langs'], { timeout: 5000 }, (e, out) => { ready = !e && /\bdeu\b/.test(String(out)); });
export const ocrReady = () => ready;

function tesseract(png: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(BIN, ['stdin', 'stdout', '-l', 'deu', '--psm', '3', 'tsv'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const out: Buffer[] = [];
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('Zeitüberschreitung')); }, 15000);
    p.stdout.on('data', (d) => out.push(d));
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve(Buffer.concat(out).toString('utf8')) : reject(new Error(`tesseract ${code}`)); });
    p.stdin.on('error', () => { /* Prozess schon beendet */ });
    p.stdin.end(png);
  });
}

/** Aus der TSV-Ausgabe die Aufgabe lesen: die Zeilen mit der größten Schrift und alle ähnlich großen Zeilen direkt darüber
 *  oder darunter (= der Kartentext). Kleingedrucktes wie „Foto-Aufgabe“ oder „2 Punkte“ und Text im Hintergrund fallen weg. */
export function pickCardText(tsv: string): { text: string; conf: number } | null {
  type Line = { left: number; right: number; top: number; bottom: number; h: number; words: { x: number; t: string; conf: number }[] };
  const lines = new Map<string, Line>();
  for (const row of tsv.split('\n').slice(1)) {
    const c = row.split('\t');
    if (c.length < 12 || c[0] !== '5') continue;
    const [x, y, w, h, conf] = [Number(c[6]), Number(c[7]), Number(c[8]), Number(c[9]), Number(c[10])];
    const t = c.slice(11).join(' ').trim().replace(/^[^\p{L}\p{N}„"'(]+|[^\p{L}\p{N}!?.)"“']+$/gu, '');
    if (!t || conf < 55) continue;
    const letters = (t.match(/[\p{L}\p{N}]/gu) ?? []).length;
    if (!letters || letters / t.length < 0.6 || (letters < 2 && !/\d/.test(t))) continue;
    const k = `${c[2]}.${c[3]}.${c[4]}`;
    const l = lines.get(k) ?? { left: x, right: x + w, top: y, bottom: y + h, h: 0, words: [] };
    l.left = Math.min(l.left, x); l.right = Math.max(l.right, x + w); l.top = Math.min(l.top, y); l.bottom = Math.max(l.bottom, y + h);
    l.h = Math.max(l.h, h); l.words.push({ x, t, conf });
    lines.set(k, l);
  }
  // Überschriften, die auf jeder Karte gleich sind, gehören nicht zur Aufgabe
  const HEADERS = ['fotoaufgabe', 'aufgabe', 'fotochallenge', 'challenge', 'fotomission', 'fotoauftrag'];
  const isHeader = (l: Line) => { const f = fold(l.words.map((w) => w.t).join('')); return HEADERS.some((h) => similarity(f, h) >= 0.7); };
  const all = [...lines.values()].filter((l) => l.words.some((w) => w.t.length >= 2) && !isHeader(l));
  if (!all.length) return null;
  const maxH = Math.max(...all.map((l) => l.h));
  const big = all.filter((l) => l.h >= maxH * 0.75).sort((a, b) => a.top - b.top);
  const seed = big.reduce((a, b) => (b.h > a.h ? b : a));
  const keep = [seed];
  let top = seed.top, bottom = seed.bottom, left = seed.left, right = seed.right, grew = true;
  while (grew) {   // nach oben und unten anschließende Zeilen dazunehmen, solange sie nah und waagrecht überlappend sind
    grew = false;
    for (const l of big) {
      if (keep.includes(l)) continue;
      const near = l.top - bottom < maxH * 1.6 && top - l.bottom < maxH * 1.6;
      const overlap = l.left < right + maxH * 2 && l.right > left - maxH * 2;
      if (near && overlap) { keep.push(l); top = Math.min(top, l.top); bottom = Math.max(bottom, l.bottom); left = Math.min(left, l.left); right = Math.max(right, l.right); grew = true; }
    }
  }
  const words = keep.sort((a, b) => a.top - b.top).flatMap((l) => l.words.sort((a, b) => a.x - b.x));
  const text = words.map((w) => w.t).join(' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
  if ((text.match(/[\p{L}\p{N}]/gu) ?? []).length < 3) return null;
  return { text, conf: words.reduce((x, w) => x + w.conf, 0) / words.length };
}

// Karten liegen selten gerade im Bild: erst gerade lesen; ist das nicht sicher, in mehreren Drehungen und das vollständigste nehmen
const ANGLES = [0, 6, -6, 12, -12, 20, -20];

/** Text der Karte im Foto oder null (nicht lesbar, Tesseract fehlt oder gerade ausgelastet). */
export async function readCardText(img: Buffer): Promise<string | null> {
  if (!ready || running >= MAX_PARALLEL) return null;
  running++;
  try {
    // volle Auflösung bis 2400 px und ohne Kontrastanhebung: sonst gehen Umlaut-Punkte verloren
    const base = await sharp(img, { failOn: 'none' }).rotate().resize(2400, 2400, { fit: 'inside', withoutEnlargement: true }).greyscale().raw().toBuffer({ resolveWithObject: true });
    let best: { text: string; conf: number } | null = null;
    for (const a of ANGLES) {
      let s = sharp(base.data, { raw: base.info });
      if (a) s = s.rotate(a, { background: '#808080' });
      const r = pickCardText(await tesseract(await s.png({ compressionLevel: 1 }).toBuffer()));
      if (r && r.conf >= 60 && (!best || r.conf * r.text.length > best.conf * best.text.length)) best = r;
      if (best && best.conf >= (a === 0 ? 80 : 88) && best.text.length >= 8) break;
    }
    return best && best.conf >= 60 ? best.text : null;
  } catch { return null; }
  finally { running--; }
}
