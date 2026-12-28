// Photo Party — Webserver.
// <BASE_DOMAIN> (z. B. party.example.com) = Verwaltung; <slug>.<BASE_DOMAIN> = Seite einer Feier für die Gäste.
// Caddy fragt vor jedem neuen Zertifikat /caddy-ask?domain=… (On-Demand-TLS), damit nur echte Feiern eins bekommen.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import sharp from 'sharp';
import { findGuestByName, addGuestToken, deleteGuest, resetGuests, mergeDuplicates, duplicateGroups, sameNameCandidates } from './guests.ts';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { cleanQr3dOptions, layoutQr3d, qr3mf, qr3dPreviewSvg, printHint } from './qr3d.ts';
import {
  db, now, seedLibrary, upgradeRecords, taskKind, eventBySlug, eventById, listEvents, createEvent, updateEvent, deleteEvent, setCover, rotateBoxToken, eventDir,
  boxGalleryAllowed, BOX_GALLERY_HOSTS, createGuest, guestByToken, renameGuest, cleanName, listGuests, setGuestBlocked, listPools, createPool, deletePool,
  addLibraryTask, updateLibraryTask, deleteLibraryTask, importPool, cleanTaskText, type EventRow, type Guest, startDbSnapshots, nameKey, cleanTeam, setGuestTeam } from './db.ts';
import { hand, reroll, swap, checkTaskForUpload, guestTask, leaderboard, guestStats, records, recordBest, personHand, checkPersonForUpload, reportGone, goneState, clearGone, teamLeaderboard, cardForUpload } from './bingo.ts';
import { challengeForGuest, challengeForUpload, startChallenge, endChallenge, listChallenges, activeChallenge, addGreeting, ownGreetings, publicGreetings, adminGreetings, greetingById, setGreetingFlags, deleteGreeting, greetingView } from './extras.ts';
import {
  savePhoto, photoById, visibleToGuest, guestPhotos, slideshowPhotos, adminPhotos, setPhotoFlags, deletePhoto, eventStats,
  fileFor, videoFile, playFile, originalFile, renderImage, backfillPhotoDates, guestDownloadable, downloadName, photoDate, MAX_UPLOAD, SIZES, kindCounts, cleanComment, type Size, type Kind, saveAvatar, setGuestAvatar, avatarFile } from './photos.ts';
import {
  verifyAdmin, createAdminSession, adminBySession, endAdminSession, blocked, failed, succeeded,
  listHosts, createHost, resetHost, deleteHost, type AdminInfo,
} from './auth.ts';
import { writeZip } from './zip.ts';
import { startVideo, appendVideo, finishVideo, startVideos, VideoError } from './videos.ts';
import { startBoxSync, syncEvent, syncStatus } from './boxsync.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(process.env.WEB_DIR ?? path.join(here, '..', 'web'));
const PORT = Number(process.env.PORT ?? 8099);
const HOST = process.env.HOST ?? '0.0.0.0';
const BASE = (process.env.BASE_DOMAIN ?? 'party.localhost').toLowerCase();
const GUEST_COOKIE = 'pf_g';
const SHOW_COOKIE = 'pf_s';   // Diashow ohne Namen: Wert = show_token der Feier
const ADMIN_COOKIE = 'pf_a';

seedLibrary();
upgradeRecords();

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.mp4': 'video/mp4',
};
const COMMON: Record<string, string> = {
  'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
  'Permissions-Policy': 'camera=(self), geolocation=(), microphone=()',
};

type Req = http.IncomingMessage;
type Res = http.ServerResponse;

function respond(req: Req, res: Res, status: number, headers: Record<string, string>, body: Buffer | string): void {
  let payload = typeof body === 'string' ? Buffer.from(body) : body;
  const h = { ...COMMON, ...headers };
  if (payload.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? '')) && /json|html|javascript|css|svg/.test(h['Content-Type'] ?? '')) {
    payload = zlib.gzipSync(payload); h['Content-Encoding'] = 'gzip'; h['Vary'] = 'Accept-Encoding';
  }
  h['Content-Length'] = String(payload.length);
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : payload);
}
const json = (req: Req, res: Res, status: number, body: unknown, extra: Record<string, string> = {}) =>
  respond(req, res, status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store', ...extra }, JSON.stringify(body));
const err = (req: Req, res: Res, status: number, msg: string, extra: Record<string, string> = {}) => json(req, res, status, { error: msg }, extra);
const parseCookies = (h: string | undefined): Record<string, string> =>
  Object.fromEntries((h ?? '').split(';').map((c) => c.trim().split('=')).filter((p) => p.length >= 2).map(([k, ...v]) => [k, v.join('=')]));
// Caddy hängt die echte Client-Adresse ans Ende von X-Forwarded-For an
const clientIp = (req: Req) => String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',').pop()!.trim();
const isHttps = (req: Req) => process.env.COOKIE_SECURE === '1' || req.headers['x-forwarded-proto'] === 'https';
const cookie = (req: Req, name: string, value: string, maxAge: number) =>
  `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
const hostOf = (req: Req) => String(req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
const portSuffix = (req: Req) => { const m = /:(\d+)$/.exec(String(req.headers.host ?? '')); return m && !isHttps(req) ? `:${m[1]}` : ''; };
const eventUrl = (req: Req, slug: string) => `${isHttps(req) || process.env.PUBLIC_HTTPS === '1' ? 'https' : 'http'}://${slug}.${BASE}${portSuffix(req)}/`;

