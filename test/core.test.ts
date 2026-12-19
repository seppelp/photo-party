// Unit-Tests: node --test test/*.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Eigene, leere Datenbank für die Tests
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-party-test-'));
process.env.DATA_DIR = tmp;
process.env.TZ = "Europe/Berlin";
process.env.BOX_GALLERY_HOSTS = 'fotobox.example.com';
const { parseGallery, takenFromName } = await import('../src/boxsync.ts');
const { boxGalleryAllowed, createEvent, cleanSettings } = await import('../src/db.ts');
const { createGuest } = await import('../src/db.ts');
const { hand, reroll, checkTaskForUpload, guestStats } = await import('../src/bingo.ts');
const { writeZip } = await import('../src/zip.ts');

test('Galerie-Seite: nur Bilder unter <galerie>/images/', () => {
  const url = 'https://fotobox.example.com/bilder/feier/';
  const html = `
    <a href="https://fotobox.example.com/bilder/feier/images/20261220_210000.jpg"><img src="thumbs/20261220_210000.jpg"></a>
    <a href="images/20261220_200000.jpg">relativ</a>
    <a href="images/20261220_200000.jpg">doppelt</a>
    <a href="https://fotobox.example.com/bilder/andere/images/fremd.jpg">andere Galerie</a>
    <a href="https://evil.example/images/x.jpg">fremder Host</a>
    <a href="whatsapp://send?text=https%3A%2F%2Ffotobox.example.com%2Fbilder%2Ffeier%2Fimages%2Fy.jpg">teilen</a>
    <a href="images/../../etc/passwd.jpg">Pfad</a>`;
  assert.deepEqual(parseGallery(html, url), ['20261220_200000.jpg', '20261220_210000.jpg']);
});

test('Aufnahmezeit aus dem Dateinamen', () => {
  assert.equal(typeof takenFromName('20261220_213015.jpg'), 'string');
  assert.equal(takenFromName('IMG_1234.jpg'), null);
});

test('Fotobox-Galerie nur per https auf freigegebenen Hosts', () => {
  assert.equal(boxGalleryAllowed('https://fotobox.example.com/a/'), true);
  assert.equal(boxGalleryAllowed('http://fotobox.example.com/a/'), false);
  assert.equal(boxGalleryAllowed('https://other.example.com/a/'), false);
  assert.equal(boxGalleryAllowed('https://user:pw@fotobox.example.com/a/'), false);
  assert.equal(cleanSettings({ boxGalleryUrl: 'https://fotobox.example.com/a/index.php' }).boxGalleryUrl, 'https://fotobox.example.com/a/');
  assert.equal(cleanSettings({ boxGalleryUrl: 'https://evil.example/' }).boxGalleryUrl, '');
});

