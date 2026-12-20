// Gäste aufräumen über echte HTTP-Anfragen: gleicher Name = derselbe Gast, Zusammenführen, Löschen, Zurücksetzen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'party-guests-'));
process.env.BASE_DOMAIN = 'gaeste.test';
const { server } = await import('../src/server.ts');
const { db, createEvent, createGuest, now } = await import('../src/db.ts');
const A = await import('../src/auth.ts');
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as any).port;
test.after(() => { server.close(); server.closeAllConnections?.(); });

type R = { status: number; data: any; cookie: string };
function call(host: string, method: string, p: string, body?: unknown, cookie?: string): Promise<R> {
  const headers: Record<string, string> = { Host: host, 'X-Party': '1' };
  if (cookie) headers.Cookie = cookie;
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = String(Buffer.byteLength(payload)); }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      const chunks: Buffer[] = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { let data: any = null; try { data = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* leer */ }
        resolve({ status: res.statusCode ?? 0, data, cookie: String(res.headers['set-cookie']?.[0] ?? '').split(';')[0] }); });
    });
    req.on('error', reject); req.end(payload);
  });
}
const H = 'hochzeit.gaeste.test';
const login = (name: string, same?: boolean | number) => call(H, 'POST', '/api/login', { password: 'probe', name, ...(same !== undefined ? { same } : {}) });

test('Gleicher Name: erst nachfragen, bestätigt = derselbe Gast auf beiden Geräten; Umbenennen auf vergebenen Namen geht nicht', async () => {
  createEvent({ slug: 'hochzeit', title: 'Hochzeit', password: 'probe' });
  const a = await login('Yannik');
  assert.equal(a.status, 200);
  const b = await login(' yannik ');
  assert.equal(b.status, 409); assert.equal(b.data.existing, 'Yannik'); assert.equal(b.cookie, '', 'noch keine Anmeldung');
  assert.match(b.data.error, /gibt es schon/);
  assert.deepEqual(b.data.candidates.map((x: any) => [x.id, x.name, x.photos]), [[a.data.guest.id, 'Yannik', 0]]);
  assert.equal((await login('yannik', 99999)).status, 409, 'fremde ID zählt nicht');
  const c = await login('yannik', a.data.guest.id);
  assert.equal(c.status, 200); assert.equal(c.data.guest.id, a.data.guest.id, 'derselbe Gast'); assert.equal(c.data.resumed, true);
  assert.equal((await call(H, 'GET', '/api/me', undefined, a.cookie)).data.guest.id, a.data.guest.id, 'erstes Gerät bleibt angemeldet');
  assert.equal((await call(H, 'GET', '/api/me', undefined, c.cookie)).data.guest.id, a.data.guest.id, 'zweites Gerät ebenso');
  const j = await login('Johanna');
  const r = await call(H, 'POST', '/api/me', { name: 'YANNIK' }, j.cookie);
  assert.equal(r.status, 409, 'kein vergebener Name beim Umbenennen');
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM guests WHERE event_id = (SELECT id FROM events WHERE slug = 'hochzeit')").get() as any).n, 2);
});

