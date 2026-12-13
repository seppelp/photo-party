// 3D-druckbarer QR-Code als 3MF: Platte mit abgerundeten Ecken, darauf der Code (und optional eine
// Beschriftung) als erhabene Schicht. Der Code ist nur wenige Schichten hoch, damit der Druck mit genau
// EINEM Farbwechsel auskommt (Pause/Filamentwechsel auf Höhe der Plattenoberkante). Platte und Code sind
// zwei Teile eines Objekts – Slicer mit Mehrfarbsystem (AMS, MMU) können ihnen direkt Farben zuweisen.
import QRCode from 'qrcode';
import { zipBuffers } from './zip.ts';

export interface Qr3dOptions {
  size: number;        // Breite der Platte in mm
  layer: number;       // Schichthöhe des Drucks in mm
  baseLayers: number;  // Plattenstärke in Schichten
  codeLayers: number;  // Höhe des Codes in Schichten (2 reichen)
  label: string;       // Beschriftung unter dem Code; leer = keine
  radius: number;      // Eckenradius der Platte in mm
}

export const QR3D_DEFAULTS: Qr3dOptions = { size: 80, layer: 0.2, baseLayers: 10, codeLayers: 2, label: '', radius: 3 };

const num = (v: unknown, min: number, max: number, def: number) => {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && String(v ?? '').trim() !== '' ? Math.min(max, Math.max(min, n)) : def;
};

export function cleanQr3dOptions(q: URLSearchParams, defLabel = ''): Qr3dOptions {
  const label = q.has('label') ? String(q.get('label') ?? '') : defLabel;
  return {
    size: num(q.get('size'), 30, 250, QR3D_DEFAULTS.size),
    layer: num(q.get('layer'), 0.08, 0.4, QR3D_DEFAULTS.layer),
    baseLayers: Math.round(num(q.get('baseLayers'), 3, 50, QR3D_DEFAULTS.baseLayers)),
    codeLayers: Math.round(num(q.get('codeLayers'), 1, 20, QR3D_DEFAULTS.codeLayers)),
    label: label.replace(/\s+/g, ' ').trim().slice(0, 40),
    radius: num(q.get('radius'), 0, 20, QR3D_DEFAULTS.radius),
  };
}