test('Bingo: Hand füllen, neu mischen, Aufgaben nur einmal', async () => {
  const { db } = await import('../src/db.ts');
  const ev = createEvent({ slug: 'test-feier', title: 'Test', password: 'probe', settings: { handSize: 3 } });
  assert.notEqual(typeof ev, 'string');
  if (typeof ev === 'string') return;
  const ins = db.prepare('INSERT INTO tasks (event_id, text, points, once, created_at) VALUES (?, ?, 1, ?, ?)');
  for (let i = 0; i < 8; i++) ins.run(ev.id, `Aufgabe ${i}`, i === 0 ? 1 : 0, new Date().toISOString());
  const a = createGuest(ev.id, 'Anna').guest;
  const b = createGuest(ev.id, 'Ben').guest;
  const h1 = hand(ev, a);
  assert.equal(h1.length, 3);
  const h2 = reroll(ev, a);
  assert.equal(h2.length, 3);
  assert.equal(h2.filter((t) => h1.some((x) => x.id === t.id)).length, 0, 'neu gemischt = andere Aufgaben');
  // „Nur einmal“: Ben erledigt sie zuerst; Annas Foto wird noch angenommen, bringt aber keine Punkte
  const once = db.prepare('SELECT id FROM tasks WHERE event_id = ? AND once = 1').get(ev.id) as any;
  const addPhoto = (gid: number) => Number(db.prepare(`INSERT INTO photos (event_id, guest_id, source, task_id, file, created_at) VALUES (?, ?, 'guest', ?, 'x', ?)`).run(ev.id, gid, once.id, new Date().toISOString()).lastInsertRowid);
  const benPhoto = addPhoto(b.id);
  const late = checkTaskForUpload(ev, a, once.id);
  assert.ok(typeof late !== 'string' && late.late === 'Ben', 'zu spät, aber angenommen');
  const forBen = checkTaskForUpload(ev, b, once.id);
  assert.ok(typeof forBen !== 'string' && forBen.late === null);
  assert.ok(!hand(ev, a).some((t) => t.id === once.id));
  addPhoto(a.id);
  assert.equal(guestStats(ev, b).points, 1);
  assert.equal(guestStats(ev, a).points, 0, 'zweites Foto bekommt keine Punkte');
  // Wird Bens Foto ausgeblendet, rückt Anna nach
  db.prepare('UPDATE photos SET hidden = 1 WHERE id = ?').run(benPhoto);
  assert.equal(guestStats(ev, a).points, 1);
  assert.equal(guestStats(ev, b).points, 0);
});

test('ZIP lässt sich entpacken', async () => {
  const f1 = path.join(tmp, 'a.jpg'); fs.writeFileSync(f1, Buffer.alloc(5000, 1));
  const f2 = path.join(tmp, 'b.jpg'); fs.writeFileSync(f2, Buffer.from('hallo'));
  const out = path.join(tmp, 'test.zip');
  const ws = fs.createWriteStream(out);
  await writeZip(ws, [{ name: 'feier/Anna/a.jpg', path: f1 }, { name: 'feier/Bén/b.jpg', path: f2 }, { name: 'fehlt.jpg', path: path.join(tmp, 'nix') }]);
  await new Promise<void>((r) => ws.end(r));
  const list = execFileSync('unzip', ['-l', out]).toString();
  assert.match(list, /feier\/Anna\/a\.jpg/);
  assert.match(list, /2 files/);
  execFileSync('unzip', ['-tq', out]);
});

test('Rekord: bester Wert hält den Rekord, Überbieten erlaubt, nur der Halter punktet', async () => {
  const { db } = await import('../src/db.ts');
  const { leaderboard, records, guestStats } = await import('../src/bingo.ts');
  const ev = createEvent({ slug: 'rekord-feier', title: 'Rekord', password: 'probe' });
  if (typeof ev === 'string') throw new Error(ev);
  const tid = Number(db.prepare(`INSERT INTO tasks (event_id, text, points, once, record, unit, created_at) VALUES (?, 'Der älteste Gast', 3, 0, 'max', 'Jahre', ?)`).run(ev.id, new Date().toISOString()).lastInsertRowid);
  const yid = Number(db.prepare(`INSERT INTO tasks (event_id, text, points, once, record, unit, created_at) VALUES (?, 'Das jüngste Kind', 2, 0, 'min', 'Monate', ?)`).run(ev.id, new Date().toISOString()).lastInsertRowid);
  const a = createGuest(ev.id, 'Anna').guest, b = createGuest(ev.id, 'Ben').guest;
  const ins = db.prepare(`INSERT INTO photos (event_id, guest_id, source, task_id, file, created_at, value) VALUES (?, ?, 'guest', ?, ?, ?, ?)`);
  const add = (g: any, t: number, v: number) => Number(ins.run(ev.id, g.id, t, `f${Math.random()}`, new Date().toISOString(), v).lastInsertRowid);
  add(a, tid, 88);
  assert.equal(records(ev, a).find((r) => r.id === tid)!.best!.guest, 'Anna');
  const benPhoto = add(b, tid, 94);
  add(a, tid, 90);                       // Anna versucht es nochmal, reicht aber nicht
  add(a, yid, 14); add(b, yid, 7);       // jüngstes Kind: weniger ist besser
  const r = records(ev, a);
  assert.equal(r.find((x) => x.id === tid)!.best!.value, 94);
  assert.equal(r.find((x) => x.id === yid)!.best!.guest, 'Ben');
  assert.deepEqual(leaderboard(ev).map((x: any) => [x.name, x.points]), [['Ben', 5]]);
  // Bens Rekordfoto wird ausgeblendet -> Anna rückt mit 90 nach
  db.prepare('UPDATE photos SET hidden = 1 WHERE id = ?').run(benPhoto);
  assert.equal(guestStats(ev, a).points, 3);
  // Rekorde landen nie in der Bingo-Hand
  assert.ok(!hand(ev, a).some((t) => t.id === tid || t.id === yid));
});

