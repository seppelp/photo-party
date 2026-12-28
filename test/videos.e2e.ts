// Videos über echte HTTP-Anfragen: Schalter, Upload in Teilen mit Fortsetzen, Platzgrenze, Aufbereiten, Abspielen, ZIP.
// Braucht ffmpeg (FFMPEG_PATH oder im Pfad); ohne ffmpeg werden die Tests übersprungen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'party-videos-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.BASE_DOMAIN = 'video.test';
const { server } = await import('../src/server.ts');
const { db, createEvent, updateEvent, eventBySlug, cleanSettings } = await import('../src/db.ts');
const V = await import('../src/videos.ts');
const P = await import('../src/photos.ts');
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as any).port;
test.after(() => { server.close(); server.closeAllConnections?.(); fs.rmSync(tmp, { recursive: true, force: true }); });
const skip = V.videosAvailable ? false : 'ffmpeg fehlt';
const FF = process.env.FFMPEG_PATH ?? 'ffmpeg';
const H = 'feier.video.test';

type R = { status: number; data: any; raw: Buffer; headers: http.IncomingHttpHeaders };
function call(method: string, p: string, body?: unknown, cookie?: string, extra: Record<string, string> = {}): Promise<R> {
  const payload = Buffer.isBuffer(body) ? body : body !== undefined ? Buffer.from(JSON.stringify(body)) : undefined;
  const headers: Record<string, string> = { Host: H, 'X-Party': '1', ...(cookie ? { Cookie: cookie } : {}), ...(payload ? { 'Content-Length': String(payload.length) } : {}), ...extra };
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      const c: Buffer[] = []; res.on('data', (x) => c.push(x));
      res.on('end', () => { const raw = Buffer.concat(c); let data: any = null; try { data = JSON.parse(raw.toString()); } catch { /* kein JSON */ } resolve({ status: res.statusCode ?? 0, data, raw, headers: res.headers }); });
    });
    req.on('error', reject); req.end(payload);
  });
}
const login = async (name: string) => String((await call('POST', '/api/login', { password: 'probe', name })).headers['set-cookie']![0]).split(';')[0];
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const make = (name: string, args: string[]) => { const f = path.join(tmp, name); execFileSync(FF, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25:duration=2', '-f', 'lavfi', '-i', 'sine=duration=2', ...args, f]); return f; };
const info = (f: string) => spawnSync(FF, ['-hide_banner', '-i', f]).stderr.toString();
async function uploadAll(b: Buffer, c: string, part = 20_000) {
  const s = await call('POST', '/api/video', { size: b.length, hash: sha(b) }, c);
  if (s.status !== 200 || s.data.duplicate) return s;
  for (let o = s.data.offset; o < b.length;) o = (await call('PUT', `/api/video/${s.data.id}?offset=${o}`, b.subarray(o, o + part), c)).data.offset;
  return call('POST', `/api/video/${s.data.id}/finish`, {}, c);
}

test('Einstellungen: Videos standardmäßig aus, Platz 100 GB', () => {
  const s = cleanSettings({});
  assert.equal(s.videosOn, false); assert.equal(s.videoMaxGb, 100);
  assert.equal(cleanSettings({ videosOn: true, videoMaxGb: 0 }).videoMaxGb, 1);
});

test('H.264: Schalter, Teile, Fortsetzen, Aufnahmeort weg, Datum bleibt, Teilabruf, Doppelte, Rechte', { skip }, async () => {
  const ev = createEvent({ slug: 'feier', title: 'Feier', password: 'probe' }) as any;
  const a = await login('Lisa'), b = await login('Tim');
  const f = make('ort.mov', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', 'use_metadata_tags', '-metadata', 'creation_time=2026-12-20T20:14:05Z', '-metadata', 'com.apple.quicktime.location.ISO6709=+50.5000+008.4000/', '-metadata', 'location=+50.5000+008.4000/']);
  const buf = fs.readFileSync(f);
  assert.match(info(f), /50\.5000/, 'Testvideo hat einen Ort');
  assert.equal((await uploadAll(buf, a)).status, 403, 'ohne Schalter kein Video');
  updateEvent(ev.id, { settings: { videosOn: true } });
  assert.equal((await call('GET', '/api/event', undefined, a)).data.settings.videosOn, true);

  const s = await call('POST', '/api/video', { size: buf.length, hash: sha(buf) }, a);
  assert.equal(s.data.offset, 0);
  const u = `/api/video/${s.data.id}`;
  assert.equal((await call('PUT', `${u}?offset=0`, buf.subarray(0, 10_000), a)).data.offset, 10_000);
  assert.equal((await call('PUT', `${u}?offset=0`, buf.subarray(0, 10_000), a)).data.offset, 10_000, 'doppelt geschickter Teil zählt nicht');
  assert.equal((await call('PUT', `${u}?offset=10000`, buf.subarray(10_000, 20_000), b)).status, 410, 'fremder Upload');
  assert.equal((await call('POST', `${u}/finish`, {}, a)).status, 503, 'noch nicht vollständig');
  const again = await call('POST', '/api/video', { size: buf.length, hash: sha(buf) }, a);
  assert.deepEqual([again.data.id, again.data.offset], [s.data.id, 10_000], 'geht dort weiter');
  assert.equal((await call('PUT', `${u}?offset=10000`, Buffer.concat([buf.subarray(10_000), Buffer.alloc(50)]), a)).status, 413, 'mehr als angemeldet');
  const r = await uploadAll(buf, a);
  assert.ok([201, 410].includes(r.status));
  const done = r.status === 201 ? r : await uploadAll(buf, a);
  assert.equal(done.status, 201);
  const p = done.data.photo;
  assert.equal(p.video.v, 1, 'läuft überall, keine zweite Fassung nötig'); assert.ok(Math.abs(p.video.s - 2) < 0.3);
  assert.deepEqual([p.w, p.h], [640, 360]);
  assert.equal(p.at, '2026-12-20T20:14:05.000Z');
  const stored = info(P.videoFile(ev.id, p.file));
  assert.doesNotMatch(stored, /50\.5|location/i, 'kein Aufnahmeort'); assert.match(stored, /creation_time\s*: 2026-12-20T20:14:05/);
  assert.equal(fs.readdirSync(path.join(process.env.DATA_DIR!, 'events', String(ev.id), 'tmp')).length, 0);
  assert.equal((await uploadAll(buf, b)).data.duplicate, true);

  const url = `/vid/${p.file}.mp4`;
  const full = await call('GET', url, undefined, b);
  assert.equal(full.status, 200); assert.equal(full.headers['content-type'], 'video/mp4');
  const part = await call('GET', url, undefined, b, { Range: 'bytes=10-19' });
  assert.equal(part.status, 206); assert.deepEqual(part.raw, full.raw.subarray(10, 20)); assert.equal(part.headers['content-range'], `bytes 10-19/${full.raw.length}`);
  assert.deepEqual((await call('GET', url, undefined, b, { Range: 'bytes=-5' })).raw, full.raw.subarray(-5));
  assert.equal((await call('GET', url, undefined, b, { Range: `bytes=${full.raw.length}-` })).status, 416);
  assert.equal((await call('GET', url)).status, 401, 'nur angemeldet');
  assert.match(String((await call('GET', `${url}?dl=1`, undefined, b)).headers['content-disposition']), /2026-12-20_21-14_Lisa_\d+\.mp4/);
  updateEvent(ev.id, { settings: { guestDownload: false } });
  assert.equal((await call('GET', `${url}?dl=1`, undefined, b)).status, 403); assert.equal((await call('GET', url, undefined, b)).status, 200, 'ansehen geht weiter');
  updateEvent(ev.id, { settings: { guestDownload: true } });
  db.prepare('UPDATE photos SET hidden = 1 WHERE id = ?').run(p.id);
  assert.equal((await call('GET', url, undefined, b)).status, 404, 'ausgeblendet');
  db.prepare('UPDATE photos SET hidden = 0 WHERE id = ?').run(p.id);

  // Filter „Videos“: nur Videos, mit Anzahl; ein Foto steht nicht darin
  db.prepare("INSERT INTO photos (event_id, guest_id, file, created_at) SELECT event_id, guest_id, 'f00000000000000000000000', created_at FROM photos WHERE id = ?").run(p.id);
  const vids = await call('GET', '/api/photos?kind=video', undefined, b);
  assert.deepEqual(vids.data.photos.map((x: any) => x.id), [p.id]); assert.equal(vids.data.counts.video, 1);
  assert.equal((await call('GET', '/api/photos?kind=all', undefined, b)).data.photos.length, 2);
  assert.deepEqual((await call('GET', '/api/downloadable?kind=video', undefined, b)).data.photos.map((x: any) => x.id), [p.id]);
  assert.deepEqual(P.adminPhotos(ev.id, 'video').map((x: any) => x.id), [p.id]);
  db.prepare("DELETE FROM photos WHERE file = 'f00000000000000000000000'").run();

  const zip = path.join(tmp, 'alles.zip');
  fs.writeFileSync(zip, (await call('GET', '/api/zip?kind=all', undefined, b)).raw);
  assert.match(execFileSync('unzip', ['-t', zip]).toString(), /_Lisa_\d+\.mp4\s+OK/);
  assert.equal((await call('DELETE', `/api/photos/${p.id}`, undefined, a)).status, 200);
  assert.equal(fs.existsSync(P.videoFile(ev.id, p.file)), false);
});

test('HEVC 10 Bit: abspielbare H.264-Fassung entsteht im Hintergrund, Original bleibt; Platzgrenze; kaputte Datei', { skip }, async () => {
  const ev = eventBySlug('feier') as any, c = await login('Mia');
  const buf = fs.readFileSync(make('iphone.mov', ['-c:v', 'libx265', '-x265-params', 'log-level=none', '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1', '-c:a', 'aac']));
  const r = await uploadAll(buf, c);
  assert.equal(r.status, 201); assert.equal(r.data.photo.video.v, 0);
  const row = () => db.prepare('SELECT * FROM photos WHERE id = ?').get(r.data.id) as any;
  for (let i = 0; i < 200 && row().video === 'convert'; i++) await new Promise((x) => setTimeout(x, 100));
  assert.equal(row().video, 'ok'); assert.ok(row().play_bytes > 0);
  assert.match(info(P.videoFile(ev.id, row().file)), /Video: hevc/); assert.match(info(P.playFile(ev.id, row().file)), /Video: h264.*yuv420p/);
  assert.equal(V.videoUsage(ev.id).bytes, row().bytes + row().play_bytes);

  db.prepare('UPDATE photos SET bytes = ? WHERE id = ?').run(100e9 - 5000, r.data.id);
  const full = await call('POST', '/api/video', { size: 6000, hash: 'a'.repeat(64) }, c);
  assert.equal(full.status, 413); assert.match(full.data.error, /voll \(100 GB\)/);
  db.prepare('UPDATE photos SET bytes = ? WHERE id = ?').run(1000, r.data.id);

  const bad = await uploadAll(crypto.randomBytes(5000), c);
  assert.equal(bad.status, 422);
  const list = Buffer.from(`#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n${'#'.repeat(1200)}\n`);
  assert.equal((await uploadAll(list, c)).status, 422, 'Playliste wird nicht gelesen');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM video_uploads').get() as any).n, 0);
});