/* ---------- 5×7-Pixelschrift für die Beschriftung ---------- */
/** Je Zeichen 7 Zeilen à 5 Pixel (# = erhaben). */
const G: Record<string, string> = {
  A: '.###. #...# #...# ##### #...# #...# #...#', B: '####. #...# #...# ####. #...# #...# ####.', C: '.###. #...# #.... #.... #.... #...# .###.',
  D: '####. #...# #...# #...# #...# #...# ####.', E: '##### #.... #.... ####. #.... #.... #####', F: '##### #.... #.... ####. #.... #.... #....',
  G: '.###. #...# #.... #.### #...# #...# .####', H: '#...# #...# #...# ##### #...# #...# #...#', I: '.###. ..#.. ..#.. ..#.. ..#.. ..#.. .###.',
  J: '..### ...#. ...#. ...#. ...#. #..#. .##..', K: '#...# #..#. #.#.. ##... #.#.. #..#. #...#', L: '#.... #.... #.... #.... #.... #.... #####',
  M: '#...# ##.## #.#.# #.#.# #...# #...# #...#', N: '#...# #...# ##..# #.#.# #..## #...# #...#', O: '.###. #...# #...# #...# #...# #...# .###.',
  P: '####. #...# #...# ####. #.... #.... #....', Q: '.###. #...# #...# #...# #.#.# #..#. .##.#', R: '####. #...# #...# ####. #.#.. #..#. #...#',
  S: '.#### #.... #.... .###. ....# ....# ####.', T: '##### ..#.. ..#.. ..#.. ..#.. ..#.. ..#..', U: '#...# #...# #...# #...# #...# #...# .###.',
  V: '#...# #...# #...# #...# #...# .#.#. ..#..', W: '#...# #...# #...# #.#.# #.#.# #.#.# .#.#.', X: '#...# #...# .#.#. ..#.. .#.#. #...# #...#',
  Y: '#...# #...# .#.#. ..#.. ..#.. ..#.. ..#..', Z: '##### ....# ...#. ..#.. .#... #.... #####', 0: '.###. #...# #..## #.#.# ##..# #...# .###.',
  1: '..#.. .##.. ..#.. ..#.. ..#.. ..#.. .###.', 2: '.###. #...# ....# ...#. ..#.. .#... #####', 3: '##### ...#. ..#.. ...#. ....# #...# .###.',
  4: '...#. ..##. .#.#. #..#. ##### ...#. ...#.', 5: '##### #.... ####. ....# ....# #...# .###.', 6: '..##. .#... #.... ####. #...# #...# .###.',
  7: '##### ....# ...#. ..#.. .#... .#... .#...', 8: '.###. #...# #...# .###. #...# #...# .###.', 9: '.###. #...# #...# .#### ....# ...#. .##..',
  ' ': '..... ..... ..... ..... ..... ..... .....', '-': '..... ..... ..... .###. ..... ..... .....', '.': '..... ..... ..... ..... ..... .##.. .##..',
  ':': '..... .##.. .##.. ..... .##.. .##.. .....', '&': '.##.. #..#. #.#.. .#... #.#.# #..#. .##.#', '!': '..#.. ..#.. ..#.. ..#.. ..#.. ..... ..#..',
  '?': '.###. #...# ....# ...#. ..#.. ..... ..#..', '/': '..... ....# ...#. ..#.. .#... #.... .....', '+': '..... ..#.. ..#.. ##### ..#.. ..#.. .....',
  Ä: '#...# .###. #...# #...# ##### #...# #...#', Ö: '#...# .###. #...# #...# #...# #...# .###.', Ü: '#...# ..... #...# #...# #...# #...# .###.',
  '@': '.###. #...# #.### #.#.# #.### #.... .###.', '#': '.#.#. .#.#. ##### .#.#. ##### .#.#. .#.#.', "'": '..#.. ..#.. ..... ..... ..... ..... .....',
};

function labelCells(text: string): boolean[][] {
  const chars = [...text.toUpperCase()].filter((c) => G[c]);
  if (!chars.length) return [];
  const w = chars.length * 6 - 1;
  const rows = Array.from({ length: 7 }, () => new Array<boolean>(w).fill(false));
  chars.forEach((c, i) => { for (let r = 0; r < 7; r++) for (let x = 0; x < 5; x++) if (G[c].split(' ')[r][x] === '#') rows[r][i * 6 + x] = true; });
  return rows;
}

/* ---------- Geometrie ---------- */
class Mesh {
  v: number[] = []; t: number[] = []; private idx = new Map<string, number>();
  vert(x: number, y: number, z: number): number {
    const k = `${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)}`;
    let i = this.idx.get(k);
    if (i === undefined) { i = this.v.length / 3; this.v.push(x, y, z); this.idx.set(k, i); }
    return i;
  }
  tri(a: number, b: number, c: number) { this.t.push(a, b, c); }
  quad(a: number, b: number, c: number, d: number) { this.tri(a, b, c); this.tri(a, c, d); }
}

/** Abgerundetes Rechteck als geschlossener Körper (konvex → Fächer-Triangulierung). */
function roundedPlate(m: Mesh, w: number, h: number, r: number, z0: number, z1: number) {
  r = Math.min(r, w / 2 - 0.01, h / 2 - 0.01);
  const pts: [number, number][] = [];
  const seg = r > 0 ? 10 : 0;
  const corners: [number, number, number][] = [[w - r, r, -90], [w - r, h - r, 0], [r, h - r, 90], [r, r, 180]];
  for (const [cx, cy, a0] of corners) {
    if (!seg) { pts.push([cx, cy]); continue; }
    for (let s = 0; s <= seg; s++) { const a = (a0 + (90 * s) / seg) * Math.PI / 180; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  }
  const ct = m.vert(w / 2, h / 2, z1), cb = m.vert(w / 2, h / 2, z0);
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
    const a0 = m.vert(ax, ay, z0), b0 = m.vert(bx, by, z0), a1 = m.vert(ax, ay, z1), b1 = m.vert(bx, by, z1);
    m.tri(ct, a1, b1); m.tri(cb, b0, a0); m.quad(a0, b0, b1, a1);
  }
}