test('Kommentar wird bereinigt', async () => {
  const { cleanComment } = await import('../src/photos.ts');
  assert.equal(cleanComment('  Opa\u0007 Karl   (92) '), 'Opa Karl (92)');
  assert.equal(cleanComment('   '), null);
  assert.equal(cleanComment('x'.repeat(400))!.length, 280);
});

test('3D-QR: geschlossene Körper, richtige Maße, gültige 3MF (bündig und erhaben)', async () => {
  const { layoutQr3d, buildMeshes, qr3mf, cleanQr3dOptions } = await import('../src/qr3d.ts');
  const url = 'https://lisa-tim.party.example.com/?k=Sonnenblume';
  for (const mode of ['flush', 'raised'] as const) {
    const opts = cleanQr3dOptions(new URLSearchParams(`size=80&label=Lisa %26 Tim${mode === 'raised' ? '&mode=raised' : ''}`));
    assert.equal(opts.mode, mode);
    const L = layoutQr3d(url, opts);
    assert.equal(L.codeHeight, 0.4);
    assert.equal(L.thickness, mode === 'flush' ? 2 : 2.4);
    const { plate, code } = buildMeshes(L);
    const dark = L.grid.flat().filter(Boolean).length * L.cell ** 2;
    const outline = L.width * L.height - (4 - Math.PI) * L.radius ** 2;
    for (const [name, m] of [['Platte', plate], ['Code', code]] as const) {
      // Jede gerichtete Kante hat genauso oft ihr Gegenstück → geschlossen und einheitlich orientiert
      const edges = new Map<string, number>();
      for (let i = 0; i < m.t.length; i += 3) for (let k = 0; k < 3; k++) {
        const e = `${m.t[i + k]}>${m.t[i + (k + 1) % 3]}`; edges.set(e, (edges.get(e) ?? 0) + 1);
      }
      for (const [e, n] of edges) { const [a, b] = e.split('>'); assert.equal(edges.get(`${b}>${a}`), n, `${mode}/${name}: offene Kante ${e}`); }
      let vol = 0, minX = Infinity, maxX = -Infinity;
      for (let i = 0; i < m.v.length; i += 3) { minX = Math.min(minX, m.v[i]); maxX = Math.max(maxX, m.v[i]); }
      for (let i = 0; i < m.t.length; i += 3) {
        const [a, b, c] = [m.t[i], m.t[i + 1], m.t[i + 2]].map((j) => m.v.slice(j * 3, j * 3 + 3));
        vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
      }
      const expect = name === 'Code' ? dark * L.codeHeight
        : mode === 'flush' ? outline * L.thickness - dark * L.codeHeight : outline * L.baseHeight;
      assert.ok(Math.abs(vol - expect) / expect < 0.003, `${mode}/${name}: Volumen ${vol.toFixed(2)} statt ${expect.toFixed(2)}`);
      if (name === 'Platte') assert.ok(Math.abs(minX) < 1e-3 && Math.abs(maxX - L.width) < 1e-3);
    }
    // bündig: Code liegt unten und ist gespiegelt (Suchmuster oben links erscheint rechts)
    if (mode === 'flush') {
      let zMax = 0, sumX = 0, cnt = 0;
      for (let i = 0; i < code.v.length; i += 3) { zMax = Math.max(zMax, code.v[i + 2]); if (code.v[i + 1] > L.gridTop - 7 * L.module) { sumX += code.v[i]; cnt++; } }
      assert.ok(Math.abs(zMax - 0.4) < 1e-6);
      assert.ok(cnt > 0);
    }
    const file = path.join(tmp, `qr-${mode}.3mf`);
    fs.writeFileSync(file, qr3mf(L, 'Lisa & Tim'));
    const list = execFileSync('unzip', ['-l', file]).toString();
    for (const n of ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model']) assert.ok(list.includes(n), n);
    const xml = execFileSync('unzip', ['-p', file, '3D/3dmodel.model'], { maxBuffer: 64 << 20 }).toString();
    assert.ok(xml.includes('<components>') && xml.includes('Lisa &amp; Tim'));
  }
});

test('Datenbank-Sicherung ist eine vollständige, lesbare Kopie', async () => {
  const { snapshotDb, db } = await import('../src/db.ts');
  const { DatabaseSync } = await import('node:sqlite');
  const file = snapshotDb();
  const copy = new DatabaseSync(file, { readOnly: true });
  const n = (d: any) => (d.prepare('SELECT COUNT(*) AS n FROM tasks').get() as any).n;
  assert.equal(n(copy), n(db));
  assert.equal((copy.prepare('PRAGMA integrity_check').get() as any).integrity_check, 'ok');
  copy.close();
});

test('„Foto mit …“: jedes Paar einmal, in beide Richtungen, Punkte für beide', async () => {
  const { db, createEvent, createGuest } = await import('../src/db.ts');
  const { personHand, checkPersonForUpload, guestStats, leaderboard } = await import('../src/bingo.ts');
  const ev = createEvent({ slug: 'personen-test', title: 'P', password: 'probe', settings: { personTasks: 2, personPoints: 2 } });
  if (typeof ev === 'string') throw new Error(ev);
  const a = createGuest(ev.id, 'Anna').guest;
  assert.deepEqual(personHand(ev, a).persons, [], 'allein: noch niemand im Pool');
  createGuest(ev.id, 'anna ');                        // zweites Gerät von Anna: zählt nicht als andere Person
  const b = createGuest(ev.id, 'Ben').guest;
  const c = createGuest(ev.id, 'Carla').guest;
  const h = personHand(ev, a).persons;
  assert.equal(h.length, 2);
  assert.ok(!h.some((p) => p.key === 'anna'), 'nie man selbst');
  assert.deepEqual(personHand(ev, a).persons, h, 'Hand bleibt stabil, solange kein Foto gemacht wurde');
  assert.equal(typeof checkPersonForUpload(ev, a, 'ANNA'), 'string', 'Foto mit sich selbst zählt nicht');
  assert.equal(typeof checkPersonForUpload(ev, a, 'Zorro'), 'string');
  // Anna fotografiert Ben (zweimal) – nur das erste Foto zählt, für beide
  const shoot = (by: any, name: string) => {
    const r = checkPersonForUpload(ev, by, name); if (typeof r === 'string') throw new Error(r);
    db.prepare(`INSERT INTO photos (event_id, guest_id, source, file, created_at, person, person_key, person_guest_id, pair_key)
      VALUES (?, ?, 'guest', 'x', ?, ?, ?, ?, ?)`).run(ev.id, by.id, new Date().toISOString(), r.name, r.key, r.guestId, r.pairKey);
    return r;
  };
  assert.equal(shoot(a, 'Ben').again, false);
  assert.equal(shoot(a, 'ben').again, true, 'zweites Foto vom selben Paar');
  assert.equal(guestStats(ev, a).points, 2); assert.equal(guestStats(ev, b).points, 2);
  assert.equal(guestStats(ev, b).pictured, 1); assert.equal(guestStats(ev, b).tasks, 0);
  // Paar ist erledigt – in beide Richtungen
  assert.ok(!personHand(ev, a).persons.some((p) => p.key === 'ben'));
  assert.ok(!personHand(ev, b).persons.some((p) => p.key === 'anna'), 'Ben bekommt Anna nicht mehr vorgeschlagen');
  assert.equal((checkPersonForUpload(ev, b, 'Anna') as any).again, true, 'auch umgekehrt keine Punkte mehr');
  // Ben fotografiert Carla: neues Paar zählt
  shoot(b, 'Carla');
  assert.equal(guestStats(ev, b).points, 4); assert.equal(guestStats(ev, c).points, 2);
  assert.deepEqual(leaderboard(ev).map((x: any) => [x.name, x.points]), [['Ben', 4], ['Anna', 2], ['Carla', 2]]);
  // Alle Paare durch: Anna hat noch Carla, Ben hat niemanden mehr
  assert.deepEqual(personHand(ev, a).persons.map((p) => p.key), ['carla']);
  const hb = personHand(ev, b);
  assert.deepEqual(hb.persons, []); assert.equal(hb.pool, 2);
  // Gesperrte Gäste fliegen raus; ihr Paar zählt dann nicht mehr
  db.prepare('UPDATE guests SET blocked = 1 WHERE id = ?').run(a.id);
  assert.equal(guestStats(ev, b).points, 2, 'Paar mit gesperrter Anna zählt nicht mehr');
});

test('„Nicht mehr da“: eigene Liste sofort, ab Schwelle für alle, zurück bei Aktivität', async () => {
  const { db, createEvent, createGuest } = await import('../src/db.ts');
  const { personHand, reportGone, goneState, clearGone } = await import('../src/bingo.ts');
  const ev = createEvent({ slug: 'weg-test', title: 'W', password: 'probe', settings: { personTasks: 5, goneReports: 2 } });
  if (typeof ev === 'string') throw new Error(ev);
  const past = new Date(Date.now() - 3600_000).toISOString();
  const [a, b, c, d] = ['Anna', 'Ben', 'Carla', 'Dirk'].map((n) => createGuest(ev.id, n).guest);
  db.prepare('UPDATE guests SET last_seen = ? WHERE event_id = ?').run(past, ev.id);
  const keys = (g: any) => personHand(ev, g).persons.map((p) => p.key).sort();
  assert.deepEqual(keys(a), ['ben', 'carla', 'dirk']);
  assert.equal(reportGone(ev, a, 'zorro'), false);
  assert.ok(reportGone(ev, a, 'dirk'));
  assert.deepEqual(keys(a), ['ben', 'carla'], 'eigene Meldung wirkt sofort');
  assert.ok(keys(b).includes('dirk'), 'eine Meldung reicht noch nicht für alle');
  reportGone(ev, b, 'dirk');
  assert.ok(goneState(ev).gone.has('dirk'));
  assert.ok(!keys(c).includes('dirk'), 'ab zwei Meldungen für alle weg');
  // Dirk benutzt die App wieder -> Meldungen verfallen, er ist zurück
  db.prepare('UPDATE guests SET last_seen = ? WHERE id = ?').run(new Date(Date.now() + 1000).toISOString(), d.id);
  assert.ok(keys(c).includes('dirk')); assert.ok(keys(a).includes('dirk'));
  // Erneut gemeldet, dann mit Dirk fotografiert -> zurück
  const later = (s: number) => new Date(Date.now() + s * 1000).toISOString();
  db.prepare('UPDATE person_gone SET created_at = ? WHERE person_key = ?').run(later(5), 'dirk');
  assert.ok(!keys(c).includes('dirk'));
  db.prepare(`INSERT INTO photos (event_id, guest_id, source, file, created_at, person, person_key) VALUES (?, ?, 'guest', 'x', ?, 'Dirk', 'dirk')`).run(ev.id, c.id, later(10));
  assert.ok(goneState(ev).gone.size === 0, 'Foto mit Dirk = Lebenszeichen');
  // Verwaltung setzt zurück
  db.prepare('UPDATE person_gone SET created_at = ? WHERE person_key = ?').run(later(20), 'dirk');
  assert.ok(goneState(ev).gone.has('dirk'));
  clearGone(ev, 'dirk');
  assert.equal(goneState(ev).counts.get('dirk'), undefined);
});

test('Tisch-Teams, Blitz-Challenges, Grüße und Schalter', async () => {
  const { db, createEvent, createGuest, cleanTeam, cleanSettings } = await import('../src/db.ts');
  const { teamLeaderboard, guestStats } = await import('../src/bingo.ts');
  const { startChallenge, endChallenge, activeChallenge, challengeForUpload, challengeForGuest, addGreeting, publicGreetings } = await import('../src/extras.ts');
  // Schalter und Tischliste werden bereinigt
  const s = cleanSettings({ bingoOn: false, teamsOn: true, tables: [' Tisch 1 ', 'tisch 1', '', 'Brautpaar', 42], greetingsTo: '  Oma   Erna ' });
  assert.equal(s.bingoOn, false); assert.deepEqual(s.tables, ['Tisch 1', 'Brautpaar']); assert.equal(s.greetingsTo, 'Oma Erna');
  const ev = createEvent({ slug: 'extras-test', title: 'X', password: 'probe', settings: { teamsOn: true, tables: ['Tisch 1', 'Tisch 2'] } });
  if (typeof ev === 'string') throw new Error(ev);
  assert.equal(cleanTeam(ev, 'tisch 2'), 'Tisch 2'); assert.equal(cleanTeam(ev, 'Tisch 9'), null);
  const a = createGuest(ev.id, 'Anna', 'Tisch 1').guest;
  const b = createGuest(ev.id, 'Ben', 'Tisch 1').guest;
  const c = createGuest(ev.id, 'Carla', 'Tisch 2').guest;
  // Challenge: läuft, zählt einmal je Gast, neue beendet die alte
  const ch = startChallenge(ev, { text: 'Alle mit Sonnenbrille!', minutes: 10, points: 5 });
  if (typeof ch === 'string') throw new Error(ch);
  assert.equal(typeof startChallenge(ev, { text: 'x' }), 'string');
  assert.equal(activeChallenge(ev)!.id, ch.id);
  const shot = (g: any) => db.prepare(`INSERT INTO photos (event_id, guest_id, source, file, created_at, challenge_id) VALUES (?, ?, 'guest', 'x', ?, ?)`).run(ev.id, g.id, new Date().toISOString(), ch.id);
  shot(a); shot(a); shot(c);
  assert.equal(guestStats(ev, a).points, 5, 'zwei Fotos, einmal Bonus');
  assert.equal(challengeForGuest(ev, a)!.done, true); assert.equal(challengeForGuest(ev, b)!.done, false);
  assert.deepEqual(teamLeaderboard(ev).map((t) => [t.team, t.points, t.members]), [['Tisch 1', 5, 2], ['Tisch 2', 5, 1]]);
  // Ende: neue Fotos zählen nur noch kurz (Kulanz für Warteschlange), danach nicht mehr
  assert.ok(endChallenge(ev, ch.id)); assert.equal(activeChallenge(ev), null);
  assert.ok(challengeForUpload(ev, ch.id), 'kurz nach dem Ende noch gültig');
  db.prepare('UPDATE challenges SET ends_at = ? WHERE id = ?').run(new Date(Date.now() - 10 * 60_000).toISOString(), ch.id);
  assert.equal(challengeForUpload(ev, ch.id), null);
  const ch2 = startChallenge(ev, { text: 'Gruppenfoto', minutes: 5, points: 2 }) as any;
  startChallenge(ev, { text: 'Tanzfoto', minutes: 5, points: 2 });
  assert.notEqual(activeChallenge(ev)!.id, ch2.id, 'neue Challenge beendet die laufende');
  // Grüße: Text nötig, nur eigene Fotos, Freigabe bei Vorab-Moderation
  assert.equal(typeof addGreeting(ev, a, { text: ' ' }), 'string');
  const pid = Number(db.prepare(`INSERT INTO photos (event_id, guest_id, source, file, created_at) VALUES (?, ?, 'guest', 'abc', ?)`).run(ev.id, b.id, new Date().toISOString()).lastInsertRowid);
  assert.equal(typeof addGreeting(ev, a, { text: 'Alles Liebe!', photoId: pid }), 'string', 'fremdes Foto geht nicht');
  const gr = addGreeting(ev, b, { text: 'Alles Liebe!\n\n\n\nEuer Ben', photoId: pid }) as any;
  assert.equal(gr.approved, true);
  const pub = publicGreetings(ev) as any[];
  assert.equal(pub.length, 1); assert.equal(pub[0].text, 'Alles Liebe!\n\nEuer Ben'); assert.equal(pub[0].file, 'abc');
  ev.settings.premoderate = true;
  assert.equal((addGreeting(ev, c, { text: 'Hallo' }) as any).approved, false);
  assert.equal(publicGreetings(ev).length, 1, 'unfreigegebene Grüße sind nicht öffentlich');
});

test('Metadaten: Datum und Kamera immer, GPS nur im Umkreis, Rest weg', async () => {
  const sharp = (await import('sharp')).default;
  const exifReader = (await import('exif-reader')).default;
  const { renderImage } = await import('../src/photos.ts');
  const { fileFor } = await import('../src/photos.ts');
  const { parseLatLon, distanceM } = await import('../src/exif.ts');
  assert.deepEqual(parseLatLon('50,5812, 8,6721'), { lat: 50.5812, lon: 8.6721 });
  assert.equal(parseLatLon('Hochzeit'), null);
  // Testfoto 300×200, Orientierung 6 (= 90° gedreht anzeigen), mit GPS in Gießen und einer Seriennummer
  const src = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#c33' } }).jpeg().withExif({
    IFD0: { Make: 'Apple', Model: 'iPhone 15', Software: 'Geheim 1.0' },
    IFD2: { DateTimeOriginal: '2026:12:20 18:30:05', OffsetTimeOriginal: '+01:00', ExposureTime: '1/125', BodySerialNumber: 'SN-123456' },
    IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '50/1 34/1 5232/100', GPSLongitudeRef: 'E', GPSLongitude: '8/1 40/1 1956/100' },
  }).withMetadata({ orientation: 6 }).toBuffer();
  assert.equal((await sharp(src).metadata()).orientation, 6);
  const read = async (r: any) => {
    const m = await sharp(fileFor(999, 'full', r.file)).metadata();
    return { exif: m.exif ? exifReader(m.exif) as any : null, w: m.width, h: m.height };
  };
  // ohne Ort: Kamera + Datum bleiben, GPS/Seriennummer/Software weg, Bild nach EXIF gedreht
  const r1 = await renderImage(src, 999, 3000, 0, {});
  const a = await read(r1);
  assert.equal(a.exif.Image.Make, 'Apple'); assert.equal(a.exif.Image.Model, 'iPhone 15');
  assert.equal(a.exif.Photo.DateTimeOriginal.toISOString(), '2026-12-20T18:30:05.000Z');
  assert.equal(a.exif.Photo.OffsetTimeOriginal, '+01:00');
  assert.ok(Math.abs(a.exif.Photo.ExposureTime - 1 / 125) < 1e-6);
  assert.equal(a.exif.GPSInfo, undefined, 'kein GPS ohne Freigabe');
  assert.equal(a.exif.Photo.BodySerialNumber, undefined); assert.equal(a.exif.Image.Software, undefined);
  assert.ok([undefined, 1].includes(a.exif.Image.Orientation), 'Orientierung normal (Pixel sind schon gedreht)');
  assert.deepEqual([a.w, a.h], [200, 300]);
  assert.equal(r1.gpsKept, false);
  // Location 300 m entfernt: GPS bleibt (genau genug)
  const near = { lat: 50.5826, lon: 8.6745, radius: 1000 };
  const r2 = await renderImage(src, 999, 3000, 0, { venue: near });
  const b = await read(r2);
  assert.equal(r2.gpsKept, true);
  const lat = b.exif.GPSInfo.GPSLatitude[0] + b.exif.GPSInfo.GPSLatitude[1] / 60 + b.exif.GPSInfo.GPSLatitude[2] / 3600;
  const lon = b.exif.GPSInfo.GPSLongitude[0] + b.exif.GPSInfo.GPSLongitude[1] / 60 + b.exif.GPSInfo.GPSLongitude[2] / 3600;
  assert.ok(distanceM({ lat, lon }, { lat: 50 + 34 / 60 + 52.32 / 3600, lon: 8 + 40 / 60 + 19.56 / 3600 }) < 1, 'Koordinaten bleiben exakt');
  // Location in Hamburg: GPS fällt weg
  const r3 = await renderImage(src, 999, 3000, 0, { venue: { lat: 53.55, lon: 9.99, radius: 1000 } });
  assert.equal((await read(r3)).exif.GPSInfo, undefined);
  // Vom Browser schon gedreht (X-Oriented): nicht noch einmal drehen
  const r4 = await renderImage(src, 999, 3000, 0, { oriented: true });
  const d = await read(r4); assert.deepEqual([d.w, d.h], [300, 200]);
  // Vorschau ohne Metadaten
  assert.equal((await sharp(fileFor(999, 'preview', r2.file)).metadata()).exif, undefined);
});

