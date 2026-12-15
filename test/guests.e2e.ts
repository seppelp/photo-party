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