/** Gefüllte Rasterzellen als erhabener Körper; Zeile 0 liegt oben (größtes y). Außenwände nur an Kanten zu leeren Zellen. */
function extrudeCells(m: Mesh, cells: boolean[][], size: number, x0: number, yTop: number, z0: number, z1: number) {
  const rows = cells.length, cols = cells[0]?.length ?? 0;
  const on = (r: number, c: number) => r >= 0 && c >= 0 && r < rows && c < cols && cells[r][c];
  const X = (c: number) => x0 + c * size, Y = (r: number) => yTop - r * size;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (!on(r, c)) continue;
    const xa = X(c), xb = X(c + 1), ya = Y(r + 1), yb = Y(r); // ya < yb
    const v = (x: number, y: number, z: number) => m.vert(x, y, z);
    m.quad(v(xa, ya, z1), v(xb, ya, z1), v(xb, yb, z1), v(xa, yb, z1));            // oben
    m.quad(v(xa, ya, z0), v(xa, yb, z0), v(xb, yb, z0), v(xb, ya, z0));            // unten
    if (!on(r + 1, c)) m.quad(v(xa, ya, z0), v(xb, ya, z0), v(xb, ya, z1), v(xa, ya, z1)); // Süd (−y)
    if (!on(r - 1, c)) m.quad(v(xb, yb, z0), v(xa, yb, z0), v(xa, yb, z1), v(xb, yb, z1)); // Nord (+y)
    if (!on(r, c - 1)) m.quad(v(xa, yb, z0), v(xa, ya, z0), v(xa, ya, z1), v(xa, yb, z1)); // West (−x)
    if (!on(r, c + 1)) m.quad(v(xb, ya, z0), v(xb, yb, z0), v(xb, yb, z1), v(xb, ya, z1)); // Ost (+x)
  }
}

export interface Qr3dModel {
  opts: Qr3dOptions; width: number; height: number; module: number; quiet: number; modules: number;
  baseHeight: number; codeHeight: number; changeAt: number; layerNo: number; labelPixel: number | null;
  qr: boolean[][]; label: boolean[][]; labelX: number; labelTop: number; codeTop: number;
  warnings: string[];
}

/** Maße und Raster berechnen (gemeinsam für Vorschau und 3MF). */
export function layoutQr3d(text: string, opts: Qr3dOptions): Qr3dModel {
  const q = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = q.modules.size;
  const qr = Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => !!q.modules.get(r, c)));
  const quiet = 2;                                    // Ruhezone in Modulen (helle Platte rundherum)
  const width = opts.size, module = width / (n + 2 * quiet);
  const label = labelCells(opts.label);
  let labelPixel: number | null = null, labelH = 0;
  const warnings: string[] = [];
  if (label.length) {
    const avail = width - 2 * Math.max(quiet * module, opts.radius);
    labelPixel = Math.min(module * 0.9, avail / label[0].length);
    labelH = labelPixel * 7 + Math.max(quiet * module, labelPixel * 2.5);
    if (labelPixel < 0.6) warnings.push(`Beschriftung sehr fein (${labelPixel.toFixed(2).replace(".", ",")} mm je Pixel) – kürzer fassen oder größer drucken.`);
  }
  if (module < 1.2) warnings.push(`Module nur ${module.toFixed(2).replace(".", ",")} mm breit – für sicheres Scannen größer drucken (mind. ${Math.ceil(1.2 * (n + 2 * quiet))} mm).`);
  const height = width + labelH;
  const baseHeight = +(opts.baseLayers * opts.layer).toFixed(4);
  const codeHeight = +(opts.codeLayers * opts.layer).toFixed(4);
  const codeTop = height - quiet * module;
  const labelTop = codeTop - n * module - (label.length ? quiet * module * 0.5 : 0);
  const labelX = label.length ? (width - label[0].length * labelPixel!) / 2 : 0;
  return {
    opts, width, height, module, quiet, modules: n, baseHeight, codeHeight, changeAt: baseHeight, layerNo: opts.baseLayers + 1,
    labelPixel, qr, label, labelX, labelTop, codeTop, warnings,
  };
}