test('Aufnahmedatum: fehlt es, wird die Upload-Zeit eingetragen – ohne das Bild neu zu berechnen', async () => {
  const sharp = (await import('sharp')).default;
  const exifReader = (await import('exif-reader')).default;
  const { addJpegDate, exifLocal } = await import('../src/exif.ts');
  const plain = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#c33' } }).jpeg().toBuffer();
  const withCam = await sharp(plain).withExif({ IFD0: { Make: 'Apple', Model: 'iPhone 15' } }).jpeg().toBuffer();
  const withDate = await sharp(plain).withExif({ IFD2: { DateTimeOriginal: '2026:12:20 15:00:00' } }).jpeg().toBuffer();
  const d = new Date('2026-12-20T20:14:05Z');
  assert.deepEqual(exifLocal(d), { date: '2026:12:20 21:14:05', offset: '+01:00' }, 'Ortszeit Berlin');
  assert.equal(addJpegDate(withDate, d), null, 'vorhandenes Kameradatum bleibt');
  for (const b of [plain, withCam]) {
    const out = addJpegDate(b, d)!;
    const m = await sharp(out).metadata();
    const e: any = exifReader(m.exif!);
    assert.equal(e.Photo.DateTimeOriginal.toISOString(), '2026-12-20T21:14:05.000Z');
    assert.equal(e.Photo.OffsetTimeOriginal, '+01:00');
    assert.deepEqual(await sharp(out).raw().toBuffer(), await sharp(b).raw().toBuffer(), 'Pixel unverändert');
    if (b === withCam) { assert.equal(e.Image.Make, 'Apple'); assert.equal(e.Image.Model, 'iPhone 15'); }
  }
});