test('Verwaltung: Doppelte zusammenführen (Fotos und Geräte wandern mit), Gast löschen (Foto behält Namen), alle zurücksetzen', async () => {
  const ev = createEvent({ slug: 'feier', title: 'Feier', password: 'probe' }) as any;
  const host = 'feier.gaeste.test';
  // Altbestand: dreimal „Yannik“ (vor dieser Änderung entstanden)
  const ys = [createGuest(ev.id, 'Yannik'), createGuest(ev.id, 'yannik'), createGuest(ev.id, 'Yannik ')];
  const addPhoto = (gid: number) => db.prepare("INSERT INTO photos (event_id, guest_id, file, created_at) VALUES (?, ?, ?, ?)").run(ev.id, gid, Math.random().toString(16).slice(2).padEnd(24, '0').slice(0, 24), now());
  addPhoto(ys[1].guest.id); addPhoto(ys[1].guest.id); addPhoto(ys[2].guest.id);
  A.setAdmin('chef', 'sehr-geheim-123');
  const op = `pf_a=${A.createAdminSession('chef').token}`;
  const list = await call('gaeste.test', 'GET', `/api/admin/events/${ev.id}/guests`, undefined, op);
  assert.deepEqual(list.data.duplicates.map((d: any) => d.ids.length), [3]);
  assert.equal(list.data.duplicates[0].ids[0], ys[1].guest.id, 'Ziel = Eintrag mit den meisten Fotos');
  const m = await call('gaeste.test', 'POST', `/api/admin/events/${ev.id}/guests/merge`, {}, op);
  assert.deepEqual(m.data, { groups: 1, merged: 2 });
  const after = await call('gaeste.test', 'GET', `/api/admin/events/${ev.id}/guests`, undefined, op);
  assert.equal(after.data.guests.length, 1); assert.equal(after.data.guests[0].photos, 3); assert.deepEqual(after.data.duplicates, []);
  for (const y of ys) assert.equal((await call(host, 'GET', '/api/me', undefined, `pf_g=${y.token}`)).data.guest.id, ys[1].guest.id, 'jedes Gerät bleibt angemeldet');
  // Löschen: Fotos bleiben mit Namen
  const d = await call('gaeste.test', 'DELETE', `/api/admin/events/${ev.id}/guests/${ys[1].guest.id}`, undefined, op);
  assert.equal(d.status, 200);
  assert.equal((await call(host, 'GET', '/api/me', undefined, `pf_g=${ys[0].token}`)).status, 401, 'abgemeldet');
  const names = db.prepare('SELECT guest_id, guest_name FROM photos WHERE event_id = ?').all(ev.id) as any[];
  assert.equal(names.length, 3); assert.ok(names.every((p) => p.guest_id === null && p.guest_name === 'yannik'));
  // Zurücksetzen: falsche Bestätigung → nichts; richtig → alle Gäste weg, Fotos bleiben (ohne Option)
  createGuest(ev.id, 'Test 1'); createGuest(ev.id, 'Test 2');
  assert.equal((await call('gaeste.test', 'POST', `/api/admin/events/${ev.id}/guests/reset`, { confirm: 'falsch' }, op)).status, 400);
  const r1 = await call('gaeste.test', 'POST', `/api/admin/events/${ev.id}/guests/reset`, { confirm: 'feier' }, op);
  assert.deepEqual(r1.data, { guests: 2, photos: 0 });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM photos WHERE event_id = ?').get(ev.id) as any).n, 3);
  // mit Fotos: alles leer
  const r2 = await call('gaeste.test', 'POST', `/api/admin/events/${ev.id}/guests/reset`, { confirm: 'feier', photos: true }, op);
  assert.equal(r2.data.photos, 3);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM photos WHERE event_id = ?').get(ev.id) as any).n, 0);
});

test('Herunterladen: Liste und ZIP für Gäste, Dateiname mit Datum; bei abgeschaltetem Download nur eigene Fotos', async () => {
  const { updateEvent } = await import('../src/db.ts');
  const ev = createEvent({ slug: 'download', title: 'DL', password: 'probe' }) as any;
  const host = 'download.gaeste.test';
  const a = createGuest(ev.id, 'Anna'), b = createGuest(ev.id, 'Ben');
  const addPhoto = (gid: number) => db.prepare("INSERT INTO photos (event_id, guest_id, file, created_at) VALUES (?, ?, ?, ?)").run(ev.id, gid, Math.random().toString(16).slice(2).padEnd(24, '0').slice(0, 24), '2026-12-20T20:14:00.000Z');
  addPhoto(a.guest.id); addPhoto(a.guest.id); addPhoto(b.guest.id);
  const list = await call(host, 'GET', '/api/downloadable?kind=all', undefined, `pf_g=${b.token}`);
  assert.equal(list.data.photos.length, 3);
  assert.match(list.data.photos[0].name, /^2026-12-20_\d{2}-14_(Anna|Ben)_\d+\.jpg$/);
  const ids = list.data.photos.slice(0, 2).map((p: any) => p.id.toString(36)).join('.');
  const sub = await call(host, 'GET', `/api/downloadable?ids=${ids}`, undefined, `pf_g=${b.token}`);
  assert.equal(sub.data.photos.length, 2);
  const zip = await new Promise<{ status: number; type: string }>((resolve) => http.get({ host: '127.0.0.1', port, path: `/api/zip?ids=${ids}`, headers: { Host: host, Cookie: `pf_g=${b.token}` } }, (res) => { res.resume(); resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type']) }); }));
  assert.deepEqual(zip, { status: 200, type: 'application/zip' });
  updateEvent(ev.id, { settings: { guestDownload: false } });
  const own = await call(host, 'GET', '/api/downloadable?kind=all', undefined, `pf_g=${b.token}`);
  assert.equal(own.data.photos.length, 1, 'nur das eigene Foto');
  assert.equal((await call(host, 'GET', '/api/downloadable', undefined)).status, 401, 'nur angemeldet');
});

test('Volle Auflösung: Schalter für Teilen und Aufgaben getrennt je Feier', async () => {
  const sharp = (await import('sharp')).default;
  const { updateEvent } = await import('../src/db.ts');
  const ev = createEvent({ slug: 'aufloesung', title: 'Auflösung', password: 'probe' }) as any;
  const host = 'aufloesung.gaeste.test';
  const task = db.prepare("INSERT INTO tasks (event_id, text, points, created_at) VALUES (?, 'Ein Foto', 1, ?)").run(ev.id, now()).lastInsertRowid;
  const g = createGuest(ev.id, 'Uli');
  const img = await sharp({ create: { width: 5000, height: 2500, channels: 3, background: '#468' } }).jpeg({ quality: 70 }).toBuffer();
  const up = (headers: Record<string, string>) => new Promise<any>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/upload', method: 'POST', headers: { Host: host, 'X-Party': '1', Cookie: `pf_g=${g.token}`, 'Content-Type': 'image/jpeg', 'Content-Length': String(img.length), 'X-Hash': Math.random().toString(16).slice(2).padEnd(64, 'a').slice(0, 64), ...headers } }, (res) => {
      const c: Buffer[] = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(c).toString() || 'null') }));
    });
    req.on('error', reject); req.end(img);
  });
  const width = (id: number) => (db.prepare('SELECT width FROM photos WHERE id = ?').get(id) as any).width;
  // Standard: Teilen voll, Aufgaben verkleinert
  const s1 = await up({ 'X-Full': '1' }); assert.equal(s1.status, 201, JSON.stringify(s1.data)); assert.equal(width(s1.data.id), 5000);
  const t1 = await up({ 'X-Full': '1', 'X-Task': String(task) }); assert.equal(width(t1.data.id), 3000);
  // umgedreht
  updateEvent(ev.id, { settings: { shareFull: false, tasksFull: true } });
  db.prepare('DELETE FROM photos WHERE event_id = ?').run(ev.id);
  const s2 = await up({ 'X-Full': '1' }); assert.equal(width(s2.data.id), 3000);
  const t2 = await up({ 'X-Full': '1', 'X-Task': String(task) }); assert.equal(width(t2.data.id), 5000);
});