const f = (x: number) => (Math.round(x * 1000) / 1000).toString();

function meshXml(m: Mesh): string {
  const vs: string[] = [], ts: string[] = [];
  for (let i = 0; i < m.v.length; i += 3) vs.push(`<vertex x="${f(m.v[i])}" y="${f(m.v[i + 1])}" z="${f(m.v[i + 2])}"/>`);
  for (let i = 0; i < m.t.length; i += 3) ts.push(`<triangle v1="${m.t[i]}" v2="${m.t[i + 1]}" v3="${m.t[i + 2]}"/>`);
  return `<mesh><vertices>${vs.join('')}</vertices><triangles>${ts.join('')}</triangles></mesh>`;
}

const xmlEsc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** Meshes für Platte und Code (für Tests separat abrufbar). */
export function buildMeshes(L: Qr3dModel): { plate: Mesh; code: Mesh } {
  const plate = new Mesh(), code = new Mesh();
  roundedPlate(plate, L.width, L.height, L.opts.radius, 0, L.baseHeight);
  const z0 = L.baseHeight, z1 = L.baseHeight + L.codeHeight;
  extrudeCells(code, L.qr, L.module, L.quiet * L.module, L.codeTop, z0, z1);
  if (L.label.length) extrudeCells(code, L.label, L.labelPixel!, L.labelX, L.labelTop, z0, z1);
  return { plate, code };
}

/** Fertige 3MF-Datei. */
export function qr3mf(L: Qr3dModel, title: string): Buffer {
  const { plate, code } = buildMeshes(L);
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="de-DE" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<metadata name="Title">${xmlEsc(title)}</metadata>
<metadata name="Application">Photo Party</metadata>
<metadata name="Description">QR-Code: Farbwechsel ab ${f(L.changeAt)} mm (Schicht ${L.layerNo}) bei ${f(L.opts.layer)} mm Schichthöhe</metadata>
<resources>
<basematerials id="1"><base name="Platte" displaycolor="#F4F1EAFF"/><base name="Code" displaycolor="#1E1E1EFF"/></basematerials>
<object id="2" type="model" name="Platte" pid="1" pindex="0">${meshXml(plate)}</object>
<object id="3" type="model" name="QR-Code" pid="1" pindex="1">${meshXml(code)}</object>
<object id="4" type="model" name="${xmlEsc(title)}"><components><component objectid="2"/><component objectid="3"/></components></object>
</resources>
<build><item objectid="4"/></build>
</model>`;
  return zipBuffers([
    { name: '[Content_Types].xml', data: Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>') },
    { name: '_rels/.rels', data: Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>') },
    { name: '3D/3dmodel.model', data: Buffer.from(model) },
  ]);
}

/** Draufsicht als SVG (Vorschau in der Verwaltung). */
export function qr3dPreviewSvg(L: Qr3dModel): string {
  const parts: string[] = [];
  const rects = (cells: boolean[][], s: number, x0: number, yTop: number) => {
    cells.forEach((row, r) => {
      let c = 0;
      while (c < row.length) {
        if (!row[c]) { c++; continue; }
        const start = c; while (c < row.length && row[c]) c++;
        parts.push(`<rect x="${f(x0 + start * s)}" y="${f(L.height - yTop + r * s)}" width="${f((c - start) * s + 0.01)}" height="${f(s + 0.01)}"/>`);
      }
    });
  };
  rects(L.qr, L.module, L.quiet * L.module, L.codeTop);
  if (L.label.length) rects(L.label, L.labelPixel!, L.labelX, L.labelTop);
  const r = Math.min(L.opts.radius, L.width / 2, L.height / 2);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 ${f(L.width + 2)} ${f(L.height + 2)}">` +
    `<rect x="0" y="0" width="${f(L.width)}" height="${f(L.height)}" rx="${f(r)}" fill="#f4f1ea" stroke="#9a948a" stroke-width="0.4"/>` +
    `<g fill="#1e1e1e">${parts.join('')}</g></svg>`;
}
