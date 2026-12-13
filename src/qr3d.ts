// 3D-druckbarer QR-Code als 3MF: Platte mit abgerundeten Ecken plus Code (und optional Beschriftung)
// als zweites Teil desselben Objekts – Mehrfarbsysteme (AMS, MMU) weisen ihm direkt die zweite Farbe zu.
//  - bündig (Standard): Code liegt plan in den untersten Schichten, Schauseite unten auf dem Druckbett
//    (Motiv gespiegelt, damit es umgedreht richtig herum ist). Die Platte hat echte Aussparungen, kein
//    Slicer muss Überlappungen auflösen. Braucht ein Mehrfarbsystem (Farbwechsel innerhalb der Schicht).
//  - erhaben: Code steht wenige Schichten auf der Platte – genau EIN Farbwechsel, geht mit jedem Drucker.
// Code und Beschriftung liegen auf einem gemeinsamen Raster (Modul / d), damit die Flächen sauber aneinanderstoßen.
import QRCode from 'qrcode';
import { zipBuffers } from './zip.ts';

export type Qr3dMode = 'flush' | 'raised';
export interface Qr3dOptions {
  mode: Qr3dMode;
  size: number;        // Breite der Platte in mm
  layer: number;       // Schichthöhe des Drucks in mm
  baseLayers: number;  // Plattenstärke in Schichten (bündig: Gesamtstärke inkl. Code)
  codeLayers: number;  // Stärke des Codes in Schichten (2 reichen)
  label: string;       // Beschriftung unter dem Code; leer = keine
  radius: number;      // Eckenradius der Platte in mm
}

export const QR3D_DEFAULTS: Qr3dOptions = { mode: 'flush', size: 80, layer: 0.2, baseLayers: 10, codeLayers: 2, label: '', radius: 3 };

const num = (v: unknown, min: number, max: number, def: number) => {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) && String(v ?? '').trim() !== '' ? Math.min(max, Math.max(min, n)) : def;
};

export function cleanQr3dOptions(q: URLSearchParams, defLabel = ''): Qr3dOptions {
  const label = q.has('label') ? String(q.get('label') ?? '') : defLabel;
  return {
    mode: q.get('mode') === 'raised' ? 'raised' : 'flush',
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

const glyph = (c: string) => G[c].split(' ');
const validChars = (text: string) => [...text.toUpperCase()].filter((c) => G[c]);

/* ---------- Geometrie ---------- */
type Pt = [number, number];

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
  /** An x = w/2 spiegeln (Umlaufsinn umdrehen, damit die Normalen außen bleiben). */
  mirrorX(w: number) {
    for (let i = 0; i < this.v.length; i += 3) this.v[i] = +(w - this.v[i]).toFixed(6);
    for (let i = 0; i < this.t.length; i += 3) [this.t[i + 1], this.t[i + 2]] = [this.t[i + 2], this.t[i + 1]];
  }
}

const area2 = (p: Pt[]) => p.reduce((s, [x, y], i) => { const [x2, y2] = p[(i + 1) % p.length]; return s + x * y2 - x2 * y; }, 0);

/** Konvexes Polygon (gegen den Uhrzeigersinn) als geschlossenes Prisma; Fächer vom Schwerpunkt aus. */
function prism(m: Mesh, poly: Pt[], z0: number, z1: number) {
  if (poly.length < 3 || area2(poly) < 1e-6) return;
  const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length, cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
  const ct = m.vert(cx, cy, z1), cb = m.vert(cx, cy, z0);
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length];
    const a0 = m.vert(ax, ay, z0), b0 = m.vert(bx, by, z0), a1 = m.vert(ax, ay, z1), b1 = m.vert(bx, by, z1);
    if (a0 === b0) continue;
    m.tri(ct, a1, b1); m.tri(cb, b0, a0); m.quad(a0, b0, b1, a1);
  }
}