function readJson(req: Req, limit = 64 * 1024): Promise<any> {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > limit) { reject(new Error('zu groß')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('ungültiges JSON')); } });
    req.on('error', reject);
  });
}
function readRaw(req: Req, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length'] ?? 0);
    if (len > limit) { reject(new Error('zu groß')); return; }
    let n = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > limit) { reject(new Error('zu groß')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
/** CSRF: eigener Header (erzwingt bei Cross-Origin einen Preflight, den wir nie erlauben) + Origin-Prüfung. */
const safeEq = (a: string | undefined | null, b: string | undefined | null) => {
  if (!a || !b) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const isViewer = (req: Req, ev: EventRow) => safeEq(parseCookies(req.headers.cookie)[SHOW_COOKIE], ev.show_token);

function csrfOk(req: Req): boolean {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.origin;
  if (req.headers['x-party'] !== '1') return false;
  try { return !origin || new URL(origin).host === req.headers.host; } catch { return false; }
}

function serveStatic(req: Req, res: Res, root: string, rel: string): void {
  const file = path.resolve(root, rel);
  if (file !== root && !file.startsWith(root + path.sep)) return respond(req, res, 403, { 'Content-Type': 'text/plain' }, 'Forbidden');
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return respond(req, res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Nicht gefunden');
  return respond(req, res, 200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' }, fs.readFileSync(file));
}
function serveFile(req: Req, res: Res, file: string, headers: Record<string, string> = {}): void {
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) return respond(req, res, 404, { 'Content-Type': 'text/plain' }, 'Nicht gefunden');
    const h: Record<string, string> = { ...COMMON, 'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'private, max-age=31536000, immutable', 'Accept-Ranges': 'bytes', ...headers };
    // Teilabruf: Safari spielt Videos nur damit ab, und Vorspulen lädt nicht alles
    let start = 0, end = st.size - 1, status = 200;
    const r = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (r && (r[1] || r[2])) {
      if (r[1]) { start = Number(r[1]); if (r[2]) end = Math.min(end, Number(r[2])); }
      else start = Math.max(0, st.size - Number(r[2]));
      if (start > end) return respond(req, res, 416, { 'Content-Type': 'text/plain', 'Content-Range': `bytes */${st.size}` }, '');
      status = 206; h['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    }
    res.writeHead(status, { ...h, 'Content-Length': String(st.size ? end - start + 1 : 0) });
    if (req.method === 'HEAD' || !st.size) return res.end();
    pipeline(fs.createReadStream(file, { start, end }), res, () => { /* Abbruch durch den Browser ist normal */ });
  });
}

/* ---------- Live-Kanal je Feier (Server-Sent Events) ---------- */
const channels = new Map<number, Set<Res>>();
function broadcast(eventId: number, event: string, data: unknown = {}): void {
  for (const c of channels.get(eventId) ?? []) c.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
setInterval(() => { for (const set of channels.values()) for (const c of set) c.write(': ping\n\n'); }, 25000).unref();
function openStream(req: Req, res: Res, eventId: number): void {
  res.writeHead(200, { ...COMMON, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  if (!channels.has(eventId)) channels.set(eventId, new Set());
  channels.get(eventId)!.add(res);
  req.on('close', () => channels.get(eventId)?.delete(res));
}

/* ---------- Ansichten ---------- */
function publicEvent(ev: EventRow) {
  return {
    slug: ev.slug, title: ev.title, subtitle: ev.subtitle, date: ev.date, welcome: ev.welcome, theme: ev.theme,
    cover: ev.cover ? `/cover/${ev.cover}` : null,
  };
}
function guestSettings(ev: EventRow) {
  const s = ev.settings;
  const closed = !!s.uploadUntil && new Date().toISOString().slice(0, 10) > s.uploadUntil;
  return { visibility: s.visibility, premoderate: s.premoderate, guestDownload: s.guestDownload, shareFull: s.shareFull, tasksFull: s.tasksFull, guestTasks: s.guestTasks, leaderboard: s.leaderboard, maxEdge: s.maxEdge, uploadUntil: s.uploadUntil, uploadsClosed: closed, slideshowSeconds: s.slideshowSeconds, handSize: s.handSize, boxVisible: s.boxVisible, startTab: s.startTab, personTasks: s.personTasks, personPoints: s.personPoints,
    bingoOn: s.bingoOn, recordsOn: s.recordsOn, personsOn: s.personsOn && s.personTasks > 0, challengesOn: s.challengesOn, cardsOn: s.cardsOn, cardPoints: s.cardPoints, cardLabel: s.cardLabel,
    teamsOn: s.teamsOn && s.tables.length > 0, tables: s.teamsOn ? s.tables : [], greetingsOn: s.greetingsOn, greetingsTo: s.greetingsTo,
    musicOn: s.musicOn && !!s.musicUrl, musicUrl: s.musicOn ? s.musicUrl : '', musicText: s.musicText, videosOn: s.videosOn,
    keepGps: s.keepGps && s.venueLat !== null };
}
const photoView = (p: any, g: Guest | null) => ({
  id: p.id, file: p.file, w: p.width, h: p.height, source: p.source, guest: p.source === 'box' ? 'Fotobox' : p.guest ?? 'Gast',
  task: p.task ?? null, card: p.card ?? null, points: p.points ?? null, at: p.taken_at || p.created_at, mine: !!g && p.guest_id === g.id, pending: !p.approved,
  comment: p.comment ?? null, person: p.person ?? null, challenge: p.challenge ?? null, value: p.record ? p.value : null, unit: p.record ? p.unit : null, record: p.record ?? null,
  video: p.video ? { s: p.duration ?? 0, v: p.video === 'convert' ? 0 : 1 } : null,   // v ändert die Adresse, sobald die abspielbare Fassung fertig ist
});
/** Zahl wie „94“ oder „2,5“ samt Einheit. */
const fmtValue = (v: number, unit: string) => `${String(Math.round(v * 100) / 100).replace('.', ',')}${unit ? ' ' + unit : ''}`;
const adminPhotoView = (p: any) => ({ ...photoView(p, null), hidden: !!p.hidden, approved: !!p.approved, guest_id: p.guest_id, created_at: p.created_at });

/* ---------- App-Symbol je Feier (Farben der Feier, vollflächig – iOS und Android runden selbst ab) ---------- */
const iconCache = new Map<string, Buffer>();
async function appIcon(ev: EventRow, size: number): Promise<Buffer> {
  const key = `${ev.id}:${size}:${ev.theme.primary}:${ev.theme.accent}`;
  const hit = iconCache.get(key); if (hit) return hit;
  const hex = (c: unknown, d: string) => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : d);
  const svg = fs.readFileSync(path.join(WEB, 'shared', 'icon.svg'), 'utf8')
    .replace('rx="14"', 'rx="0"').replaceAll('#7a5c4f', hex(ev.theme.primary, '#7a5c4f')).replaceAll('#c9a27e', hex(ev.theme.accent, '#c9a27e'));
  // Rand für „maskable“: Motiv auf 80 % verkleinern
  const inner = await sharp(Buffer.from(svg), { density: 300 }).resize(Math.round(size * 0.8), Math.round(size * 0.8)).png().toBuffer();
  const png = await sharp({ create: { width: size, height: size, channels: 4, background: hex(ev.theme.primary, '#7a5c4f') } })
    .composite([{ input: inner, gravity: 'center' }]).png().toBuffer();
  if (iconCache.size > 300) iconCache.clear();
  iconCache.set(key, png);
  return png;
}

/* ================================================================ Gäste */
async function guestApp(req: Req, res: Res, ev: EventRow, pathname: string, url: URL): Promise<void> {
  const method = req.method ?? 'GET';
  const g = guestByToken(ev.id, parseCookies(req.headers.cookie)[GUEST_COOKIE]);

  if (pathname.startsWith('/api/')) {
    // Fotobox lädt per Bearer-Token hoch (kein Browser, daher ohne CSRF-Header)
    if (pathname === '/api/box/upload' && method === 'POST') {
      const auth = String(req.headers.authorization ?? '');
      if (auth !== `Bearer ${ev.box_token}`) return err(req, res, 401, 'Token ungültig');
      return upload(req, res, ev, null);
    }
    if (!csrfOk(req)) return err(req, res, 403, 'verboten');
    if (pathname === '/api/event') return json(req, res, 200, { event: publicEvent(ev), guest: g ? { id: g.id, name: g.name, team: g.team ?? null, avatar: g.avatar ?? null } : null, viewer: !!g || isViewer(req, ev), settings: guestSettings(ev) });

    if (pathname === '/api/login' && method === 'POST') {
      const key = `g:${ev.id}:${clientIp(req)}`; const wait = blocked(key);
      if (wait) return err(req, res, 429, `Zu viele Versuche – bitte ${wait} s warten`, { 'Retry-After': String(wait) });
      const b = await readJson(req).catch(() => null);
      const name = cleanName(b?.name);
      if (!b || typeof b.password !== 'string' || b.password.length > 100) return err(req, res, 400, 'Ungültige Eingabe');
      if (b.password.trim().toLowerCase() !== ev.password.toLowerCase()) { failed(key, 8); return err(req, res, 401, 'Das Passwort stimmt nicht'); }
      if (!name) return err(req, res, 400, 'Bitte gib deinen Namen ein (max. 40 Zeichen)');
      succeeded(key);
      // Gleicher Name schon angemeldet? Erst nachfragen – so entstehen keine doppelten Gäste (Punkte bleiben zusammen)
      const cands = findGuestByName(ev.id, name) ? sameNameCandidates(ev.id, name, ev.settings.visibility === 'all') : [];
      // Bestätigt „Das bin ich“: die gewählte Person (Gast-ID) – nur ein Gast dieser Feier mit genau diesem Namen
      const same = cands.find((c) => c.id === Number(b.same)) ?? (b.same === true && cands.length === 1 ? cands[0] : null);
      if (cands.length && !same) return json(req, res, 409, { error: `Den Namen „${cands[0].name}“ gibt es schon.`, existing: cands[0].name, candidates: cands });
      if (same) {
        const tok = addGuestToken(same.id);
        const sg = guestByToken(ev.id, tok)!;
        return json(req, res, 200, { guest: { id: sg.id, name: sg.name, team: sg.team ?? null }, resumed: true }, { 'Set-Cookie': cookie(req, GUEST_COOKIE, tok, 180 * 24 * 3600) });
      }
      const { guest, token } = createGuest(ev.id, name, ev.settings.teamsOn ? cleanTeam(ev, b.team) : null);
      broadcast(ev.id, 'persons');   // neuer Name für die „Foto mit …“-Aufgaben der anderen
      return json(req, res, 200, { guest: { id: guest.id, name: guest.name, team: guest.team ?? null } }, { 'Set-Cookie': cookie(req, GUEST_COOKIE, token, 180 * 24 * 3600) });
    }
    // Lesend auch für die Diashow ohne Namen (geheimer Diashow-Link oder nur das Passwort)
    const viewer = !!g || isViewer(req, ev);
    if (pathname === '/api/show-login' && method === 'POST') {
      const key = `s:${ev.id}:${clientIp(req)}`; const wait = blocked(key);
      if (wait) return err(req, res, 429, `Zu viele Versuche – bitte ${wait} s warten`, { 'Retry-After': String(wait) });
      const b = await readJson(req).catch(() => null);
      if (typeof b?.password !== 'string' || b.password.trim().toLowerCase() !== ev.password.toLowerCase()) { failed(key, 8); return err(req, res, 401, 'Das Passwort stimmt nicht'); }
      succeeded(key);
      return json(req, res, 200, { ok: true }, { 'Set-Cookie': cookie(req, SHOW_COOKIE, ev.show_token, 30 * 24 * 3600) });
    }
    if (viewer) {
      if (pathname === '/api/leaderboard' && method === 'GET') {
        if (!ev.settings.leaderboard) return json(req, res, 200, { leaderboard: [], teams: [] });
        return json(req, res, 200, { leaderboard: leaderboard(ev), teams: ev.settings.teamsOn ? teamLeaderboard(ev) : [], me: g ? guestStats(ev, g) : null });
      }
      if (pathname === '/api/slideshow' && method === 'GET') {
        const photos = slideshowPhotos(ev, Number(url.searchParams.get('after')) || 0).map((p) => photoView(p, null));
        const s = ev.settings, c = s.challengesOn ? activeChallenge(ev) : null;
        return json(req, res, 200, { photos, leaderboard: s.leaderboard ? leaderboard(ev, 5) : [], teams: s.leaderboard && s.teamsOn ? teamLeaderboard(ev).slice(0, 5) : [],
          greetings: s.greetingsOn ? publicGreetings(ev).map(greetingView) : [], challenge: c ? { id: c.id, text: c.text, points: c.points, endsAt: c.ends_at } : null,
          url: eventUrl(req, ev.slug), settings: guestSettings(ev) });
      }
      if (pathname === '/api/stream') return openStream(req, res, ev.id);
      if (pathname === '/api/qr.svg' && method === 'GET') {
        // Einladen: QR-Code mit eingebautem Passwort (kennt der angemeldete Gast ohnehin)
        const svg = await QRCode.toString(`${eventUrl(req, ev.slug)}?k=${encodeURIComponent(ev.password)}`, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: '#000000', light: '#ffffff' } });
        return respond(req, res, 200, { 'Content-Type': MIME['.svg'], 'Cache-Control': 'no-store' }, svg);
      }
      if (pathname === '/api/password' && method === 'GET') return json(req, res, 200, { password: ev.password });
    }
    if (!g) return err(req, res, 401, 'nicht angemeldet');

    if (pathname === '/api/me' && method === 'GET') return json(req, res, 200, { guest: { id: g.id, name: g.name, team: g.team ?? null, avatar: g.avatar ?? null }, stats: guestStats(ev, g) });
    if (pathname === '/api/me/avatar' && method === 'POST') {
      if (!/^image\//.test(String(req.headers['content-type'] ?? ''))) return err(req, res, 415, 'Nur Bilder, bitte');
      let buf: Buffer;
      try { buf = await readRaw(req, MAX_UPLOAD); } catch { return err(req, res, 413, 'Bild zu groß'); }
      let file: string;
      try { file = await saveAvatar(ev.id, buf); } catch { return err(req, res, 422, 'Dieses Bild konnte nicht gelesen werden'); }
      setGuestAvatar(ev.id, g.id, file);
      broadcast(ev.id, 'persons'); broadcast(ev.id, 'leaderboard');
      return json(req, res, 200, { avatar: file });
    }
    if (pathname === '/api/me/avatar' && method === 'DELETE') {
      setGuestAvatar(ev.id, g.id, null);
      broadcast(ev.id, 'persons'); broadcast(ev.id, 'leaderboard');
      return json(req, res, 200, { avatar: null });
    }
    if (pathname === '/api/me' && method === 'POST') {
      const b = await readJson(req).catch(() => null);
      let name = g.name, team = g.team ?? null;
      if (b?.name !== undefined) {
        const n = cleanName(b.name);
        if (!n) return err(req, res, 400, 'Name: 1–40 Zeichen');
        if (findGuestByName(ev.id, n, g.id)) return err(req, res, 409, `„${n}“ ist schon angemeldet – bitte z. B. mit Anfangsbuchstaben des Nachnamens (${n} M.).`);
        renameGuest(g.id, n); name = n;
      }
      if (b?.team !== undefined && ev.settings.teamsOn) {
        team = cleanTeam(ev, b.team);
        setGuestTeam(g.id, team);
        broadcast(ev.id, 'leaderboard');
      }
      return json(req, res, 200, { guest: { id: g.id, name, team } });
    }
    if (pathname === '/api/logout' && method === 'POST') return json(req, res, 200, { ok: true }, { 'Set-Cookie': cookie(req, GUEST_COOKIE, '', 0) });
    if (pathname === '/api/hand' && method === 'GET') {
      const s = ev.settings;
      const ph = s.personsOn ? personHand(ev, g) : { persons: [], pool: 0 };
      return json(req, res, 200, { hand: s.bingoOn ? hand(ev, g) : [], records: s.recordsOn ? records(ev, g) : [], persons: ph.persons, personPool: ph.pool,
        challenge: challengeForGuest(ev, g), stats: guestStats(ev, g) });
    }
    if (pathname === '/api/greetings' && method === 'GET') return json(req, res, 200, { greetings: ownGreetings(ev, g).map(greetingView) });
    if (pathname === '/api/greetings' && method === 'POST') {
      if (!ev.settings.greetingsOn) return err(req, res, 403, 'Grüße sind bei dieser Feier ausgeschaltet');
      const r = addGreeting(ev, g, await readJson(req).catch(() => null));
      if (typeof r === 'string') return err(req, res, 400, r);
      if (r.approved) broadcast(ev.id, 'greeting', greetingView(greetingById(ev, r.id)));
      return json(req, res, 201, r);
    }
    if (pathname === '/api/persons/gone' && method === 'POST') {
      const b = await readJson(req).catch(() => null);
      if (typeof b?.key !== 'string' || !reportGone(ev, g, b.key)) return err(req, res, 400, 'Diese Person gibt es nicht');
      broadcast(ev.id, 'persons');
      const ph = personHand(ev, g);
      return json(req, res, 200, { persons: ph.persons, personPool: ph.pool });
    }
    if (pathname === '/api/hand/reroll' && method === 'POST') return json(req, res, 200, { hand: reroll(ev, g) });
    if (pathname === '/api/hand/swap' && method === 'POST') {
      const b = await readJson(req).catch(() => null);
      return json(req, res, 200, { hand: swap(ev, g, Number(b?.taskId)) });
    }
    if (pathname === '/api/tasks' && method === 'POST') {
      const b = await readJson(req).catch(() => null);
      if (!ev.settings.bingoOn) return err(req, res, 403, 'Foto-Aufgaben sind bei dieser Feier ausgeschaltet');
      const r = guestTask(ev, g, b?.text);
      if (typeof r === 'string') return err(req, res, 400, r);
      broadcast(ev.id, 'tasks');
      return json(req, res, 201, r);
    }
    if (pathname === '/api/upload' && method === 'POST') return upload(req, res, ev, g);
    if (pathname === '/api/video' || pathname.startsWith('/api/video/')) return videoApi(req, res, ev, g, pathname, url);
    if (pathname === '/api/photos' && method === 'GET') {
      const k = String(url.searchParams.get('kind') ?? 'all');
      const kind: Kind = (['all', 'mine', 'bingo', 'shared', 'video', 'box'] as const).includes(k as Kind) ? k as Kind : 'all';
      const before = Number(url.searchParams.get('before')) || 0;
      const list = guestPhotos(ev, g, { before, after: Number(url.searchParams.get('after')) || 0, limit: Number(url.searchParams.get('limit')) || 60, mine: kind === 'mine' || url.searchParams.get('mine') === '1', kind });
      return json(req, res, 200, { photos: list.map((p) => photoView(p, g)), counts: before ? undefined : kindCounts(ev, g) });
    }
    // Herunterladen: Liste (für „Alle auswählen“) und ZIP am Computer
    if ((pathname === '/api/downloadable' || pathname === '/api/zip') && method === 'GET') {
      const k = String(url.searchParams.get('kind') ?? 'all');
      const kind: Kind = (['all', 'mine', 'bingo', 'shared', 'video', 'box'] as const).includes(k as Kind) ? k as Kind : 'all';
      const raw = url.searchParams.get('ids');
      const ids = raw ? raw.split('.').map((x) => parseInt(x, 36)).filter((n) => Number.isInteger(n) && n > 0).slice(0, 5000) : undefined;
      const rows = guestDownloadable(ev, g, kind, ids).map((p) => { const d = photoDate(ev.id, p); return { ...p, local: d.local, at: d.at }; });
      if (pathname === '/api/downloadable') return json(req, res, 200, { photos: rows.map((p) => ({ id: p.id, file: p.file, video: !!p.video, bytes: p.bytes, name: downloadName(p), at: p.at })) });
      if (!rows.length) return err(req, res, 404, 'Keine Fotos ausgewählt');
      res.writeHead(200, { ...COMMON, 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${ev.slug}-fotos.zip"`, 'Cache-Control': 'no-store' });
      try { await writeZip(res, rows.reverse().map((p) => ({ name: downloadName(p), path: originalFile(ev.id, p), mtime: new Date(p.at) }))); res.end(); }
      catch (e) { console.error('ZIP abgebrochen:', (e as Error).message); res.destroy(); }
      return;
    }
    const pm = /^\/api\/photos\/(\d+)$/.exec(pathname);
    if (pm && method === 'PATCH') {
      // Gast ändert den Kommentar zu seinem eigenen Foto
      const p = photoById(ev.id, Number(pm[1]));
      if (!p || p.guest_id !== g.id) return err(req, res, 404, 'Nicht gefunden');
      const b = await readJson(req).catch(() => null);
      if (!b || typeof b.comment !== 'string') return err(req, res, 400, 'Ungültige Eingabe');
      db.prepare('UPDATE photos SET comment = ? WHERE id = ?').run(cleanComment(b.comment), p.id);
      const np = photoById(ev.id, p.id);
      if (np.approved) broadcast(ev.id, 'updated', photoView(np, null));
      return json(req, res, 200, { photo: photoView(np, g) });
    }
    if (pm && method === 'DELETE') {
      const p = photoById(ev.id, Number(pm[1]));
      if (!p || p.guest_id !== g.id) return err(req, res, 404, 'Nicht gefunden');
      deletePhoto(ev.id, p.id);
      broadcast(ev.id, 'removed', { id: p.id }); broadcast(ev.id, 'leaderboard');
      return json(req, res, 200, { ok: true });
    }
    return err(req, res, 404, 'unbekannt');
  }

  if (method !== 'GET' && method !== 'HEAD') return respond(req, res, 405, { 'Content-Type': 'text/plain' }, 'Method Not Allowed');
  const cm =/^\/cover\/([a-z0-9-]+\.jpg)$/.exec(pathname);
  if (cm) return ev.cover === cm[1] ? serveFile(req, res, path.join(eventDir(ev.id), cm[1])) : respond(req, res, 404, { 'Content-Type': 'text/plain' }, 'Nicht gefunden');
  const av = /^\/img\/avatar\/([0-9a-f]{24})\.webp$/.exec(pathname);
  if (av) {
    if (!g) return respond(req, res, 401, { 'Content-Type': 'text/plain' }, 'nicht angemeldet');
    if (!db.prepare('SELECT 1 FROM guests WHERE event_id = ? AND avatar = ?').get(ev.id, av[1])) return respond(req, res, 404, { 'Content-Type': 'text/plain' }, 'Nicht gefunden');
    return serveFile(req, res, avatarFile(ev.id, av[1]));
  }
  const im = /^\/img\/(full|preview|thumb)\/([0-9a-f]{24})\.(jpg|webp)$/.exec(pathname);
  if (im) {
    const p = db.prepare('SELECT * FROM photos WHERE event_id = ? AND file = ?').get(ev.id, im[2]) as any;
    if (!g) {
      // Diashow ohne Namen: nur freigegebene, sichtbare Bilder in Vorschaugröße
      if (!isViewer(req, ev)) return respond(req, res, 401, { 'Content-Type': 'text/plain' }, 'nicht angemeldet');
      if (im[1] !== 'preview' || !p || p.hidden || !p.approved || (p.source === 'box' && !ev.settings.boxVisible)) return respond(req, res, 404, { 'Content-Type': 'text/plain' }, 'Nicht gefunden');
      return serveFile(req, res, fileFor(ev.id, 'preview', p.file));
    }
    if (!visibleToGuest(ev, g, p)) return respond(req, res, 404, { 'Content-Type': 'text/plain' }, 'Nicht gefunden');
    const size = im[1] as Size;
    if (size === 'full' && !ev.settings.guestDownload && p.guest_id !== g.id) return respond(req, res, 403, { 'Content-Type': 'text/plain' }, 'Download abgeschaltet');
    const extra: Record<string, string> = url.searchParams.get('dl') === '1' ? { 'Content-Disposition': `attachment; filename="${downloadName({ ...p, local: photoDate(ev.id, p).local, guest: (db.prepare('SELECT name FROM guests WHERE id = ?').get(p.guest_id) as any)?.name ?? p.guest_name })}"` } : {};
    return serveFile(req, res, fileFor(ev.id, size, p.file), extra);
  }
  const vm = /^\/vid\/([0-9a-f]{24})\.mp4$/.exec(pathname);
  if (vm) {
    const p = db.prepare('SELECT * FROM photos WHERE event_id = ? AND file = ? AND video IS NOT NULL').get(ev.id, vm[1]) as any;
    const ok = g ? visibleToGuest(ev, g, p) : isViewer(req, ev) && !!p && !p.hidden && !!p.approved;
    if (!ok) return respond(req, res, g ? 404 : 401, { 'Content-Type': 'text/plain' }, 'Nicht gefunden');
    if (url.searchParams.get('dl') === '1') {
      if (!g || (!ev.settings.guestDownload && p.guest_id !== g.id)) return respond(req, res, 403, { 'Content-Type': 'text/plain' }, 'Download abgeschaltet');
      const guest = (db.prepare('SELECT name FROM guests WHERE id = ?').get(p.guest_id) as any)?.name ?? p.guest_name;
      return serveFile(req, res, videoFile(ev.id, p.file), { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(downloadName({ ...p, local: photoDate(ev.id, p).local, guest }))}` });
    }
    return serveFile(req, res, videoToPlay(ev.id, p));
  }
  if (pathname === '/manifest.webmanifest') {
    // „Zum Home-Bildschirm“: Auf dem iPhone hat die gespeicherte App eigenen Speicher (ohne das Login aus Safari).
    // Deshalb startet sie über einen Wiederanmelde-Link als derselbe Gast – Punkte und Fotos bleiben beim Namen.
    const tok = g ? parseCookies(req.headers.cookie)[GUEST_COOKIE] : null;
    return respond(req, res, 200, { 'Content-Type': MIME['.webmanifest'], 'Cache-Control': 'private, no-store' }, JSON.stringify({
      id: '/', name: ev.title, short_name: ev.title.slice(0, 24), lang: 'de', scope: '/', start_url: tok ? `/?resume=${encodeURIComponent(tok)}` : '/',
      display: 'standalone', background_color: ev.theme.bg, theme_color: ev.theme.primary,
      icons: [
        { src: '/app-icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/app-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/app-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        { src: '/shared/icon.svg', sizes: 'any', type: 'image/svg+xml' },
      ],
    }));
  }
  const ai = /^\/app-icon-(180|192|512)\.png$/.exec(pathname);
  if (ai) {
    const png = await appIcon(ev, Number(ai[1]));
    return respond(req, res, 200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' }, png);
  }
  // Start aus der gespeicherten App: Wiederanmelden als derselbe Gast, dann ohne Token weiter
  if (pathname === '/' && url.searchParams.has('resume')) {
    const t = url.searchParams.get('resume') ?? '';
    const back = guestByToken(ev.id, t);
    return respond(req, res, 302, { Location: '/', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      ...(back ? { 'Set-Cookie': cookie(req, GUEST_COOKIE, t, 180 * 24 * 3600) } : {}) }, '');
  }
  if (pathname.startsWith('/shared/')) return serveStatic(req, res, path.join(WEB, 'shared'), pathname.slice(8));
  if (pathname === '/diashow' || pathname === '/diashow/') {
    const t = url.searchParams.get('t');
    if (t) {
      // Geheimer Diashow-Link aus der Verwaltung: Cookie setzen, Token aus der Adresse entfernen
      const ok = safeEq(t, ev.show_token);
      return respond(req, res, 302, { Location: '/diashow', 'Cache-Control': 'no-store', ...(ok ? { 'Set-Cookie': cookie(req, SHOW_COOKIE, ev.show_token, 30 * 24 * 3600) } : {}) }, '');
    }
    return serveStatic(req, res, path.join(WEB, 'guest'), 'diashow.html');
  }
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  return serveStatic(req, res, path.join(WEB, 'guest'), rel);
}

const videoToPlay = (eventId: number, p: { file: string }) => { const f = playFile(eventId, p.file); return fs.existsSync(f) ? f : videoFile(eventId, p.file); };
/** Videos: anmelden → Teile schicken → fertigmelden (siehe videos.ts). */
async function videoApi(req: Req, res: Res, ev: EventRow, g: Guest, pathname: string, url: URL): Promise<void> {
  if (!ev.settings.videosOn) return err(req, res, 403, 'Videos sind bei dieser Feier nicht freigeschaltet');
  if (guestSettings(ev).uploadsClosed) return err(req, res, 403, 'Hochladen ist für diese Feier beendet');
  try {
    if (pathname === '/api/video' && req.method === 'POST') {
      const r = startVideo(ev, g, await readJson(req).catch(() => null));
      if (!('duplicate' in r)) return json(req, res, 200, r);
      return json(req, res, 200, { id: r.duplicate, duplicate: true });
    }
    const m = /^\/api\/video\/([0-9a-f]{24})(\/finish)?$/.exec(pathname);
    if (m && !m[2] && req.method === 'PUT') return json(req, res, 200, { offset: await appendVideo(ev, g, m[1], Number(url.searchParams.get('offset')), req) });
    if (m && m[2] && req.method === 'POST') {
      const r = await finishVideo(ev, g, m[1]);
      if (r.duplicate) return json(req, res, 200, r);
      const p = photoById(ev.id, r.id);
      if (p.approved) broadcast(ev.id, 'photo', photoView(p, null));
      return json(req, res, 201, { ...r, pending: !p.approved, photo: photoView(p, g) });
    }
    return err(req, res, 404, 'unbekannt');
  } catch (e) {
    if (e instanceof VideoError) return err(req, res, e.status, e.message);
    if (req.destroyed) return;   // Verbindung mitten im Teil abgerissen: Der Browser fragt nach, wie viel da ist
    throw e;
  }
}

async function upload(req: Req, res: Res, ev: EventRow, g: Guest | null): Promise<void> {
  const ct = String(req.headers['content-type'] ?? '');
  if (!/^image\//.test(ct)) return err(req, res, 415, 'Nur Bilder, bitte');
  if (g && guestSettings(ev).uploadsClosed) return err(req, res, 403, 'Hochladen ist für diese Feier beendet');
  let buf: Buffer;
  try { buf = await readRaw(req, MAX_UPLOAD); } catch { return err(req, res, 413, 'Bild zu groß (max. 40 MB)'); }
  if (buf.length < 100) return err(req, res, 400, 'Leere Datei');
  const hash = /^[0-9a-f]{64}$/.test(String(req.headers['x-hash'] ?? '')) ? String(req.headers['x-hash']) : null;
  const takenRaw = String(req.headers['x-taken'] ?? '');
  const taken = /^\d{12,14}$/.test(takenRaw) ? new Date(Number(takenRaw)).toISOString() : null;
  let comment: string | null = null;
  try { comment = cleanComment(decodeURIComponent(String(req.headers['x-comment'] ?? ''))); } catch { /* ungültig kodiert: ohne Kommentar */ }
  const rawValue = String(req.headers['x-value'] ?? '').replace(',', '.').trim();
  const value = rawValue !== '' && Number.isFinite(Number(rawValue)) && Math.abs(Number(rawValue)) < 1e7 ? Number(rawValue) : null;
  let taskId: number | null = null; let notice: string | null = null;
  let rec: { dir: string; unit: string; before: any } | null = null;
  let person: { name: string; key: string; guestId: number; pairKey: string } | null = null;
  let challengeId: number | null = null;
  const t = Number(req.headers['x-task'] ?? 0), ch = Number(req.headers['x-challenge'] ?? 0);
  if (g && ch && !t) {
    const c = ev.settings.challengesOn ? challengeForUpload(ev, ch) : null;
    if (c) challengeId = c.id; else notice = 'Die Blitz-Challenge ist schon vorbei – dein Foto ist trotzdem in der Galerie.';
  }
  let rawPerson = '';
  try { rawPerson = decodeURIComponent(String(req.headers['x-person'] ?? '')).slice(0, 80); } catch { /* ungültig kodiert */ }
  if (g && !t && !ch && rawPerson.trim() && ev.settings.personsOn) {
    const r = checkPersonForUpload(ev, g, rawPerson);
    if (typeof r === 'string') notice = `${r} – dein Foto ist trotzdem in der Galerie.`;
    else {
      person = r;
      if (r.again) notice = `Mit ${r.name} gibt es schon ein gemeinsames Foto – dieses ist in der Galerie, Punkte gibt es je Paar aber nur einmal.`;
    }
  }
  // Analoge Fotoaufgabe: Text der Karte freiwillig; ohne Text landet das Foto bei den Aufgaben, bringt aber keine Punkte
  let card: { text: string; key: string | null } | null = null;
  let rawCard = '';
  try { rawCard = decodeURIComponent(String(req.headers['x-card'] ?? '')); } catch { /* ungültig kodiert */ }
  if (g && !t && !ch && !person && (rawCard.trim() || req.headers['x-kind'] === 'card')) {
    const c = ev.settings.cardsOn && rawCard.trim() ? cardForUpload(ev, g, rawCard) : null;
    const words = c ? c.text.split(' ').filter((w) => /[\p{L}\p{N}]/u.test(w)).length : 0;
    if (!ev.settings.cardsOn) notice = 'Aufgaben von der Karte sind gerade ausgeschaltet – dein Foto ist trotzdem in der Galerie.';
    else if (c && words < 4) {   // Punkte nur, wenn die Aufgabe mit mindestens 4 Wörtern beschrieben ist
      card = { text: c.text, key: null };
      notice = 'Dein Foto ist bei den Aufgaben. Punkte gibt es, wenn du die Aufgabe mit mindestens 4 Wörtern beschreibst.';
    } else if (c) {
      card = { text: c.text, key: c.key };
      if (c.again) notice = `„${c.text}“ hast du schon – dieses Foto ist in der Galerie, Punkte gibt es je Aufgabe aber nur einmal.`;
    } else card = { text: '', key: null };
  }
  if (g && t) {
    const r = checkTaskForUpload(ev, g, t);
    if (typeof r === 'string') notice = r;
    else if (r.record ? !ev.settings.recordsOn : !ev.settings.bingoOn) notice = 'Diese Aufgabe ist gerade ausgeschaltet – dein Foto ist trotzdem in der Galerie.';
    else {
      if (r.record && value === null) return err(req, res, 400, 'Bitte gib für diesen Rekord einen Wert an (z. B. das Alter)');
      taskId = r.id;
      if (r.late) notice = `Schon erledigt – ${r.late} war schneller. Dein Foto ist in der Galerie, Punkte gibt es dafür aber keine.`;
      if (r.record) rec = { dir: r.record, unit: r.unit, before: recordBest(r.id, r.record) };
    }
  }
  let saved;
  try { saved = await savePhoto(ev, buf, { full: (taskId || person || challengeId || card ? ev.settings.tasksFull : ev.settings.shareFull) && req.headers['x-full'] === '1', guest: g, source: g ? 'guest' : 'box', taskId, hash, takenAt: taken, comment, value: rec ? value : null, person, challengeId, card, oriented: req.headers['x-oriented'] === '1' }); }
  catch (e) { console.error('Bild nicht lesbar:', (e as Error).message); return err(req, res, 422, 'Dieses Bild konnte nicht gelesen werden'); }
  if (saved.duplicate) {
    // Dasselbe Bild nochmal, jetzt aber für eine Aufgabe: Aufgabe nachtragen, wenn das Bild noch keine hat
    if (g && taskId) {
      const r = db.prepare('UPDATE photos SET task_id = ? WHERE id = ? AND guest_id = ? AND task_id IS NULL').run(taskId, saved.id, g.id);
      if (r.changes) { broadcast(ev.id, 'leaderboard'); broadcast(ev.id, 'tasks'); }
    } else if (g && challengeId) {
      const r = db.prepare('UPDATE photos SET challenge_id = ? WHERE id = ? AND guest_id = ? AND task_id IS NULL AND person IS NULL AND challenge_id IS NULL').run(challengeId, saved.id, g.id);
      if (r.changes) { broadcast(ev.id, 'leaderboard'); broadcast(ev.id, 'tasks'); }
    } else if (g && card) {
      const r = db.prepare('UPDATE photos SET card = ?, card_key = ? WHERE id = ? AND guest_id = ? AND task_id IS NULL AND person IS NULL AND challenge_id IS NULL AND card IS NULL').run(card.text, card.key, saved.id, g.id);
      if (r.changes) broadcast(ev.id, 'leaderboard');
    } else if (g && person) {
      const r = db.prepare('UPDATE photos SET person = ?, person_key = ?, person_guest_id = ?, pair_key = ? WHERE id = ? AND guest_id = ? AND task_id IS NULL AND person IS NULL').run(person.name, person.key, person.guestId, person.pairKey, saved.id, g.id);
      if (r.changes) { broadcast(ev.id, 'leaderboard'); broadcast(ev.id, 'tasks'); }
    }
    return json(req, res, 200, { id: saved.id, duplicate: true, notice });
  }
  const p = photoById(ev.id, saved.id);
  let record: { beaten: boolean; value: number; unit: string; holder: string | null } | null = null;
  if (rec && taskId) {
    const best = recordBest(taskId, rec.dir);
    const beaten = !!best && best.id === saved.id;
    record = { beaten, value: best?.value ?? value!, unit: rec.unit, holder: best?.guest ?? null };
    if (!p.approved) notice = 'Danke! Dein Rekord zählt, sobald das Foto freigegeben ist.';
    else if (beaten) notice = rec.before ? `🏆 Neuer Rekord: ${fmtValue(value!, rec.unit)}! Du hast ${rec.before.guest} überholt.` : `🏆 Erster Rekord: ${fmtValue(value!, rec.unit)}!`;
    else notice = `Der Rekord liegt bei ${fmtValue(best.value, rec.unit)} (${best.guest}) – leider nicht übertroffen. Dein Foto ist trotzdem in der Galerie.`;
  }
  if (p.approved) broadcast(ev.id, 'photo', photoView(p, null));
  if (taskId || person || challengeId) { broadcast(ev.id, 'leaderboard'); broadcast(ev.id, 'tasks'); }
  return json(req, res, 201, { id: saved.id, duplicate: false, notice, record, pending: !p.approved, photo: photoView(p, g) });
}

/* ================================================================ Verwaltung */
async function adminApp(req: Req, res: Res, pathname: string, url: URL): Promise<void> {
  const method = req.method ?? 'GET';
  const token = parseCookies(req.headers.cookie)[ADMIN_COOKIE];
  const me = adminBySession(token);

  if (pathname.startsWith('/api/')) {
    if (!csrfOk(req)) return err(req, res, 403, 'verboten');
    if (pathname === '/api/admin/login' && method === 'POST') {
      const key = `a:${clientIp(req)}`; const wait = blocked(key);
      if (wait) return err(req, res, 429, `Zu viele Versuche – bitte ${wait} s warten`, { 'Retry-After': String(wait) });
      const b = await readJson(req).catch(() => null);
      if (!b || typeof b.user !== 'string' || typeof b.password !== 'string' || b.password.length > 256) return err(req, res, 400, 'Ungültige Eingabe');
      if (!verifyAdmin(b.user.trim(), b.password)) { failed(key); return err(req, res, 401, 'Benutzer oder Passwort falsch'); }
      succeeded(key);
      const s = createAdminSession(b.user.trim());
      return json(req, res, 200, { user: b.user.trim() }, { 'Set-Cookie': cookie(req, ADMIN_COOKIE, s.token, s.maxAge).replace('SameSite=Lax', 'SameSite=Strict') });
    }
    if (!me) return err(req, res, 401, 'nicht angemeldet');
    return adminApi(req, res, pathname, url, me, token);
  }

  if (method !== 'GET' && method !== 'HEAD') return respond(req, res, 405, { 'Content-Type': 'text/plain' }, 'Method Not Allowed');
  if (pathname.startsWith('/shared/')) return serveStatic(req, res, path.join(WEB, 'shared'), pathname.slice(8));
  const PUBLIC = new Set(['/login.html', '/admin.css', '/login.js']);
  if (!me && !PUBLIC.has(pathname)) return respond(req, res, 302, { Location: '/login.html', 'Cache-Control': 'no-store' }, '');
  const im = /^\/admin-img\/(\d+)\/(full|preview|thumb)\/([0-9a-f]{24})\.(jpg|webp)$/.exec(pathname);
  const mayEvent = (id: number) => !!me && (me.eventId === null || me.eventId === id);
  if (im) {
    if (!mayEvent(Number(im[1]))) return respond(req, res, 404, { 'Content-Type': 'text/plain' }, 'Nicht gefunden');
    const extra: Record<string, string> = url.searchParams.get('dl') === '1' ? { 'Content-Disposition': `attachment; filename="${im[3]}.jpg"` } : {};
    return serveFile(req, res, fileFor(Number(im[1]), im[2] as Size, im[3]), extra);
  }
  const vm = /^\/admin-vid\/(\d+)\/([0-9a-f]{24})\.mp4$/.exec(pathname);
  if (vm) {
    const p = mayEvent(Number(vm[1])) ? db.prepare('SELECT * FROM photos WHERE event_id = ? AND file = ? AND video IS NOT NULL').get(Number(vm[1]), vm[2]) as any : null;
    if (!p) return respond(req, res, 404, { 'Content-Type': 'text/plain' }, 'Nicht gefunden');
    return url.searchParams.get('dl') === '1' ? serveFile(req, res, videoFile(p.event_id, p.file), { 'Content-Disposition': `attachment; filename="${p.file}.mp4"` }) : serveFile(req, res, videoToPlay(p.event_id, p));
  }
  const am = /^\/admin-img\/(\d+)\/avatar\/([0-9a-f]{24})\.webp$/.exec(pathname);
  if (am) return mayEvent(Number(am[1])) ? serveFile(req, res, avatarFile(Number(am[1]), am[2])) : respond(req, res, 404, { 'Content-Type': 'text/plain' }, 'Nicht gefunden');
  const cm = /^\/admin-cover\/(\d+)\/([a-z0-9-]+\.jpg)$/.exec(pathname);
  if (cm) return mayEvent(Number(cm[1])) ? serveFile(req, res, path.join(eventDir(Number(cm[1])), cm[2])) : respond(req, res, 404, { 'Content-Type': 'text/plain' }, 'Nicht gefunden');
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  return serveStatic(req, res, path.join(WEB, 'admin'), rel);
}

function adminEventView(req: Req, ev: EventRow, me: AdminInfo) {
  const v: any = { ...ev, url: eventUrl(req, ev.slug), show_url: `${eventUrl(req, ev.slug)}diashow?t=${ev.show_token}`, stats: eventStats(ev.id), cover_url: ev.cover ? `/admin-cover/${ev.id}/${ev.cover}` : null };
  if (me.eventId !== null) delete v.box_token; // Gastgeber brauchen den Fotobox-Schlüssel nicht
  return v;
}

async function adminApi(req: Req, res: Res, pathname: string, url: URL, me: AdminInfo, token: string | undefined): Promise<void> {
  const method = req.method ?? 'GET';
  // Gastgeber (me.eventId gesetzt) sehen und ändern nur ihre eigene Feier; Bibliothek nur lesen.
  const full = me.eventId === null;
  const denied = () => err(req, res, 403, 'Dafür fehlt diesem Zugang die Berechtigung');
  if (pathname === '/api/admin/logout' && method === 'POST') { endAdminSession(token); return json(req, res, 200, { ok: true }, { 'Set-Cookie': cookie(req, ADMIN_COOKIE, '', 0) }); }
  if (pathname === '/api/admin/me') return json(req, res, 200, { user: me.name, base: BASE, eventId: me.eventId, role: full ? 'admin' : 'host' });

  if (pathname === '/api/admin/events' && method === 'GET') return json(req, res, 200, { events: listEvents().filter((e) => full || e.id === me.eventId).map((e) => ({ ...e, url: eventUrl(req, e.slug), box_token: full ? e.box_token : undefined })) });
  if (pathname === '/api/admin/events' && method === 'POST') {
    if (!full) return denied();
    const b = await readJson(req).catch(() => null);
    if (!b) return err(req, res, 400, 'Ungültige Eingabe');
    const r = createEvent(b);
    if (typeof r === 'string') return err(req, res, 400, r);
    if (Array.isArray(b.pools)) for (const pid of b.pools) importPool(r.id, Number(pid));
    return json(req, res, 201, adminEventView(req, r, me));
  }

  if (pathname === '/api/admin/pools' && method === 'GET') return json(req, res, 200, { pools: listPools() });
  if (!full && /^\/api\/admin\/(pools|library)/.test(pathname)) return denied();
  if (pathname === '/api/admin/pools' && method === 'POST') {
    const b = await readJson(req).catch(() => null);
    const r = createPool(b?.name, b?.description);
    return typeof r === 'string' ? err(req, res, 400, r) : json(req, res, 201, r);
  }
  let m = /^\/api\/admin\/pools\/(\d+)$/.exec(pathname);
  if (m && method === 'DELETE') { deletePool(Number(m[1])); return json(req, res, 200, { ok: true }); }
  m = /^\/api\/admin\/pools\/(\d+)\/tasks$/.exec(pathname);
  if (m && method === 'POST') {
    const r = addLibraryTask(Number(m[1]), await readJson(req).catch(() => ({})));
    return typeof r === 'string' ? err(req, res, 400, r) : json(req, res, 201, r);
  }
  m = /^\/api\/admin\/library\/(\d+)$/.exec(pathname);
  if (m && method === 'PATCH') {
    const e = updateLibraryTask(Number(m[1]), await readJson(req).catch(() => ({})));
    return e ? err(req, res, 400, e) : json(req, res, 200, { ok: true });
  }
  if (m && method === 'DELETE') { deleteLibraryTask(Number(m[1])); return json(req, res, 200, { ok: true }); }

  m = /^\/api\/admin\/events\/(\d+)(\/.*)?$/.exec(pathname);
  if (!m) return err(req, res, 404, 'unbekannt');
  const ev = eventById(Number(m[1]));
  if (!ev || (!full && ev.id !== me.eventId)) return err(req, res, 404, 'Feier nicht gefunden');
  const sub = m[2] ?? '';
  if (!full && ((sub === '' && method === 'DELETE') || sub === '/box-token' || sub.startsWith('/hosts'))) return denied();

  if (sub === '/hosts' && method === 'GET') return json(req, res, 200, { hosts: listHosts(ev.id) });
  if (sub === '/hosts' && method === 'POST') {
    const b = await readJson(req).catch(() => ({}));
    const r = createHost(ev.id, b.name);
    return typeof r === 'string' ? err(req, res, 400, r) : json(req, res, 201, r);
  }
  let hm = /^\/hosts\/([A-Za-z0-9._-]{2,32})\/reset$/.exec(sub);
  if (hm && method === 'POST') { const r = resetHost(ev.id, hm[1]); return typeof r === 'string' ? err(req, res, 404, r) : json(req, res, 200, r); }
  hm = /^\/hosts\/([A-Za-z0-9._-]{2,32})$/.exec(sub);
  if (hm && method === 'DELETE') return deleteHost(ev.id, hm[1]) ? json(req, res, 200, { ok: true }) : err(req, res, 404, 'Zugang nicht gefunden');

  if (sub === '' && method === 'GET') return json(req, res, 200, adminEventView(req, ev, me));
  if (sub === '' && method === 'PUT') {
    const b = await readJson(req).catch(() => null);
    if (!b) return err(req, res, 400, 'Ungültige Eingabe');
    // Adresse, Gäste-Passwort (stehen auf gedruckten Karten) und Archivieren bleiben der Verwaltung vorbehalten
    if (!full) { delete b.slug; delete b.password; delete b.archived; if (b.settings) delete b.settings.boxGalleryUrl; }
    const gal = typeof b.settings?.boxGalleryUrl === 'string' ? b.settings.boxGalleryUrl.trim() : '';
    if (gal && !boxGalleryAllowed(gal)) return err(req, res, 400, BOX_GALLERY_HOSTS.length ? `Fotobox-Galerie: nur https-Adressen auf ${BOX_GALLERY_HOSTS.join(', ')}` : 'Fotobox-Abgleich ist nicht freigeschaltet (Umgebungsvariable BOX_GALLERY_HOSTS)');
    const r = updateEvent(ev.id, b);
    if (typeof r === 'string') return err(req, res, 400, r);
    broadcast(ev.id, 'event');
    return json(req, res, 200, adminEventView(req, r, me));
  }
  if (sub === '' && method === 'DELETE') {
    const b = await readJson(req).catch(() => null);
    if (b?.confirm !== ev.slug) return err(req, res, 400, 'Zur Bestätigung die Adresse der Feier eintippen');
    deleteEvent(ev.id);
    return json(req, res, 200, { ok: true });
  }
  if (sub === '/cover' && method === 'POST') {
    let buf: Buffer;
    try { buf = await readRaw(req, MAX_UPLOAD); } catch { return err(req, res, 413, 'Bild zu groß'); }
    try {
      const r = await renderImage(buf, ev.id, 2400, 2);
      const name = `cover-${r.file.slice(0, 10)}.jpg`;
      fs.renameSync(fileFor(ev.id, 'full', r.file), path.join(eventDir(ev.id), name));
      for (const s of ['preview', 'thumb'] as Size[]) fs.rmSync(fileFor(ev.id, s, r.file), { force: true });
      if (ev.cover) fs.rmSync(path.join(eventDir(ev.id), ev.cover), { force: true });
      setCover(ev.id, name);
    } catch { return err(req, res, 422, 'Bild nicht lesbar'); }
    broadcast(ev.id, 'event');
    return json(req, res, 200, adminEventView(req, eventById(ev.id)!, me));
  }
  if (sub === '/cover' && method === 'DELETE') {
    if (ev.cover) fs.rmSync(path.join(eventDir(ev.id), ev.cover), { force: true });
    setCover(ev.id, null);
    return json(req, res, 200, adminEventView(req, eventById(ev.id)!, me));
  }
  if (sub === '/box-sync' && method === 'GET') return json(req, res, 200, syncStatus(ev.id));
  if (sub === '/box-sync' && method === 'POST') {
    if (!ev.settings.boxGalleryUrl) return err(req, res, 400, 'Kein Fotobox-Galerie-Link hinterlegt');
    const st = await syncEvent(ev, (pid) => announceBoxPhoto(ev.id, pid));
    return json(req, res, 200, st);
  }
  if (sub === '/box-token' && method === 'POST') { rotateBoxToken(ev.id); return json(req, res, 200, adminEventView(req, eventById(ev.id)!, me)); }
  if (sub === '/qr.svg' && method === 'GET') {
    const target = eventUrl(req, ev.slug) + (url.searchParams.get('pw') === '1' ? `?k=${encodeURIComponent(ev.password)}` : '');
    const svg = await QRCode.toString(target, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: url.searchParams.get('color') === '1' ? ev.theme.text : '#000000', light: '#ffffff00' } });
    return respond(req, res, 200, { 'Content-Type': MIME['.svg'], 'Cache-Control': 'no-store' }, svg);
  }
  if ((sub === '/qr3d.json' || sub === '/qr3d.3mf') && method === 'GET') {
    // 3D-druckbarer QR-Code (mit Passwort, wie auf den Tischkarten)
    const L = layoutQr3d(`${eventUrl(req, ev.slug)}?k=${encodeURIComponent(ev.password)}`, cleanQr3dOptions(url.searchParams, ev.title));
    if (sub === '/qr3d.json') return json(req, res, 200, {
      svg: qr3dPreviewSvg(L), width: +L.width.toFixed(1), height: +L.height.toFixed(1), module: +L.module.toFixed(2), modules: L.modules,
      total: +L.thickness.toFixed(2), mode: L.opts.mode, changeAt: L.changeAt, layerNo: L.layerNo, codeLayers: L.opts.codeLayers,
      labelPixel: L.labelPixel && +L.labelPixel.toFixed(2), label: L.label, hint: printHint(L), warnings: L.warnings,
    });
    return respond(req, res, 200, { 'Content-Type': 'model/3mf', 'Content-Disposition': `attachment; filename="${ev.slug}-qr.3mf"`, 'Cache-Control': 'no-store' }, qr3mf(L, ev.title));
  }
  if (sub === '/photos' && method === 'GET') {
    const list = adminPhotos(ev.id, url.searchParams.get('filter') ?? 'all', Number(url.searchParams.get('before')) || 0, Number(url.searchParams.get('limit')) || 120);
    return json(req, res, 200, { photos: list.map(adminPhotoView), stats: eventStats(ev.id) });
  }
  let pm = /^\/photos\/(\d+)$/.exec(sub);
  if (pm && method === 'PATCH') {
    const b = await readJson(req).catch(() => ({}));
    if (!setPhotoFlags(ev.id, Number(pm[1]), b)) return err(req, res, 404, 'Nicht gefunden');
    const p = photoById(ev.id, Number(pm[1]));
    if (p.hidden || !p.approved) broadcast(ev.id, 'removed', { id: p.id }); else { broadcast(ev.id, 'photo', photoView(p, null)); broadcast(ev.id, 'updated', photoView(p, null)); }
    broadcast(ev.id, 'leaderboard'); broadcast(ev.id, 'tasks');
    return json(req, res, 200, adminPhotoView(p));
  }
  if (pm && method === 'DELETE') {
    if (!deletePhoto(ev.id, Number(pm[1]))) return err(req, res, 404, 'Nicht gefunden');
    broadcast(ev.id, 'removed', { id: Number(pm[1]) }); broadcast(ev.id, 'leaderboard'); broadcast(ev.id, 'tasks');
    return json(req, res, 200, { ok: true });
  }
  if (sub === '/tasks' && method === 'GET') {
    const tasks = db.prepare(`SELECT t.*, g.name AS guest,
        (SELECT COUNT(DISTINCT p.guest_id) FROM photos p WHERE p.task_id = t.id AND p.hidden = 0) AS done
        FROM tasks t LEFT JOIN guests g ON g.id = t.guest_id WHERE t.event_id = ? ORDER BY t.hidden, t.id`).all(ev.id);
    return json(req, res, 200, { tasks });
  }
  if (sub === '/tasks' && method === 'POST') {
    const b = await readJson(req).catch(() => ({}));
    const text = cleanTaskText(b.text);
    if (!text) return err(req, res, 400, 'Aufgabe: 3–200 Zeichen');
    const k = taskKind(b);
    const r = db.prepare('INSERT INTO tasks (event_id, text, points, once, record, unit, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ev.id, text, Math.min(10, Math.max(1, Number(b.points) || 1)), k.once, k.record, k.unit, 'Verwaltung', now());
    broadcast(ev.id, 'tasks');
    return json(req, res, 201, { id: Number(r.lastInsertRowid) });
  }
  if (sub === '/import' && method === 'POST') {
    const b = await readJson(req).catch(() => ({}));
    const n = importPool(ev.id, Number(b.poolId));
    broadcast(ev.id, 'tasks');
    return json(req, res, 200, { imported: n });
  }
  pm = /^\/tasks\/(\d+)$/.exec(sub);
  if (pm && method === 'PATCH') {
    const t = db.prepare('SELECT * FROM tasks WHERE id = ? AND event_id = ?').get(Number(pm[1]), ev.id) as any;
    if (!t) return err(req, res, 404, 'Nicht gefunden');
    const b = await readJson(req).catch(() => ({}));
    const text = b.text !== undefined ? cleanTaskText(b.text) : t.text;
    if (!text) return err(req, res, 400, 'Aufgabe: 3–200 Zeichen');
    const k = taskKind(b, t);
    db.prepare('UPDATE tasks SET text = ?, points = ?, once = ?, record = ?, unit = ?, hidden = ? WHERE id = ?').run(
      text, b.points !== undefined ? Math.min(10, Math.max(1, Number(b.points) || 1)) : t.points,
      k.once, k.record, k.unit, b.hidden !== undefined ? (b.hidden ? 1 : 0) : t.hidden, t.id);
    broadcast(ev.id, 'tasks'); broadcast(ev.id, 'leaderboard');
    return json(req, res, 200, { ok: true });
  }
  if (pm && method === 'DELETE') {
    db.prepare('DELETE FROM tasks WHERE id = ? AND event_id = ?').run(Number(pm[1]), ev.id);
    broadcast(ev.id, 'tasks'); broadcast(ev.id, 'leaderboard');
    return json(req, res, 200, { ok: true });
  }
  if (sub === '/challenges' && method === 'GET') {
    const c = activeChallenge(ev);
    return json(req, res, 200, { active: c, list: listChallenges(ev) });
  }
  if (sub === '/challenges' && method === 'POST') {
    const r = startChallenge(ev, await readJson(req).catch(() => null));
    if (typeof r === 'string') return err(req, res, 400, r);
    broadcast(ev.id, 'challenge');
    return json(req, res, 201, r);
  }
  let cm = /^\/challenges\/(\d+)\/end$/.exec(sub);
  if (cm && method === 'POST') { endChallenge(ev, Number(cm[1])); broadcast(ev.id, 'challenge'); return json(req, res, 200, { ok: true }); }
  if (sub === '/greetings' && method === 'GET') return json(req, res, 200, { greetings: adminGreetings(ev).map(greetingView) });
  let grm = /^\/greetings\/(\d+)$/.exec(sub);
  if (grm && method === 'PATCH') {
    if (!setGreetingFlags(ev, Number(grm[1]), await readJson(req).catch(() => ({})))) return err(req, res, 404, 'Gruß nicht gefunden');
    broadcast(ev.id, 'greetings');
    return json(req, res, 200, greetingView(greetingById(ev, Number(grm[1]))));
  }
  if (grm && method === 'DELETE') { deleteGreeting(ev, Number(grm[1])); broadcast(ev.id, 'greetings'); return json(req, res, 200, { ok: true }); }
  if (sub === '/guests' && method === 'GET') {
    const gs = goneState(ev);
    const guests = (listGuests(ev.id) as any[]).map((x) => { const k = nameKey(x.name); return { ...x, goneReports: gs.counts.get(k) ?? 0, gone: gs.gone.has(k) }; });
    return json(req, res, 200, { guests, goneThreshold: ev.settings.goneReports, leaderboard: leaderboard(ev, 100), duplicates: duplicateGroups(ev.id) });
  }
  if (sub === '/guests/merge' && method === 'POST') {
    const r = mergeDuplicates(ev.id);
    broadcast(ev.id, 'leaderboard'); broadcast(ev.id, 'persons');
    return json(req, res, 200, r);
  }
  if (sub === '/guests/reset' && method === 'POST') {
    const b = await readJson(req).catch(() => null);
    if (b?.confirm !== ev.slug) return err(req, res, 400, 'Zur Bestätigung die Adresse der Feier eintippen');
    const r = resetGuests(ev.id, b.photos === true);
    broadcast(ev.id, 'leaderboard'); broadcast(ev.id, 'persons'); broadcast(ev.id, 'photo');
    return json(req, res, 200, r);
  }
  let gm = /^\/guests\/(\d+)\/gone$/.exec(sub);
  if (gm && method === 'DELETE') {
    const x = db.prepare('SELECT name FROM guests WHERE id = ? AND event_id = ?').get(Number(gm[1]), ev.id) as any;
    if (!x) return err(req, res, 404, 'Gast nicht gefunden');
    clearGone(ev, nameKey(x.name));
    broadcast(ev.id, 'persons');
    return json(req, res, 200, { ok: true });
  }
  pm = /^\/guests\/(\d+)$/.exec(sub);
  if (pm && method === 'DELETE') {
    if (!deleteGuest(ev.id, Number(pm[1]))) return err(req, res, 404, 'Gast nicht gefunden');
    broadcast(ev.id, 'leaderboard'); broadcast(ev.id, 'persons');
    return json(req, res, 200, { ok: true });
  }
  if (pm && method === 'PATCH') {
    const b = await readJson(req).catch(() => ({}));
    setGuestBlocked(ev.id, Number(pm[1]), !!b.blocked);
    broadcast(ev.id, 'leaderboard');
    return json(req, res, 200, { ok: true });
  }
  if (sub === '/zip' && method === 'GET') {
    const includeHidden = url.searchParams.get('hidden') === '1';
    const rows = db.prepare(`SELECT p.id, p.file, p.video, p.source, p.created_at, p.taken_at, COALESCE(g.name, p.guest_name) AS guest FROM photos p
      LEFT JOIN guests g ON g.id = p.guest_id WHERE p.event_id = ? ${includeHidden ? '' : 'AND p.hidden = 0'} ORDER BY COALESCE(p.taken_at, p.created_at), p.id`).all(ev.id) as any[];
    const safe = (s: string) => s.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Gast';
    const entries = rows.map((p) => {
      const at = new Date(p.taken_at || p.created_at);
      const stamp = new Date(at.getTime() - at.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
      const who = p.source === 'box' ? 'Fotobox' : safe(p.guest ?? 'Gast');
      return { name: `${ev.slug}/${who}/${stamp}_${p.id}.${p.video ? 'mp4' : 'jpg'}`, path: originalFile(ev.id, p), mtime: at };
    });
    res.writeHead(200, { ...COMMON, 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${ev.slug}.zip"`, 'Cache-Control': 'no-store' });
    try { await writeZip(res, entries); res.end(); } catch (e) { console.error('ZIP abgebrochen:', (e as Error).message); res.destroy(); }
    return;
  }
  if (sub === '/stream') return openStream(req, res, ev.id);
  return err(req, res, 404, 'unbekannt');
}

function announceBoxPhoto(eventId: number, photoId: number): void {
  const p = photoById(eventId, photoId);
  if (p && p.approved && !p.hidden) broadcast(eventId, 'photo', photoView(p, null));
}

/* ================================================================ Weiche */
export const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    if (pathname === '/health') return json(req, res, 200, { ok: true });
    if (pathname === '/caddy-ask') {
      // Nur aus dem Docker-Netz bzw. lokal; Caddy fragt, ob es für diesen Namen ein Zertifikat holen darf
      const d = String(url.searchParams.get('domain') ?? '').toLowerCase();
      const ev = d.endsWith('.' + BASE) ? eventBySlug(d.slice(0, -(BASE.length + 1))) : null;
      const ok = d === BASE || (!!ev && !ev.archived); // archivierte Feiern bekommen kein (neues) Zertifikat
      return respond(req, res, ok ? 200 : 404, { 'Content-Type': 'text/plain' }, ok ? 'ok' : 'nein');
    }
    const host = hostOf(req);
    if (host === BASE) return await adminApp(req, res, pathname, url);
    if (host.endsWith('.' + BASE)) {
      const ev = eventBySlug(host.slice(0, -(BASE.length + 1)));
      if (ev && !ev.archived) return await guestApp(req, res, ev, pathname, url);
      return respond(req, res, 404, { 'Content-Type': 'text/html; charset=utf-8' },
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Nicht gefunden</title><body style="font-family:system-ui;padding:2rem;text-align:center"><h1>🎈</h1><p>Diese Feier gibt es nicht (mehr).<br>Bitte prüfe die Adresse.</p>');
    }
    return respond(req, res, 404, { 'Content-Type': 'text/plain' }, 'Unbekannte Adresse');
  } catch (e) {
    console.error('Fehler:', e);
    if (!res.headersSent) return respond(req, res, 500, { 'Content-Type': 'text/plain' }, 'Interner Fehler');
  }
});
server.requestTimeout = 15 * 60 * 1000; // große Uploads über langsames Mobilnetz

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startBoxSync(announceBoxPhoto);
  startDbSnapshots();
  // Abspielbare Fassung fertig: neue Adresse an alle offenen Seiten
  startVideos((eventId, id) => { const p = photoById(eventId, id); if (p && p.approved && !p.hidden) broadcast(eventId, 'updated', photoView(p, null)); });
  setTimeout(() => backfillPhotoDates().then((r) => { if (r.checked) console.log(`Aufnahmedaten: ${r.fixed} von ${r.checked} Fotos ergänzt`); }).catch((e) => console.error('Aufnahmedaten:', e.message)), 5000).unref();
  server.listen(PORT, HOST, () => console.log(`party: http://${HOST}:${PORT}  Verwaltung: ${BASE}  Feiern: *.${BASE}  (Daten: ${process.env.DATA_DIR ?? 'data'})`));
}
