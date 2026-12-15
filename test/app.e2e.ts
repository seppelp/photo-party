// „Als App speichern“ über echte HTTP-Anfragen: Manifest, App-Symbole, Wiederanmelden aus der gespeicherten App.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'party-app-'));
process.env.BASE_DOMAIN = 'app.test';
const { server } = await import('../src/server.ts');
const { createEvent, createGuest } = await import('../src/db.ts');
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as any).port;
test.after(() => { server.close(); server.closeAllConnections?.(); });

function get(host: string, p: string, cookie?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers: { Host: host, ...(cookie ? { Cookie: cookie } : {}) } }, (res) => {
      const chunks: Buffer[] = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject); req.end();
  });
}

test('Manifest: ohne Anmeldung Start auf /, angemeldet mit Wiederanmelde-Link; Symbole als PNG', async () => {
  const ev = createEvent({ slug: 'lisa-tim', title: 'Lisa & Tim', password: 'probe' }) as any;
  const host = 'lisa-tim.app.test';
  const anon = JSON.parse((await get(host, '/manifest.webmanifest')).body.toString());
  assert.equal(anon.start_url, '/'); assert.equal(anon.display, 'standalone'); assert.equal(anon.name, 'Lisa & Tim');
  assert.ok(anon.icons.some((i: any) => i.sizes === '512x512' && i.purpose === 'maskable'));
  const { token } = createGuest(ev.id, 'Gabi', null);
  const m = await get(host, '/manifest.webmanifest', `pf_g=${token}`);
  assert.equal(m.headers['cache-control'], 'private, no-store', 'persönlicher Link wird nicht zwischengespeichert');
  assert.equal(JSON.parse(m.body.toString()).start_url, `/?resume=${encodeURIComponent(token)}`);
  for (const size of [180, 192, 512]) {
    const r = await get(host, `/app-icon-${size}.png`);
    assert.equal(r.status, 200); assert.equal(r.headers['content-type'], 'image/png');
    assert.equal(r.body.readUInt32BE(16), size, `${size} px breit`); assert.equal(r.body.readUInt32BE(20), size);
  }
});

test('Wiederanmelden: gültiger Link setzt das Gast-Cookie, ungültiger nicht, fremde Feier nicht', async () => {
  const a = createEvent({ slug: 'feier-a', title: 'A', password: 'probe' }) as any;
  createEvent({ slug: 'feier-b', title: 'B', password: 'probe' });
  const { token } = createGuest(a.id, 'Gabi', null);
  const ok = await get('feier-a.app.test', `/?resume=${encodeURIComponent(token)}`);
  assert.equal(ok.status, 302); assert.equal(ok.headers.location, '/');
  assert.match(String(ok.headers['set-cookie']), new RegExp(`pf_g=${token}`));
  const bad = await get('feier-a.app.test', '/?resume=falsch');
  assert.equal(bad.status, 302); assert.equal(bad.headers['set-cookie'], undefined);
  const other = await get('feier-b.app.test', `/?resume=${encodeURIComponent(token)}`);
  assert.equal(other.headers['set-cookie'], undefined, 'Token gilt nur für die eigene Feier');
});