/** Umriss eines Rechtecks mit abgerundeten Ecken (gegen den Uhrzeigersinn). */
function roundedOutline(w: number, h: number, r: number): Pt[] {
  const pts: Pt[] = [];
  const seg = r > 0 ? 10 : 0;
  for (const [cx, cy, a0] of [[w - r, r, -90], [w - r, h - r, 0], [r, h - r, 90], [r, r, 180]] as const) {
    if (!seg) { pts.push([cx, cy]); continue; }
    for (let s = 0; s <= seg; s++) { const a = (a0 + (90 * s) / seg) * Math.PI / 180; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  }
  return pts.filter((p, i) => { const q = pts[(i + 1) % pts.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6; });
}

/** Konvexes Polygon an einer Halbebene beschneiden (behält f(p) >= 0). */
function clip(poly: Pt[], f: (p: Pt) => number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], fa = f(a), fb = f(b);
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) { const t = fa / (fa - fb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  return out;
}

/** Rasterzellen (true) als Körper; Zeile 0 liegt oben (größtes y). Wände nur zu leeren Nachbarn. */
function extrudeCells(m: Mesh, cells: boolean[][], size: number, x0: number, yTop: number, z0: number, z1: number) {
  const rows = cells.length, cols = cells[0]?.length ?? 0;
  const on = (r: number, c: number) => r >= 0 && c >= 0 && r < rows && c < cols && cells[r][c];
  const X = (c: number) => x0 + c * size, Y = (r: number) => yTop - r * size;
  const v = (x: number, y: number, z: number) => m.vert(x, y, z);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (!on(r, c)) continue;
    const xa = X(c), xb = X(c + 1), ya = Y(r + 1), yb = Y(r);
    m.quad(v(xa, ya, z1), v(xb, ya, z1), v(xb, yb, z1), v(xa, yb, z1));
    m.quad(v(xa, ya, z0), v(xa, yb, z0), v(xb, yb, z0), v(xb, ya, z0));
    if (!on(r + 1, c)) m.quad(v(xa, ya, z0), v(xb, ya, z0), v(xb, ya, z1), v(xa, ya, z1));
    if (!on(r - 1, c)) m.quad(v(xb, yb, z0), v(xa, yb, z0), v(xa, yb, z1), v(xb, yb, z1));
    if (!on(r, c - 1)) m.quad(v(xa, yb, z0), v(xa, ya, z0), v(xa, ya, z1), v(xa, yb, z1));
    if (!on(r, c + 1)) m.quad(v(xb, ya, z0), v(xb, yb, z0), v(xb, yb, z1), v(xb, ya, z1));
  }
}

export interface Qr3dModel {
  opts: Qr3dOptions; width: number; height: number; radius: number; module: number; modules: number;
  cell: number; grid: boolean[][]; gridX: number; gridTop: number; label: string; labelPixel: number | null;
  thickness: number; codeHeight: number; baseHeight: number; changeAt: number; layerNo: number; warnings: string[];
}

/** Maße und Raster (gemeinsam für Vorschau und 3MF). */
export function layoutQr3d(text: string, opts: Qr3dOptions): Qr3dModel {
  const q = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = q.modules.size, quiet = 2;
  const width = opts.size, module = width / (n + 2 * quiet);
  const warnings: string[] = [];
  let chars = validChars(opts.label);
  // Raster fein genug wählen, dass die Beschriftung in Codebreite passt (Pixel = Modul / d)
  let d = 1;
  if (chars.length) {
    while (d < 4 && chars.length * 6 - 1 > n * d) d++;
    const fit = Math.floor((n * d + 1) / 6);
    if (chars.length > fit) { chars = chars.slice(0, fit); warnings.push(`Beschriftung zu lang – gekürzt auf „${chars.join('').trim()}“.`); }
  }
  const cell = module / d, cols = n * d;
  const labelW = chars.length ? chars.length * 6 - 1 : 0;
  const rows = n * d + (labelW ? d + 7 : 0);
  const grid = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) =>
    r < n * d ? !!q.modules.get(Math.floor(r / d), Math.floor(c / d)) : false));
  if (labelW) {
    const top = n * d + d, left = Math.floor((cols - labelW) / 2);
    chars.forEach((ch, i) => { const g = glyph(ch); for (let r = 0; r < 7; r++) for (let x = 0; x < 5; x++) if (g[r][x] === '#') grid[top + r][left + i * 6 + x] = true; });
  }
  const margin = quiet * module;
  const height = margin + rows * cell + margin;
  const radius = Math.min(opts.radius, margin);
  if (module < 1.2) warnings.push(`Module nur ${module.toFixed(2).replace('.', ',')} mm breit – für sicheres Scannen größer drucken (mind. ${Math.ceil(1.2 * (n + 2 * quiet))} mm).`);
  if (labelW && cell < 0.6) warnings.push(`Beschriftung sehr fein (${cell.toFixed(2).replace('.', ',')} mm je Pixel) – kürzer fassen oder größer drucken.`);
  const L = opts.layer;
  const codeHeight = +(opts.codeLayers * L).toFixed(4);
  let thickness: number, baseHeight: number;
  if (opts.mode === 'flush') {
    const layers = Math.max(opts.baseLayers, opts.codeLayers + 2);
    thickness = +(layers * L).toFixed(4); baseHeight = thickness;
  } else {
    baseHeight = +(opts.baseLayers * L).toFixed(4); thickness = +(baseHeight + codeHeight).toFixed(4);
  }
  return {
    opts, width, height, radius, module, modules: n, cell, grid, gridX: margin, gridTop: height - margin,
    label: chars.join('').trim(), labelPixel: labelW ? cell : null, thickness, codeHeight, baseHeight,
    changeAt: opts.mode === 'flush' ? 0 : baseHeight, layerNo: opts.mode === 'flush' ? 1 : opts.baseLayers + 1, warnings,
  };
}

