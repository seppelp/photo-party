// Gäste aufräumen: gleicher Name = derselbe Gast (auf mehreren Geräten), Doppelte zusammenführen, löschen, zurücksetzen.
// Fotos und Grüße behalten beim Löschen den Namen; Punkte gehören zum Gast und verfallen dann.
import fs from 'node:fs';
import { db, now, nameKey, randomToken, sha256 } from './db.ts';
import { avatarFile, deletePhoto, fileFor } from './photos.ts';

/** Gast mit gleichem Namen (Groß/Klein und Leerzeichen egal), nicht gesperrt; bei mehreren der zuletzt aktive. */
export function findGuestByName(eventId: number, name: string, exceptId = 0): { id: number; name: string } | null {
  const k = nameKey(name);
  const rows = db.prepare('SELECT id, name FROM guests WHERE event_id = ? AND blocked = 0 AND id <> ? ORDER BY last_seen DESC').all(eventId, exceptId) as any[];
  return rows.find((r) => nameKey(r.name) === k) ?? null;
}
/** Alle (nicht gesperrten) Gäste mit diesem Namen, für die Frage „Bist du das?“: Selfie und bis zu 4 eigene Fotos
 *  als kleine eingebettete Bilder (die anfragende Person ist noch nicht angemeldet). withPhotos=false: nur das Selfie. */