test('Analoge Fotoaufgaben: Karte eintragen, je Gast und Karte einmal Punkte, ausgeblendet zählt nicht, Schalter aus = nur Galerie', async () => {
  const sharp = (await import('sharp')).default;
  const { updateEvent, eventById } = await import('../src/db.ts');
  const { guestStats, leaderboard, cardKey } = await import('../src/bingo.ts');
  const ev = createEvent({ slug: 'karten', title: 'Karten', password: 'probe' }) as any;
  const host = 'karten.gaeste.test';
  const a = createGuest(ev.id, 'Anna'), b = createGuest(ev.id, 'Ben');
  let n = 0;
  const up = async (g: any, card: string | null) => {
    const img = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: (n * 37) % 256, g: (n * 91) % 256, b: n++ % 256 } } }).jpeg().toBuffer();
    return new Promise<any>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/api/upload', method: 'POST', headers: { Host: host, 'X-Party': '1', Cookie: `pf_g=${g.token}`, 'Content-Type': 'image/jpeg', 'Content-Length': String(img.length), 'X-Hash': `${n}`.padStart(64, 'c'), ...(card === null ? { 'X-Kind': 'card' } : { 'X-Card': encodeURIComponent(card) }) } }, (res) => {
        const c: Buffer[] = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(c).toString() || 'null') }));
      });
      req.on('error', reject); req.end(img);
    });
  };
  const pts = (g: any) => guestStats(eventById(ev.id)!, g.guest).points;
  assert.equal(cardKey('Nr. 07'), '7'); assert.equal(cardKey('#7'), '7'); assert.equal(cardKey('Gruppenfoto mit Hut!'), cardKey('gruppenfoto  mit hut'));

  // Schalter aus (Standard): Foto landet in der Galerie, ohne Karte und ohne Punkte
  const off = await up(a, '7');
  assert.equal(off.status, 201); assert.match(off.data.notice, /ausgeschaltet/);
  assert.equal((db.prepare('SELECT card FROM photos WHERE id = ?').get(off.data.id) as any).card, null);
  assert.equal(pts(a), 0);

  updateEvent(ev.id, { settings: { cardsOn: true, cardPoints: 3, cardLabel: 'Tischkarte' } });
  const short = await up(a, 'Selfie mit Braut');
  assert.equal(short.status, 201); assert.match(short.data.notice, /4 Wörtern/); assert.equal(short.data.photo.card, 'Selfie mit Braut');
  assert.equal(pts(a), 0, 'unter 4 Wörtern keine Punkte');
  db.prepare('DELETE FROM photos WHERE id = ?').run(short.data.id);
  const r1 = await up(a, 'Mache ein Selfie mit dem Bräutigam');
  assert.equal(r1.status, 201); assert.equal(r1.data.notice ?? null, null); assert.equal(r1.data.photo.card, 'Mache ein Selfie mit dem Bräutigam');
  assert.equal(pts(a), 3);
  const r2 = await up(a, 'mache ein Selfie mit dem BRÄUTIGAM!');
  assert.equal(r2.status, 201, 'zweites Foto zur selben Karte wird angenommen'); assert.match(r2.data.notice, /nur einmal/);
  assert.equal(pts(a), 3, 'dieselbe Karte zählt je Gast nur einmal');
  await up(a, 'Gruppenfoto mit allen Hüten');
  assert.equal(pts(a), 6);
  await up(b, 'Mache ein Selfie mit dem Bräutigam');
  assert.equal(pts(b), 3, 'andere Gäste bekommen für dieselbe Karte ihre eigenen Punkte');
  assert.deepEqual(leaderboard(eventById(ev.id)!).map((x: any) => [x.name, x.points, x.tasks]), [['Anna', 6, 2], ['Ben', 3, 1]]);

  // Ohne Text: Foto bei den Aufgaben, aber keine Punkte
  const blank = await up(b, null);
  assert.equal(blank.status, 201); assert.equal(blank.data.photo.card, ''); assert.equal(pts(b), 3);
  assert.equal((db.prepare('SELECT card_key FROM photos WHERE id = ?').get(blank.data.id) as any).card_key, null);
  const { kindCounts } = await import('../src/photos.ts');
  const kc = kindCounts(eventById(ev.id)!, b.guest) as any;
  assert.equal(kc.bingo, 5, 'alle Kartenfotos zählen als Aufgaben-Fotos'); assert.equal(kc.shared, 1);
  db.prepare('DELETE FROM photos WHERE id = ?').run(blank.data.id);
  // Ausblenden: Punkte fallen weg, solange kein anderes sichtbares Foto dieselbe Karte belegt
  db.prepare('UPDATE photos SET hidden = 1 WHERE id IN (?, ?)').run(r1.data.id, r2.data.id);
  assert.equal(pts(a), 3);
  // Filter „Aufgaben“ statt „Geteilt“; Gäste-Einstellungen enthalten Schalter, Punkte und Beschriftung
  const login = await call(host, 'POST', '/api/login', { password: 'probe', name: 'Carla' });
  const me = await call(host, 'GET', '/api/event', undefined, login.cookie);
  assert.equal(me.data.settings.cardsOn, true); assert.equal(me.data.settings.cardPoints, 3); assert.equal(me.data.settings.cardLabel, 'Tischkarte');
  const shared = (db.prepare("SELECT COUNT(*) AS n FROM photos WHERE event_id = ? AND card IS NULL").get(ev.id) as any).n;
  assert.equal(shared, 1, 'nur das Foto bei ausgeschaltetem Schalter zählt als geteilt');
});

