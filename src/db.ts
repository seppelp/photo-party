// Datenbank (SQLite, in Node eingebaut). Eine Datei unter DATA_DIR/party.db, dazu die Bilder unter DATA_DIR/events/<id>/.
import fs from 'node:fs';
import path from 'node:path';
import { parseLatLon } from './exif.ts';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { SEED_POOLS, RECORD_UPGRADES } from './seed-tasks.ts';

export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'party.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL DEFAULT '',
  welcome TEXT NOT NULL DEFAULT '',
  password TEXT NOT NULL,
  theme TEXT NOT NULL DEFAULT '{}',
  settings TEXT NOT NULL DEFAULT '{}',
  cover TEXT,
  box_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS guests (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  blocked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pools (
  id INTEGER PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  description TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS library (
  id INTEGER PRIMARY KEY,
  pool_id INTEGER NOT NULL REFERENCES pools(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 1,
  once INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 1,
  once INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  guest_id INTEGER REFERENCES guests(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS hand (
  guest_id INTEGER NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  dealt_at TEXT NOT NULL,
  PRIMARY KEY (guest_id, task_id)
);
CREATE TABLE IF NOT EXISTS skipped (
  guest_id INTEGER NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (guest_id, task_id)
);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  guest_id INTEGER REFERENCES guests(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'guest',
  task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  file TEXT NOT NULL,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  taken_at TEXT,
  created_at TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  approved INTEGER NOT NULL DEFAULT 1,
  hash TEXT,
  UNIQUE (event_id, hash)
);
CREATE INDEX IF NOT EXISTS photos_event ON photos(event_id, id);
CREATE INDEX IF NOT EXISTS photos_task ON photos(task_id);
CREATE INDEX IF NOT EXISTS tasks_event ON tasks(event_id);
CREATE TABLE IF NOT EXISTS admins (
  name TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  exp INTEGER NOT NULL
);
`);

// Migration: Gastgeber-Konten gehören zu genau einer Feier (event_id); NULL = Verwaltung mit Zugriff auf alles
if (!(db.prepare('PRAGMA table_info(admins)').all() as any[]).some((c) => c.name === 'event_id'))
  db.exec('ALTER TABLE admins ADD COLUMN event_id INTEGER REFERENCES events(id) ON DELETE CASCADE');
// Migration: Herkunft eines Fotobox-Bildes (Dateiname in der Fotobox-Galerie), damit der Abgleich nichts doppelt lädt
if (!(db.prepare('PRAGMA table_info(photos)').all() as any[]).some((c) => c.name === 'origin')) {
  db.exec('ALTER TABLE photos ADD COLUMN origin TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS photos_origin ON photos(event_id, origin) WHERE origin IS NOT NULL');
}

// Migration: Rekord-Aufgaben (record = 'max' | 'min', unit = Einheit des Werts) und Kommentar/Wert je Foto
const colsOf = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((c) => c.name);
for (const t of ['tasks', 'library']) if (!colsOf(t).includes('record')) {
  db.exec(`ALTER TABLE ${t} ADD COLUMN record TEXT`);
  db.exec(`ALTER TABLE ${t} ADD COLUMN unit TEXT NOT NULL DEFAULT ''`);
}
if (!colsOf('photos').includes('comment')) {
  db.exec('ALTER TABLE photos ADD COLUMN comment TEXT');
  db.exec('ALTER TABLE photos ADD COLUMN value REAL');
}
// Migration: Personen-Aufgaben („Mach ein Foto mit …“). person = Name wie angezeigt, person_key = normalisiert
if (!colsOf('photos').includes('person')) {
  db.exec('ALTER TABLE photos ADD COLUMN person TEXT');
  db.exec('ALTER TABLE photos ADD COLUMN person_key TEXT');
}
if (!colsOf('photos').includes('person_guest_id')) db.exec('ALTER TABLE photos ADD COLUMN person_guest_id INTEGER REFERENCES guests(id) ON DELETE SET NULL');
// pair_key = beide Namensschlüssel sortiert ("anna|ben"): ein Paar zählt nur einmal, egal wer fotografiert
if (!colsOf('photos').includes('pair_key')) db.exec('ALTER TABLE photos ADD COLUMN pair_key TEXT');
db.exec(`
CREATE INDEX IF NOT EXISTS photos_person ON photos(event_id, person_key) WHERE person_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS person_gone (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  person_key TEXT NOT NULL,
  reporter_id INTEGER NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (reporter_id, person_key)
);
CREATE TABLE IF NOT EXISTS person_hand (
  guest_id INTEGER NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
  person_key TEXT NOT NULL,
  dealt_at TEXT NOT NULL,
  PRIMARY KEY (guest_id, person_key)
);`);
// Migration: Tisch-Teams, Blitz-Challenges, Grüße
if (!colsOf('guests').includes('team')) db.exec('ALTER TABLE guests ADD COLUMN team TEXT');
if (!colsOf('guests').includes('avatar')) db.exec('ALTER TABLE guests ADD COLUMN avatar TEXT');
if (!colsOf('photos').includes('challenge_id')) db.exec('ALTER TABLE photos ADD COLUMN challenge_id INTEGER');
// Ein Gast auf mehreren Geräten (gleicher Name bestätigt, zusammengeführt): weitere Anmelde-Tokens je Gast
db.exec(`CREATE TABLE IF NOT EXISTS guest_tokens (
  token_hash TEXT PRIMARY KEY, guest_id INTEGER NOT NULL REFERENCES guests(id) ON DELETE CASCADE, created_at TEXT NOT NULL);`);
// Name bleibt an Fotos und Grüßen stehen, wenn der Gast gelöscht wird
if (!colsOf('photos').includes('guest_name')) db.exec('ALTER TABLE photos ADD COLUMN guest_name TEXT');
// Analoge Fotoaufgaben (Karten auf dem Tisch): Text bzw. Nummer der Karte; card_key = vereinheitlicht, je Gast einmal Punkte
if (!colsOf('photos').includes('card')) { db.exec('ALTER TABLE photos ADD COLUMN card TEXT'); db.exec('ALTER TABLE photos ADD COLUMN card_key TEXT'); }
// Videos: video = NULL (Foto) | convert (abspielbare Fassung entsteht noch) | ok | fail; taken_at = Aufnahmezeit aus der Datei
if (!colsOf('photos').includes('video')) {
  db.exec('ALTER TABLE photos ADD COLUMN video TEXT'); db.exec('ALTER TABLE photos ADD COLUMN duration REAL');
  db.exec('ALTER TABLE photos ADD COLUMN play_bytes INTEGER NOT NULL DEFAULT 0');
}
db.exec(`CREATE TABLE IF NOT EXISTS video_uploads (
  id TEXT PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE, guest_id INTEGER NOT NULL,
  hash TEXT NOT NULL, size INTEGER NOT NULL, updated_at TEXT NOT NULL);`);
// Diashow-Zugang ohne Namen: geheimer Link je Feier (nur lesen)
if (!colsOf('events').includes('show_token')) {
  db.exec('ALTER TABLE events ADD COLUMN show_token TEXT');
  for (const r of db.prepare('SELECT id FROM events').all() as any[]) db.prepare('UPDATE events SET show_token = ? WHERE id = ?').run(crypto.randomBytes(18).toString('base64url'), r.id);
}
db.exec(`
CREATE TABLE IF NOT EXISTS challenges (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 3,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS challenges_event ON challenges(event_id, id);
CREATE TABLE IF NOT EXISTS greetings (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  guest_id INTEGER REFERENCES guests(id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL,
  approved INTEGER NOT NULL DEFAULT 1,
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS greetings_event ON greetings(event_id, id);`);

/** Vergleichsschlüssel für Namen: „Tante  Gabi“ = „tante gabi“. */
export const nameKey = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('de');

export const now = () => new Date().toISOString();
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');

/* ---------- Typen und Standardwerte ---------- */
export interface Theme { primary: string; accent: string; bg: string; text: string; font: 'elegant' | 'modern' | 'verspielt' }
export interface Settings {
  visibility: 'all' | 'own';   // Gäste sehen alle Bilder oder nur die eigenen
  premoderate: boolean;        // Gäste-Bilder erst nach Freigabe sichtbar
  guestDownload: boolean;      // Gäste dürfen Bilder in voller Größe laden
  shareFull: boolean;          // „Teilen“ lädt Fotos in voller Auflösung hoch
  tasksFull: boolean;          // Aufgaben, Challenges, „Foto mit …“ in voller Auflösung (sonst verkleinert = schneller)
  handSize: number;            // Bingo: sichtbare Aufgaben je Gast (3–5)
  guestTasks: boolean;         // Gäste dürfen Aufgaben anlegen
  leaderboard: boolean;        // Rangliste zeigen
  maxEdge: number;             // längste Kante beim Speichern (px)
  uploadUntil: string;         // ISO-Datum; leer = unbegrenzt
  boxVisible: boolean;         // Fotobox-Bilder in der Galerie zeigen
  boxGalleryUrl: string;       // Galerie der Fotobox (z. B. all-inkl), wird regelmäßig abgeglichen; leer = aus
  slideshowSeconds: number;
  startTab: 'bingo' | 'share'; // Startseite der Gäste nach dem Anmelden
  personTasks: number;         // „Foto mit …“: so viele Namen sieht jeder Gast gleichzeitig (0 = aus)
  personPoints: number;        // Punkte je „Foto mit …“-Paar – für beide, je Paar nur einmal (erstes Foto zählt)
  goneReports: number;         // so viele „nicht mehr da“-Meldungen verschiedener Gäste blenden eine Person aus
  // Funktionen je Feier an/aus
  bingoOn: boolean;            // Foto-Bingo (normale Aufgaben)
  recordsOn: boolean;          // Rekord-Jagd
  personsOn: boolean;          // „Foto mit …“
  challengesOn: boolean;       // Blitz-Challenges
  cardsOn: boolean;            // Analoge Fotoaufgaben (Karten auf den Tischen) hochladen
  cardPoints: number;          // Punkte je Karte – je Gast und Karte einmal
  cardLabel: string;           // Beschriftung des Knopfs
  teamsOn: boolean;            // Tisch-Teams
  tables: string[];            // Tischnamen für die Tisch-Teams
  greetingsOn: boolean;        // Grüße an die Gastgeber
  greetingsTo: string;         // an wen („das Brautpaar“, „Oma Erna“ …)
  musicOn: boolean;            // Reiter „Musik“: Link zu einer Musikwunsch-Seite (z. B. musikwunschapp.de)
  musicUrl: string;            // https-Link; Einbetten verbieten solche Seiten meist, daher Knopf zum Öffnen
  musicText: string;           // kurzer Text über dem Knopf
  videosOn: boolean;           // Gäste dürfen beim „Teilen“ auch Videos hochladen
  videoMaxGb: number;          // Platz für alle Videos dieser Feier zusammen
  keepGps: boolean;            // Aufnahmeort behalten – nur bei Fotos im Umkreis der Location
  venueLat: number | null;     // Location (aus Google Maps kopiert)
  venueLon: number | null;
}
export const DEFAULT_THEME: Theme = { primary: '#7a5c4f', accent: '#c9a27e', bg: '#fbf7f2', text: '#2e2723', font: 'elegant' };
export const DEFAULT_SETTINGS: Settings = {
  visibility: 'all', premoderate: false, guestDownload: true, shareFull: true, tasksFull: false, handSize: 4, guestTasks: true, leaderboard: true,
  maxEdge: 3000, uploadUntil: '', boxVisible: true, boxGalleryUrl: '', slideshowSeconds: 7, startTab: 'bingo', personTasks: 2, personPoints: 1, goneReports: 3,
  bingoOn: true, recordsOn: true, personsOn: true, challengesOn: true, cardsOn: false, cardPoints: 1, cardLabel: 'Aufgabe von der Karte', teamsOn: false, tables: [], greetingsOn: true, greetingsTo: 'das Brautpaar',
  musicOn: false, musicUrl: '', musicText: 'Welches Lied darf heute nicht fehlen? Wünsch es dir beim DJ.',
  videosOn: false, videoMaxGb: 100,
  keepGps: false, venueLat: null, venueLon: null,
};
const HEX = /^#[0-9a-fA-F]{6}$/;

export function cleanTheme(t: any, base: Theme = DEFAULT_THEME): Theme {
  const out = { ...base };
  for (const k of ['primary', 'accent', 'bg', 'text'] as const) if (typeof t?.[k] === 'string' && HEX.test(t[k])) out[k] = t[k];
  if (['elegant', 'modern', 'verspielt'].includes(t?.font)) out.font = t.font;
  return out;
}
export function cleanSettings(s: any, base: Settings = DEFAULT_SETTINGS): Settings {
  const out = { ...base };
  if (s?.visibility === 'all' || s?.visibility === 'own') out.visibility = s.visibility;
  if (s?.startTab === 'bingo' || s?.startTab === 'share') out.startTab = s.startTab;
  for (const k of ['premoderate', 'guestDownload', 'shareFull', 'tasksFull', 'guestTasks', 'leaderboard', 'boxVisible', 'bingoOn', 'recordsOn', 'personsOn', 'challengesOn', 'cardsOn', 'teamsOn', 'greetingsOn', 'musicOn', 'videosOn', 'keepGps'] as const)
    if (typeof s?.[k] === 'boolean') out[k] = s[k];
  if (Array.isArray(s?.tables)) {
    const seen = new Set<string>();
    out.tables = s.tables.filter((t: unknown) => typeof t === 'string').map((t: string) => t.replace(/\s+/g, ' ').trim().slice(0, 30))
      .filter((t: string) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, 60);
  }
  if (s?.venue !== undefined) {
    const v = parseLatLon(s.venue);
    out.venueLat = v ? v.lat : null; out.venueLon = v ? v.lon : null;
  } else if (typeof s?.venueLat === 'number' && typeof s?.venueLon === 'number' && Math.abs(s.venueLat) <= 90 && Math.abs(s.venueLon) <= 180) {
    out.venueLat = s.venueLat; out.venueLon = s.venueLon;
  }
  if (typeof s?.musicUrl === 'string') {
    const u = s.musicUrl.trim();
    if (u === '') out.musicUrl = '';
    else try { const x = new URL(u); if (x.protocol === 'https:' && !x.username && !x.password && u.length <= 300) out.musicUrl = x.href; } catch { /* ungültig: alter Wert bleibt */ }
  }
  if (typeof s?.musicText === 'string') out.musicText = s.musicText.replace(/\s+/g, ' ').trim().slice(0, 200) || DEFAULT_SETTINGS.musicText;
  if (typeof s?.greetingsTo === 'string') out.greetingsTo = s.greetingsTo.replace(/\s+/g, ' ').trim().slice(0, 60) || DEFAULT_SETTINGS.greetingsTo;
  if (typeof s?.boxGalleryUrl === 'string') {
    const u = s.boxGalleryUrl.trim();
    if (u === '' || boxGalleryAllowed(u)) out.boxGalleryUrl = u === '' ? '' : u.replace(/\/?(index\.php)?$/, '/');
  }
  if (Number.isInteger(s?.handSize)) out.handSize = Math.min(6, Math.max(1, s.handSize));
  if (Number.isInteger(s?.personTasks)) out.personTasks = Math.min(6, Math.max(0, s.personTasks));
  if (Number.isInteger(s?.personPoints)) out.personPoints = Math.min(10, Math.max(1, s.personPoints));
  if (Number.isInteger(s?.cardPoints)) out.cardPoints = Math.min(20, Math.max(1, s.cardPoints));
  if (typeof s?.cardLabel === 'string') out.cardLabel = s.cardLabel.replace(/\s+/g, ' ').trim().slice(0, 40) || DEFAULT_SETTINGS.cardLabel;
  if (Number.isInteger(s?.goneReports)) out.goneReports = Math.min(20, Math.max(1, s.goneReports));
  if (Number.isInteger(s?.videoMaxGb)) out.videoMaxGb = Math.min(10000, Math.max(1, s.videoMaxGb));
  if (Number.isInteger(s?.maxEdge)) out.maxEdge = Math.min(8000, Math.max(1024, s.maxEdge));
  if (Number.isInteger(s?.slideshowSeconds)) out.slideshowSeconds = Math.min(60, Math.max(3, s.slideshowSeconds));
  if (typeof s?.uploadUntil === 'string' && (s.uploadUntil === '' || /^\d{4}-\d{2}-\d{2}$/.test(s.uploadUntil))) out.uploadUntil = s.uploadUntil;
  return out;
}

/** Nur https und nur freigegebene Hosts (Schutz davor, dass der Server beliebige Adressen abruft). */
export const BOX_GALLERY_HOSTS = (process.env.BOX_GALLERY_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
export function boxGalleryAllowed(u: string): boolean {
  try { const x = new URL(u); return x.protocol === 'https:' && BOX_GALLERY_HOSTS.includes(x.hostname.toLowerCase()) && !x.username && !x.password && !x.port; }
  catch { return false; }
}

export interface EventRow {
  id: number; slug: string; title: string; subtitle: string; date: string; welcome: string; password: string;
  theme: Theme; settings: Settings; cover: string | null; box_token: string; show_token: string; created_at: string; archived: number;
}
function toEvent(r: any): EventRow | null {
  if (!r) return null;
  let theme = {}, settings = {};
  try { theme = JSON.parse(r.theme); } catch { /* Standard */ }
  try { settings = JSON.parse(r.settings); } catch { /* Standard */ }
  return { ...r, theme: cleanTheme(theme), settings: cleanSettings(settings) };
}

/* ---------- Feiern ---------- */
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/;
export const RESERVED = new Set(['www', 'admin', 'api', 'mail', 'party', 'test', 'static']);
export const eventBySlug = (slug: string) => toEvent(db.prepare('SELECT * FROM events WHERE slug = ?').get(slug));
export const eventById = (id: number) => toEvent(db.prepare('SELECT * FROM events WHERE id = ?').get(id));
export const listEvents = () => (db.prepare(`SELECT e.*,
  (SELECT COUNT(*) FROM photos p WHERE p.event_id = e.id) AS photo_count,
  (SELECT COUNT(*) FROM guests g WHERE g.event_id = e.id) AS guest_count
  FROM events e ORDER BY e.archived, e.date DESC, e.id DESC`).all() as any[]).map((r) => ({ ...toEvent(r)!, photo_count: r.photo_count, guest_count: r.guest_count }));

export function validateEventInput(b: any, partial: boolean): string | null {
  if (!partial || b.slug !== undefined) {
    if (typeof b.slug !== 'string' || !SLUG_RE.test(b.slug)) return 'Adresse: 3–48 Zeichen, nur a–z, 0–9 und Bindestrich (nicht am Anfang/Ende)';
    if (RESERVED.has(b.slug)) return 'Diese Adresse ist reserviert';
  }
  if (!partial || b.title !== undefined) if (typeof b.title !== 'string' || !b.title.trim() || b.title.length > 120) return 'Titel fehlt oder ist zu lang';
  if (!partial || b.password !== undefined) if (typeof b.password !== 'string' || b.password.trim().length < 4 || b.password.length > 64) return 'Passwort: 4–64 Zeichen';
  for (const k of ['subtitle', 'date', 'welcome']) if (b[k] !== undefined && (typeof b[k] !== 'string' || b[k].length > 2000)) return `${k} ungültig`;
  return null;
}
export function createEvent(b: any): EventRow | string {
  const err = validateEventInput(b, false);
  if (err) return err;
  if (eventBySlug(b.slug)) return 'Diese Adresse ist schon vergeben';
  const r = db.prepare(`INSERT INTO events (slug, title, subtitle, date, welcome, password, theme, settings, box_token, show_token, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    b.slug, b.title.trim(), String(b.subtitle ?? ''), String(b.date ?? ''), String(b.welcome ?? ''), b.password.trim(),
    JSON.stringify(cleanTheme(b.theme)), JSON.stringify(cleanSettings(b.settings)), randomToken(24), randomToken(18), now());
  return eventById(Number(r.lastInsertRowid))!;
}
export function updateEvent(id: number, b: any): EventRow | string {
  const ev = eventById(id);
  if (!ev) return 'Feier nicht gefunden';
  const err = validateEventInput(b, true);
  if (err) return err;
  if (b.slug !== undefined && b.slug !== ev.slug && eventBySlug(b.slug)) return 'Diese Adresse ist schon vergeben';
  const next = {
    slug: b.slug ?? ev.slug, title: (b.title ?? ev.title).trim(), subtitle: b.subtitle ?? ev.subtitle, date: b.date ?? ev.date,
    welcome: b.welcome ?? ev.welcome, password: (b.password ?? ev.password).trim(),
    theme: JSON.stringify(cleanTheme(b.theme ?? {}, ev.theme)), settings: JSON.stringify(cleanSettings(b.settings ?? {}, ev.settings)),
    archived: typeof b.archived === 'boolean' ? Number(b.archived) : ev.archived,
  };
  db.prepare(`UPDATE events SET slug=?, title=?, subtitle=?, date=?, welcome=?, password=?, theme=?, settings=?, archived=? WHERE id=?`)
    .run(next.slug, next.title, next.subtitle, next.date, next.welcome, next.password, next.theme, next.settings, next.archived, id);
  // Neues Passwort: alle Gäste müssen sich neu anmelden
  if (b.password !== undefined && b.password.trim() !== ev.password) db.prepare('UPDATE guests SET token_hash = ? || id WHERE event_id = ?').run('revoked:' + randomToken(8) + ':', id);
  return eventById(id)!;
}
export const setCover = (id: number, file: string | null) => db.prepare('UPDATE events SET cover = ? WHERE id = ?').run(file, id);
export const rotateBoxToken = (id: number) => db.prepare('UPDATE events SET box_token = ? WHERE id = ?').run(randomToken(24), id);
export function deleteEvent(id: number): void {
  db.prepare('DELETE FROM events WHERE id = ?').run(id);
  fs.rmSync(path.join(DATA_DIR, 'events', String(id)), { recursive: true, force: true });
}
export const eventDir = (id: number) => path.join(DATA_DIR, 'events', String(id));

/* ---------- Gäste ---------- */
export interface Guest { id: number; event_id: number; name: string; blocked: number; team?: string | null; avatar?: string | null }
export const NAME_MAX = 40;
export function cleanName(n: unknown): string | null {
  if (typeof n !== 'string') return null;
  const s = n.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  return s.length >= 1 && s.length <= NAME_MAX ? s : null;
}
export function createGuest(eventId: number, name: string, team: string | null = null): { guest: Guest; token: string } {
  const token = randomToken(32);
  const r = db.prepare('INSERT INTO guests (event_id, name, token_hash, created_at, last_seen, team) VALUES (?, ?, ?, ?, ?, ?)').run(eventId, name, sha256(token), now(), now(), team);
  return { guest: { id: Number(r.lastInsertRowid), event_id: eventId, name, blocked: 0, team }, token };
}
/** Tisch nur aus der Liste der Feier (sonst null). */
export const cleanTeam = (ev: EventRow, t: unknown): string | null =>
  typeof t === 'string' ? ev.settings.tables.find((x) => x.toLowerCase() === t.trim().toLowerCase()) ?? null : null;
export const setGuestTeam = (id: number, team: string | null) => db.prepare('UPDATE guests SET team = ? WHERE id = ?').run(team, id);
const seen = new Map<number, number>();
export function guestByToken(eventId: number, token: string | undefined): Guest | null {
  if (!token) return null;
  const h = sha256(token);
  const g = (db.prepare('SELECT id, event_id, name, blocked, team, avatar FROM guests WHERE token_hash = ? AND event_id = ?').get(h, eventId)
    ?? db.prepare('SELECT g.id, g.event_id, g.name, g.blocked, g.team, g.avatar FROM guest_tokens t JOIN guests g ON g.id = t.guest_id WHERE t.token_hash = ? AND g.event_id = ?').get(h, eventId)) as unknown as Guest | undefined;
  if (!g || g.blocked) return null;
  const t = Date.now();
  if ((seen.get(g.id) ?? 0) < t - 60000) { seen.set(g.id, t); db.prepare('UPDATE guests SET last_seen = ? WHERE id = ?').run(now(), g.id); }
  return g;
}
export const renameGuest = (id: number, name: string) => db.prepare('UPDATE guests SET name = ? WHERE id = ?').run(name, id);
export const listGuests = (eventId: number) => db.prepare(`SELECT g.id, g.name, g.created_at, g.last_seen, g.blocked, g.team, g.avatar,
  (SELECT COUNT(*) FROM photos p WHERE p.guest_id = g.id) AS photos
  FROM guests g WHERE g.event_id = ? ORDER BY g.last_seen DESC`).all(eventId);
export const setGuestBlocked = (eventId: number, id: number, blocked: boolean) =>
  db.prepare('UPDATE guests SET blocked = ? WHERE id = ? AND event_id = ?').run(Number(blocked), id, eventId);

/* ---------- Aufgaben-Bibliothek (Pools) ---------- */
export function seedLibrary(): void {
  const n = (db.prepare('SELECT COUNT(*) AS n FROM pools').get() as any).n;
  if (n > 0) return;
  const insPool = db.prepare('INSERT INTO pools (name, description) VALUES (?, ?)');
  const insTask = db.prepare('INSERT INTO library (pool_id, text, points, once, record, unit) VALUES (?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  try {
    for (const p of SEED_POOLS) {
      const id = Number(insPool.run(p.name, p.description).lastInsertRowid);
      for (const t of p.tasks) insTask.run(id, t.text, t.points ?? 1, t.once ? 1 : 0, t.record ?? null, t.unit ?? '');
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** Einmalig (PRAGMA user_version 1): Rekord-Aufgaben in bestehende Bibliotheken und noch unbenutzte Feier-Aufgaben übernehmen. */
export function upgradeRecords(): void {
  if ((db.prepare('PRAGMA user_version').get() as any).user_version >= 1) return;
  db.exec('BEGIN');
  try {
    for (const u of RECORD_UPGRADES) {
      const pool = db.prepare('SELECT id FROM pools WHERE name = ?').get(u.pool) as any;
      if (pool) {
        const r = db.prepare('UPDATE library SET record = ?, unit = ?, once = 0 WHERE pool_id = ? AND text = ?').run(u.record, u.unit, pool.id, u.text);
        if (!r.changes) db.prepare('INSERT INTO library (pool_id, text, points, once, record, unit) VALUES (?, ?, ?, 0, ?, ?)').run(pool.id, u.text, u.points, u.record, u.unit);
      }
      // Feier-Aufgaben nur umstellen, solange noch niemand dafür ein Foto eingereicht hat
      db.prepare(`UPDATE tasks SET record = ?, unit = ?, once = 0 WHERE text = ? AND record IS NULL
        AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.task_id = tasks.id)`).run(u.record, u.unit, u.text);
    }
    db.exec('PRAGMA user_version = 1');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** Art einer Aufgabe aus der Eingabe: kind = normal | once | max | min (oder altes once=true). */
export function taskKind(b: any, cur?: { once: number; record: string | null; unit: string }): { once: number; record: string | null; unit: string } {
  let once = cur?.once ?? 0, record = cur?.record ?? null;
  if (typeof b.kind === 'string') {
    once = b.kind === 'once' ? 1 : 0;
    record = b.kind === 'max' || b.kind === 'min' ? b.kind : null;
  } else if (b.once !== undefined) { once = b.once ? 1 : 0; if (once) record = null; }
  const unit = typeof b.unit === 'string' ? b.unit.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 20) : cur?.unit ?? '';
  return { once: record ? 0 : once, record, unit: record ? unit : '' };
}
export const listPools = () => (db.prepare('SELECT * FROM pools ORDER BY name').all() as any[]).map((p) => ({
  ...p, tasks: db.prepare('SELECT id, text, points, once, record, unit FROM library WHERE pool_id = ? ORDER BY id').all(p.id),
}));
export const TASK_MAX = 200;
export function cleanTaskText(t: unknown): string | null {
  if (typeof t !== 'string') return null;
  const s = t.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length >= 3 && s.length <= TASK_MAX ? s : null;
}
const clampPoints = (p: unknown) => (Number.isInteger(p) ? Math.min(10, Math.max(1, p as number)) : 1);
export function createPool(name: unknown, description: unknown): any {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n || n.length > 60) return 'Name fehlt oder ist zu lang';
  if (db.prepare('SELECT 1 FROM pools WHERE name = ?').get(n)) return 'Pool gibt es schon';
  const r = db.prepare('INSERT INTO pools (name, description) VALUES (?, ?)').run(n, String(description ?? '').slice(0, 300));
  return { id: Number(r.lastInsertRowid) };
}
export const deletePool = (id: number) => db.prepare('DELETE FROM pools WHERE id = ?').run(id);
export function addLibraryTask(poolId: number, b: any): any {
  const text = cleanTaskText(b.text);
  if (!text) return 'Aufgabe: 3–200 Zeichen';
  if (!db.prepare('SELECT 1 FROM pools WHERE id = ?').get(poolId)) return 'Pool nicht gefunden';
  const k = taskKind(b);
  const r = db.prepare('INSERT INTO library (pool_id, text, points, once, record, unit) VALUES (?, ?, ?, ?, ?, ?)').run(poolId, text, clampPoints(b.points), k.once, k.record, k.unit);
  return { id: Number(r.lastInsertRowid) };
}
export function updateLibraryTask(id: number, b: any): string | null {
  const t = db.prepare('SELECT * FROM library WHERE id = ?').get(id) as any;
  if (!t) return 'Aufgabe nicht gefunden';
  const text = b.text !== undefined ? cleanTaskText(b.text) : t.text;
  if (!text) return 'Aufgabe: 3–200 Zeichen';
  const k = taskKind(b, t);
  db.prepare('UPDATE library SET text=?, points=?, once=?, record=?, unit=? WHERE id=?').run(text, b.points !== undefined ? clampPoints(b.points) : t.points, k.once, k.record, k.unit, id);
  return null;
}
export const deleteLibraryTask = (id: number) => db.prepare('DELETE FROM library WHERE id = ?').run(id);

/** Übernimmt einen Pool in die Feier (Kopie; Texte, die es dort schon gibt, werden übersprungen). */
export function importPool(eventId: number, poolId: number): number {
  const existing = new Set((db.prepare('SELECT text FROM tasks WHERE event_id = ?').all(eventId) as any[]).map((r) => r.text.toLowerCase()));
  const pool = db.prepare('SELECT name FROM pools WHERE id = ?').get(poolId) as any;
  if (!pool) return 0;
  const ins = db.prepare('INSERT INTO tasks (event_id, text, points, once, record, unit, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  let n = 0;
  for (const t of db.prepare('SELECT * FROM library WHERE pool_id = ?').all(poolId) as any[]) {
    if (existing.has(t.text.toLowerCase())) continue;
    ins.run(eventId, t.text, t.points, t.once, t.record, t.unit, pool.name, now()); n++;
  }
  return n;
}

/* ---------- Sicherungskopie der Datenbank ---------- */
// Konsistente Kopie nach DATA_DIR/backup/party.db (VACUUM INTO, dann atomar umbenennen). Ein externes
// Backup (rsync o. Ä.) kopiert dann diese Datei statt der laufenden party.db samt WAL.
export function snapshotDb(): string {
  const dir = path.join(DATA_DIR, 'backup');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.party-${process.pid}.db`), dest = path.join(dir, 'party.db');
  fs.rmSync(tmp, { force: true });
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  fs.renameSync(tmp, dest);
  return dest;
}

export function startDbSnapshots(): void {
  const minutes = Number(process.env.DB_SNAPSHOT_MINUTES ?? 60);
  if (!(minutes > 0)) return;
  const run = () => { try { snapshotDb(); } catch (e) { console.error('Datenbank-Sicherung fehlgeschlagen:', (e as Error).message); } };
  setTimeout(run, 30_000).unref();
  setInterval(run, minutes * 60_000).unref();
}

// Name bleibt an Grüßen stehen, wenn der Gast gelöscht wird (Tabelle greetings existiert hier sicher)
if (!colsOf('greetings').includes('guest_name')) db.exec('ALTER TABLE greetings ADD COLUMN guest_name TEXT');