export function sameNameCandidates(eventId: number, name: string, withPhotos: boolean) {
  const k = nameKey(name);
  const rows = (db.prepare(`SELECT g.id, g.name, g.avatar, g.last_seen, (SELECT COUNT(*) FROM photos p WHERE p.guest_id = g.id) AS photos
    FROM guests g WHERE g.event_id = ? AND g.blocked = 0 ORDER BY g.last_seen DESC`).all(eventId) as any[]).filter((r) => nameKey(r.name) === k).slice(0, 4);
  const inline = (file: string, mime: string) => { try { return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`; } catch { return null; } };
  return rows.map((r) => ({
    id: r.id, name: r.name, photos: r.photos, lastSeen: r.last_seen,
    avatar: r.avatar ? inline(avatarFile(eventId, r.avatar), 'image/webp') : null,
    thumbs: withPhotos ? (db.prepare(`SELECT file FROM photos WHERE guest_id = ? AND hidden = 0 AND approved = 1 ORDER BY id DESC LIMIT 4`).all(r.id) as any[])
      .map((p) => inline(fileFor(eventId, 'thumb', p.file), 'image/webp')).filter(Boolean) : [],
  }));
}
/** Weiteres Gerät für einen bestehenden Gast: neues Anmelde-Token. */
export function addGuestToken(guestId: number): string {
  const token = randomToken(32);
  db.prepare('INSERT INTO guest_tokens (token_hash, guest_id, created_at) VALUES (?, ?, ?)').run(sha256(token), guestId, now());
  return token;
}

/** Gast löschen: Fotos und Grüße bleiben mit Namen, alles andere am Gast (Aufgabenkarten, Meldungen, Geräte) geht mit. */
export function deleteGuest(eventId: number, guestId: number): boolean {
  const g = db.prepare('SELECT name, avatar FROM guests WHERE id = ? AND event_id = ?').get(guestId, eventId) as any;
  if (!g) return false;
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE photos SET guest_name = ? WHERE guest_id = ?').run(g.name, guestId);
    db.prepare('UPDATE greetings SET guest_name = ? WHERE guest_id = ?').run(g.name, guestId);
    db.prepare('DELETE FROM guests WHERE id = ?').run(guestId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  if (g.avatar) fs.rmSync(avatarFile(eventId, g.avatar), { force: true });
  return true;
}

/** Alle Gäste einer Feier löschen (z. B. Testanmeldungen vor der Feier). withPhotos: auch Fotos, Grüße und Challenges. */
export function resetGuests(eventId: number, withPhotos: boolean): { guests: number; photos: number } {
  let photos = 0;
  if (withPhotos) {
    db.prepare('DELETE FROM greetings WHERE event_id = ?').run(eventId);
    for (const p of db.prepare('SELECT id FROM photos WHERE event_id = ?').all(eventId) as any[]) if (deletePhoto(eventId, p.id)) photos++;
    db.prepare('DELETE FROM challenges WHERE event_id = ?').run(eventId);
  }
  const ids = (db.prepare('SELECT id FROM guests WHERE event_id = ?').all(eventId) as any[]).map((r) => r.id);
  for (const id of ids) deleteGuest(eventId, id);
  db.prepare('DELETE FROM person_gone WHERE event_id = ?').run(eventId);
  return { guests: ids.length, photos };
}

/** Quellen in das Ziel zusammenführen: Fotos, Punkte, Grüße, eigene Aufgaben wandern mit; alle Geräte bleiben angemeldet. */
export function mergeGuests(eventId: number, targetId: number, sourceIds: number[]): number {
  const t = db.prepare('SELECT id, team, avatar FROM guests WHERE id = ? AND event_id = ?').get(targetId, eventId) as any;
  if (!t) return 0;
  let n = 0;
  db.exec('BEGIN');
  try {
    for (const sid of sourceIds) {
      if (sid === targetId) continue;
      const s = db.prepare('SELECT id, token_hash, team, avatar FROM guests WHERE id = ? AND event_id = ?').get(sid, eventId) as any;
      if (!s) continue;
      db.prepare('UPDATE photos SET guest_id = ? WHERE guest_id = ?').run(targetId, sid);
      db.prepare('UPDATE photos SET person_guest_id = ? WHERE person_guest_id = ?').run(targetId, sid);
      db.prepare('UPDATE greetings SET guest_id = ? WHERE guest_id = ?').run(targetId, sid);
      db.prepare('UPDATE tasks SET guest_id = ? WHERE guest_id = ?').run(targetId, sid);
      db.prepare('UPDATE OR IGNORE person_gone SET reporter_id = ? WHERE reporter_id = ?').run(targetId, sid);
      db.prepare('UPDATE guest_tokens SET guest_id = ? WHERE guest_id = ?').run(targetId, sid);
      db.prepare('INSERT OR IGNORE INTO guest_tokens (token_hash, guest_id, created_at) VALUES (?, ?, ?)').run(s.token_hash, targetId, now());
      if (!t.team && s.team) { db.prepare('UPDATE guests SET team = ? WHERE id = ?').run(s.team, targetId); t.team = s.team; }
      if (!t.avatar && s.avatar) { db.prepare('UPDATE guests SET avatar = ? WHERE id = ?').run(s.avatar, targetId); t.avatar = s.avatar; s.avatar = null; }
      db.prepare('DELETE FROM guests WHERE id = ?').run(sid);
      if (s.avatar) fs.rmSync(avatarFile(eventId, s.avatar), { force: true });
      n++;
    }
    db.prepare('UPDATE guests SET last_seen = MAX(last_seen, ?) WHERE id = ?').run(now(), targetId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return n;
}

/** Gruppen gleicher Namen (mindestens 2), je Gruppe zuerst der Eintrag mit den meisten Fotos, dann der zuletzt aktive. */
export function duplicateGroups(eventId: number): { name: string; ids: number[] }[] {
  const rows = db.prepare(`SELECT g.id, g.name, g.last_seen, (SELECT COUNT(*) FROM photos p WHERE p.guest_id = g.id) AS photos
    FROM guests g WHERE g.event_id = ? AND g.blocked = 0`).all(eventId) as any[];
  const by = new Map<string, any[]>();
  for (const r of rows) { const k = nameKey(r.name); by.set(k, [...(by.get(k) ?? []), r]); }
  return [...by.values()].filter((g) => g.length > 1)
    .map((g) => g.sort((a, b) => b.photos - a.photos || String(b.last_seen).localeCompare(String(a.last_seen))))
    .map((g) => ({ name: g[0].name, ids: g.map((r) => r.id) }));
}
export function mergeDuplicates(eventId: number): { groups: number; merged: number } {
  const groups = duplicateGroups(eventId);
  let merged = 0;
  for (const g of groups) merged += mergeGuests(eventId, g.ids[0], g.ids.slice(1));
  return { groups: groups.length, merged };
}
