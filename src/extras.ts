// Blitz-Challenges (live gestartete Aufgabe für alle, mit Countdown) und Grüße an die Gastgeber (Gästebuch).
import { db, now, type EventRow, type Guest } from './db.ts';

/* ---------- Blitz-Challenges ---------- */
export const CHALLENGE_GRACE_MS = 3 * 60_000;   // Fotos aus der Warteschlange zählen noch kurz nach dem Ende

export interface Challenge { id: number; text: string; points: number; starts_at: string; ends_at: string }

export function activeChallenge(ev: EventRow): Challenge | null {
  return (db.prepare('SELECT id, text, points, starts_at, ends_at FROM challenges WHERE event_id = ? AND ends_at > ? ORDER BY id DESC LIMIT 1')
    .get(ev.id, now()) as unknown as Challenge) ?? null;
}

export function listChallenges(ev: EventRow) {
  return db.prepare(`SELECT c.id, c.text, c.points, c.starts_at, c.ends_at,
      (SELECT COUNT(*) FROM photos p WHERE p.challenge_id = c.id AND p.hidden = 0) AS photos,
      (SELECT COUNT(DISTINCT p.guest_id) FROM photos p WHERE p.challenge_id = c.id AND p.hidden = 0) AS guests
    FROM challenges c WHERE c.event_id = ? ORDER BY c.id DESC LIMIT 50`).all(ev.id);
}

/** Neue Challenge starten; eine laufende wird dabei beendet. */
export function startChallenge(ev: EventRow, b: any): Challenge | string {
  const text = typeof b?.text === 'string' ? b.text.replace(/\s+/g, ' ').trim() : '';
  if (text.length < 3 || text.length > 160) return 'Text: 3–160 Zeichen';
  const minutes = Math.min(120, Math.max(1, Math.round(Number(b?.minutes) || 10)));
  const points = Math.min(20, Math.max(1, Math.round(Number(b?.points) || 3)));
  const t = now();
  db.prepare('UPDATE challenges SET ends_at = ? WHERE event_id = ? AND ends_at > ?').run(t, ev.id, t);
  const ends = new Date(Date.now() + minutes * 60_000).toISOString();
  const r = db.prepare('INSERT INTO challenges (event_id, text, points, starts_at, ends_at) VALUES (?, ?, ?, ?, ?)').run(ev.id, text, points, t, ends);
  return { id: Number(r.lastInsertRowid), text, points, starts_at: t, ends_at: ends };
}

export function endChallenge(ev: EventRow, id: number): boolean {
  const t = now();
  return db.prepare('UPDATE challenges SET ends_at = ? WHERE id = ? AND event_id = ? AND ends_at > ?').run(t, id, ev.id, t).changes > 0;
}

/** Darf ein Foto (noch) zu dieser Challenge zählen? */
export function challengeForUpload(ev: EventRow, id: number): Challenge | null {
  const c = db.prepare('SELECT id, text, points, starts_at, ends_at FROM challenges WHERE id = ? AND event_id = ?').get(id, ev.id) as unknown as Challenge | undefined;
  if (!c || Date.now() > Date.parse(c.ends_at) + CHALLENGE_GRACE_MS) return null;
  return c;
}

/** Laufende Challenge aus Sicht eines Gastes (oder null). */
export function challengeForGuest(ev: EventRow, g: Guest) {
  if (!ev.settings.challengesOn) return null;
  const c = activeChallenge(ev);
  if (!c) return null;
  const done = !!db.prepare('SELECT 1 FROM photos WHERE challenge_id = ? AND guest_id = ? AND hidden = 0 LIMIT 1').get(c.id, g.id);
  const count = (db.prepare('SELECT COUNT(*) AS n FROM photos WHERE challenge_id = ? AND hidden = 0').get(c.id) as any).n;
  return { id: c.id, text: c.text, points: c.points, endsAt: c.ends_at, done, photos: count };
}

/* ---------- Grüße ---------- */
export const GREETING_MAX = 600;
export function cleanGreeting(t: unknown): string | null {
  if (typeof t !== 'string') return null;
  const s = t.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, GREETING_MAX);
  return s.length >= 2 ? s : null;
}

export function addGreeting(ev: EventRow, g: Guest, b: any): { id: number; approved: boolean } | string {
  const text = cleanGreeting(b?.text);
  if (!text) return 'Bitte schreib ein paar Worte';
  let photoId: number | null = null;
  if (b?.photoId) {
    const p = db.prepare('SELECT id FROM photos WHERE id = ? AND event_id = ? AND guest_id = ?').get(Number(b.photoId), ev.id, g.id) as any;
    if (!p) return 'Foto nicht gefunden';
    photoId = p.id;
  }
  const recent = (db.prepare('SELECT COUNT(*) AS n FROM greetings WHERE guest_id = ? AND created_at > ?').get(g.id, new Date(Date.now() - 3600_000).toISOString()) as any).n;
  if (recent >= 10) return 'Du hast in der letzten Stunde schon 10 Grüße geschrieben 🙂';
  const approved = ev.settings.premoderate ? 0 : 1;
  const r = db.prepare('INSERT INTO greetings (event_id, guest_id, text, photo_id, approved, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(ev.id, g.id, text, photoId, approved, now());
  return { id: Number(r.lastInsertRowid), approved: !!approved };
}

const GSELECT = `SELECT gr.id, gr.text, gr.created_at, gr.approved, gr.hidden, gr.guest_id, COALESCE(g.name, gr.guest_name) AS guest, p.file AS file, p.width, p.height
  FROM greetings gr LEFT JOIN guests g ON g.id = gr.guest_id LEFT JOIN photos p ON p.id = gr.photo_id AND p.hidden = 0`;
export const ownGreetings = (ev: EventRow, g: Guest) => db.prepare(`${GSELECT} WHERE gr.event_id = ? AND gr.guest_id = ? ORDER BY gr.id DESC`).all(ev.id, g.id);
export const publicGreetings = (ev: EventRow) => db.prepare(`${GSELECT} WHERE gr.event_id = ? AND gr.hidden = 0 AND gr.approved = 1 ORDER BY gr.id`).all(ev.id);
export const adminGreetings = (ev: EventRow) => db.prepare(`${GSELECT} WHERE gr.event_id = ? ORDER BY gr.id DESC`).all(ev.id);
export const greetingById = (ev: EventRow, id: number) => db.prepare(`${GSELECT} WHERE gr.event_id = ? AND gr.id = ?`).get(ev.id, id);
export function setGreetingFlags(ev: EventRow, id: number, b: any): boolean {
  if (!db.prepare('SELECT 1 FROM greetings WHERE id = ? AND event_id = ?').get(id, ev.id)) return false;
  if (typeof b?.hidden === 'boolean') db.prepare('UPDATE greetings SET hidden = ? WHERE id = ?').run(Number(b.hidden), id);
  if (typeof b?.approved === 'boolean') db.prepare('UPDATE greetings SET approved = ? WHERE id = ?').run(Number(b.approved), id);
  return true;
}
export const deleteGreeting = (ev: EventRow, id: number) => db.prepare('DELETE FROM greetings WHERE id = ? AND event_id = ?').run(id, ev.id).changes > 0;
export const greetingView = (r: any) => ({ id: r.id, text: r.text, guest: r.guest ?? 'Gast', at: r.created_at, file: r.file ?? null, w: r.width ?? null, h: r.height ?? null,
  approved: !!r.approved, hidden: !!r.hidden });