test('Musikwünsche: Reiter nur mit https-Link, Link und Text kommen bei Gästen an', async () => {
  const { updateEvent, cleanSettings } = await import('../src/db.ts');
  const ev = createEvent({ slug: 'musik', title: 'Musik', password: 'probe' }) as any;
  const host = 'musik.gaeste.test';
  const g = await call(host, 'POST', '/api/login', { password: 'probe', name: 'Dora' });
  const settings = async () => (await call(host, 'GET', '/api/event', undefined, g.cookie)).data.settings;
  assert.equal((await settings()).musicOn, false, 'Standard aus');
  updateEvent(ev.id, { settings: { musicOn: true } });
  assert.equal((await settings()).musicOn, false, 'ohne Link kein Reiter');
  updateEvent(ev.id, { settings: { musicOn: true, musicUrl: ' https://musikwunschapp.de/login/3230 ', musicText: 'Dein Lied!' } });
  const s = await settings();
  assert.equal(s.musicOn, true); assert.equal(s.musicUrl, 'https://musikwunschapp.de/login/3230'); assert.equal(s.musicText, 'Dein Lied!');
  for (const bad of ['javascript:alert(1)', 'http://example.com/', 'https://user:pw@example.com/'])
    assert.equal(cleanSettings({ musicUrl: bad }).musicUrl, '', bad);
  assert.equal(cleanSettings({ musicUrl: '' }, cleanSettings({ musicUrl: 'https://a.example/' })).musicUrl, '', 'leeren geht');
});
