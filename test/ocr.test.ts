// Texterkennung für analoge Fotoaufgaben: Kartentext auswählen, Überschrift weglassen, ähnliche Texte erkennen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { pickCardText, similarity, readCardText, ocrReady } from '../src/ocr.ts';

const row = (block: number, line: number, word: number, x: number, y: number, w: number, h: number, conf: number, t: string) =>
  ['5', '1', block, 1, line, word, x, y, w, h, conf, t].join('\t');
const tsv = (rows: string[]) => ['level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext', ...rows].join('\n');

test('Kartentext: große Zeilen der Aufgabe, ohne „Fotoaufgabe“-Überschrift, Kleingedrucktes und Hintergrund', () => {
  const r = pickCardText(tsv([
    row(1, 1, 1, 480, 840, 410, 50, 95, 'FOTOAUFGABE'),            // Überschrift, sogar größer als die Aufgabe
    row(2, 1, 1, 510, 1010, 140, 42, 91, 'MACHE'), row(2, 1, 2, 670, 1010, 60, 42, 92, 'EIN'), row(2, 1, 3, 750, 1010, 110, 42, 90, 'SELFIE'),
    row(3, 1, 1, 480, 1090, 70, 42, 93, 'MIT'), row(3, 1, 2, 570, 1090, 90, 42, 94, 'DEM'), row(3, 1, 3, 680, 1090, 210, 42, 88, 'BRÄUTIGAM'),
    row(4, 1, 1, 1000, 1300, 80, 14, 70, 'www.karten.de'),         // Kleingedrucktes
    row(5, 1, 1, 100, 100, 40, 40, 30, 'ii'),                       // unsicherer Krümel im Hintergrund
  ]));
  assert.equal(r?.text, 'MACHE EIN SELFIE MIT DEM BRÄUTIGAM');
  assert.equal(pickCardText(tsv([row(1, 1, 1, 0, 0, 300, 40, 90, 'F0to-Aufgabe')])), null, 'verlesene Überschrift allein ist kein Kartentext');
  assert.equal(pickCardText(tsv([])), null);
});

test('Ähnlichkeit fängt Lesefehler ab', () => {
  assert.equal(similarity('abc', 'abc'), 1);
  assert.ok(similarity('macheeinselfiemitdembrautigam', 'macheeinselfiemitdembrautigan') > 0.95);
  assert.ok(similarity('kussfurdasbrautpaar', 'tanztmitderoma') < 0.5);
});

test('Lesen einer schräg fotografierten Karte (nur wenn Tesseract installiert ist)', async (t) => {
  await new Promise((r) => setTimeout(r, 1000));
  if (!ocrReady()) return t.skip('Tesseract mit Deutsch fehlt');
  const card = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="560"><rect width="900" height="560" fill="#f4f4f4"/>
    <text x="450" y="130" font-family="Helvetica" font-size="60" text-anchor="middle" fill="#222">FOTOAUFGABE</text>
    <text x="450" y="300" font-family="Helvetica" font-size="48" text-anchor="middle" fill="#222">MACHE EIN SELFIE</text>
    <text x="450" y="370" font-family="Helvetica" font-size="48" text-anchor="middle" fill="#222">MIT DEM BRÄUTIGAM</text></svg>`);
  const tilted = await sharp(card).rotate(-7, { background: '#00000000' }).png().toBuffer();
  const photo = await sharp({ create: { width: 2000, height: 1500, channels: 3, background: '#2a2522' } })
    .composite([{ input: tilted, left: 500, top: 400 }]).jpeg({ quality: 88 }).toBuffer();
  const text = await readCardText(photo);
  assert.ok(text && similarity(text.toLowerCase(), 'mache ein selfie mit dem bräutigam') > 0.85, `gelesen: ${text}`);
});