/** Meshes für Platte und Code (für Tests separat abrufbar). */
export function buildMeshes(L: Qr3dModel): { plate: Mesh; code: Mesh } {
  const plate = new Mesh(), code = new Mesh();
  const outline = roundedOutline(L.width, L.height, L.radius);
  const gx0 = L.gridX, gx1 = L.gridX + L.grid[0].length * L.cell, gy1 = L.gridTop, gy0 = L.gridTop - L.grid.length * L.cell;
  if (L.opts.mode === 'raised') {
    prism(plate, outline, 0, L.baseHeight);
    extrudeCells(code, L.grid, L.cell, gx0, gy1, L.baseHeight, L.baseHeight + L.codeHeight);
    return { plate, code };
  }
  const h = L.codeHeight;
  prism(plate, outline, h, L.thickness);                                                    // massiver Teil oben
  prism(plate, clip(outline, (p) => p[1] - gy1), 0, h);                                     // Rand oben
  prism(plate, clip(outline, (p) => gy0 - p[1]), 0, h);                                     // Rand unten
  const mid = clip(clip(outline, (p) => gy1 - p[1]), (p) => p[1] - gy0);
  prism(plate, clip(mid, (p) => gx0 - p[0]), 0, h);                                         // Rand links
  prism(plate, clip(mid, (p) => p[0] - gx1), 0, h);                                         // Rand rechts
  extrudeCells(plate, L.grid.map((row) => row.map((x) => !x)), L.cell, gx0, gy1, 0, h);      // Hintergrund zwischen den Modulen
  extrudeCells(code, L.grid, L.cell, gx0, gy1, 0, h);
  plate.mirrorX(L.width); code.mirrorX(L.width);                                            // Schauseite liegt unten
  return { plate, code };
}

const f = (x: number) => (Math.round(x * 1000) / 1000).toString();

function meshXml(m: Mesh): string {
  const vs: string[] = [], ts: string[] = [];
  for (let i = 0; i < m.v.length; i += 3) vs.push(`<vertex x="${f(m.v[i])}" y="${f(m.v[i + 1])}" z="${f(m.v[i + 2])}"/>`);
  for (let i = 0; i < m.t.length; i += 3) ts.push(`<triangle v1="${m.t[i]}" v2="${m.t[i + 1]}" v3="${m.t[i + 2]}"/>`);
  return `<mesh><vertices>${vs.join('')}</vertices><triangles>${ts.join('')}</triangles></mesh>`;
}

const xmlEsc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function printHint(L: Qr3dModel): string {
  return L.opts.mode === 'flush'
    ? `Schauseite unten auf dem Druckbett; zweite Farbe nur in Schicht 1–${L.opts.codeLayers} (Mehrfarbsystem)`
    : `Farbwechsel ab ${f(L.changeAt)} mm (Schicht ${L.layerNo}) bei ${f(L.opts.layer)} mm Schichthöhe`;
}

/** Fertige 3MF-Datei. */
export function qr3mf(L: Qr3dModel, title: string): Buffer {
  const { plate, code } = buildMeshes(L);
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="de-DE" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<metadata name="Title">${xmlEsc(title)}</metadata>
<metadata name="Application">Photo Party</metadata>
<metadata name="Description">QR-Code: ${xmlEsc(printHint(L))}</metadata>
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

/** Ansicht der Schauseite als SVG (Vorschau in der Verwaltung, nicht gespiegelt). */
export function qr3dPreviewSvg(L: Qr3dModel): string {
  const parts: string[] = [];
  L.grid.forEach((row, r) => {
    let c = 0;
    while (c < row.length) {
      if (!row[c]) { c++; continue; }
      const start = c; while (c < row.length && row[c]) c++;
      parts.push(`<rect x="${f(L.gridX + start * L.cell)}" y="${f(L.height - L.gridTop + r * L.cell)}" width="${f((c - start) * L.cell + 0.01)}" height="${f(L.cell + 0.01)}"/>`);
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 ${f(L.width + 2)} ${f(L.height + 2)}">` +
    `<rect x="0" y="0" width="${f(L.width)}" height="${f(L.height)}" rx="${f(L.radius)}" fill="#f4f1ea" stroke="#9a948a" stroke-width="0.4"/>` +
    `<g fill="#1e1e1e">${parts.join('')}</g></svg>`;
}
