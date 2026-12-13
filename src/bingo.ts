// Foto-Bingo: jeder Gast hat eine „Hand“ mit N Aufgaben. Erledigt = Foto mit dieser Aufgabe hochgeladen.
// Aufgaben mit once=1 verschwinden für alle, sobald jemand sie erledigt hat. Spätere Fotos werden noch
// angenommen, Punkte gibt es aber nur für das erste.
import { db, now, cleanTaskText, type EventRow, type Guest } from './db.ts';

export interface HandTask { id: number; text: string; points: number; once: number; by: string | null }

/** Aufgaben, die als erledigt gelten (nur sichtbare, freigegebene Fotos zählen). */
const DONE_BY_GUEST = `SELECT DISTINCT task_id FROM photos WHERE guest_id = ? AND task_id IS NOT NULL AND hidden = 0`;
const DONE_ONCE = `SELECT DISTINCT p.task_id FROM photos p JOIN tasks t ON t.id = p.task_id
  WHERE t.event_id = ? AND t.once = 1 AND p.hidden = 0 AND p.approved = 1`;

function candidates(ev: EventRow, g: Guest, includeSkipped: boolean): number[] {
  return (db.prepare(`SELECT id FROM tasks WHERE event_id = ? AND hidden = 0 AND record IS NULL
      AND id NOT IN (${DONE_BY_GUEST})
      AND id NOT IN (${DONE_ONCE})
      AND id NOT IN (SELECT task_id FROM hand WHERE guest_id = ?)
      ${includeSkipped ? '' : 'AND id NOT IN (SELECT task_id FROM skipped WHERE guest_id = ?)'}`)
    .all(...(includeSkipped ? [ev.id, g.id, ev.id, g.id] : [ev.id, g.id, ev.id, g.id, g.id])) as any[]).map((r) => r.id);
}

function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Räumt ungültige Karten ab (versteckt, von anderen erledigt, selbst erledigt) und füllt bis zur Handgröße auf. */
export function hand(ev: EventRow, g: Guest): HandTask[] {
  db.prepare(`DELETE FROM hand WHERE guest_id = ? AND (
      task_id IN (SELECT id FROM tasks WHERE hidden = 1 OR event_id <> ? OR record IS NOT NULL)
      OR task_id IN (${DONE_BY_GUEST})
      OR task_id IN (${DONE_ONCE}))`).run(g.id, ev.id, g.id, ev.id);
  const have = (db.prepare('SELECT COUNT(*) AS n FROM hand WHERE guest_id = ?').get(g.id) as any).n as number;
  let need = ev.settings.handSize - have;
  if (need > 0) {
    let pool = shuffle(candidates(ev, g, false));
    if (pool.length < need) {
      // Alles schon einmal weggeklickt: übersprungene Aufgaben dürfen wiederkommen
      db.prepare('DELETE FROM skipped WHERE guest_id = ?').run(g.id);
      pool = shuffle(candidates(ev, g, true));
    }
    const ins = db.prepare('INSERT OR IGNORE INTO hand (guest_id, task_id, dealt_at) VALUES (?, ?, ?)');
    for (const id of pool.slice(0, need)) ins.run(g.id, id, now());
  }
  return db.prepare(`SELECT t.id, t.text, t.points, t.once, g.name AS by FROM hand h
      JOIN tasks t ON t.id = h.task_id LEFT JOIN guests g ON g.id = t.guest_id
      WHERE h.guest_id = ? ORDER BY h.dealt_at, t.id`).all(g.id) as unknown as HandTask[];
}

/** Ganze Hand neu ziehen. */
export function reroll(ev: EventRow, g: Guest): HandTask[] {
  const ins = db.prepare('INSERT OR IGNORE INTO skipped (guest_id, task_id) VALUES (?, ?)');
  for (const r of db.prepare('SELECT task_id FROM hand WHERE guest_id = ?').all(g.id) as any[]) ins.run(g.id, r.task_id);
  db.prepare('DELETE FROM hand WHERE guest_id = ?').run(g.id);
  return hand(ev, g);
}

/** Eine einzelne Karte tauschen. */
export function swap(ev: EventRow, g: Guest, taskId: number): HandTask[] {
  const r = db.prepare('DELETE FROM hand WHERE guest_id = ? AND task_id = ?').run(g.id, taskId);
  if (r.changes) db.prepare('INSERT OR IGNORE INTO skipped (guest_id, task_id) VALUES (?, ?)').run(g.id, taskId);
  return hand(ev, g);
}

/** Darf der Gast ein Foto zu dieser Aufgabe hochladen? Liefert die Aufgabe oder einen Fehlertext.
 *  Bei „Nur einmal“-Aufgaben, die schon jemand anderes erledigt hat, wird das Foto trotzdem angenommen
 *  (late = Name des Ersten); Punkte bekommt nur das erste Foto (siehe SCORED). */
export function checkTaskForUpload(ev: EventRow, g: Guest, taskId: number): { id: number; text: string; once: number; record: string | null; unit: string; late: string | null } | string {
  const t = db.prepare('SELECT id, text, once, hidden, record, unit FROM tasks WHERE id = ? AND event_id = ?').get(taskId, ev.id) as any;
  if (!t || t.hidden) return 'Diese Aufgabe gibt es nicht mehr';
  let late: string | null = null;
  if (!t.record && t.once) {
    const first = db.prepare(`SELECT p.guest_id, g.name FROM photos p JOIN guests g ON g.id = p.guest_id
      WHERE p.task_id = ? AND p.hidden = 0 AND p.approved = 1 AND g.blocked = 0 ORDER BY p.id LIMIT 1`).get(taskId) as any;
    if (first && first.guest_id !== g.id) late = first.name;
  }
  return { id: t.id, text: t.text, once: t.once, record: t.record, unit: t.unit, late };
}

/** Gast legt eine Aufgabe an; sie kommt sofort in den Pool der Feier. */
export function guestTask(ev: EventRow, g: Guest, text: unknown): { id: number } | string {
  if (!ev.settings.guestTasks) return 'Eigene Aufgaben sind bei dieser Feier abgeschaltet';
  const t = cleanTaskText(text);
  if (!t) return 'Bitte 3–200 Zeichen';
  if (db.prepare('SELECT 1 FROM tasks WHERE event_id = ? AND lower(text) = lower(?)').get(ev.id, t)) return 'Diese Aufgabe gibt es schon';
  const recent = (db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE guest_id = ? AND created_at > ?`).get(g.id, new Date(Date.now() - 3600_000).toISOString()) as any).n;
  if (recent >= 10) return 'Du hast in der letzten Stunde schon 10 Aufgaben angelegt – kurz durchatmen 🙂';
  const r = db.prepare('INSERT INTO tasks (event_id, text, points, once, guest_id, source, created_at) VALUES (?, ?, 1, 0, ?, ?, ?)').run(ev.id, t, g.id, 'Gast', now());
  return { id: Number(r.lastInsertRowid) };
}

/** Wertende Paare (Gast, Aufgabe): normale Aufgaben je Gast einmal; bei „Nur einmal“ nur das erste Foto;
 *  bei Rekorden nur der Rekordhalter (bester Wert, bei Gleichstand der Frühere). Fällt das wertende Foto weg
 *  (ausgeblendet, Gast gesperrt), rückt das nächste nach. */
const SCORED = `
  SELECT DISTINCT p.guest_id, p.task_id FROM photos p JOIN tasks t ON t.id = p.task_id
   WHERE p.event_id = $ev AND t.record IS NULL AND t.once = 0 AND p.hidden = 0 AND p.approved = 1 AND p.guest_id IS NOT NULL
  UNION
  SELECT guest_id, task_id FROM (
    SELECT p.guest_id, p.task_id, ROW_NUMBER() OVER (PARTITION BY p.task_id ORDER BY
      CASE WHEN t.record = 'min' THEN p.value END ASC, CASE WHEN t.record = 'max' THEN p.value END DESC, p.id) AS rn
    FROM photos p JOIN tasks t ON t.id = p.task_id JOIN guests gg ON gg.id = p.guest_id
    WHERE p.event_id = $ev AND p.hidden = 0 AND p.approved = 1 AND gg.blocked = 0
      AND ((t.record IS NOT NULL AND p.value IS NOT NULL) OR (t.record IS NULL AND t.once = 1))
  ) WHERE rn = 1`;

/** Rangliste: Punkte = Summe der Punkte aller erledigten Aufgaben (je Aufgabe einmal) plus gehaltene Rekorde. */
export function leaderboard(ev: EventRow, limit = 20) {
  return db.prepare(`SELECT g.id, g.name, SUM(t.points) AS points, COUNT(*) AS tasks FROM (${SCORED}) d
    JOIN guests g ON g.id = d.guest_id JOIN tasks t ON t.id = d.task_id
    WHERE g.blocked = 0
    GROUP BY g.id ORDER BY points DESC, tasks DESC, MIN(g.id) LIMIT $limit`).all({ ev: ev.id, limit });
}

export function guestStats(ev: EventRow, g: Guest) {
  const s = db.prepare(`SELECT COUNT(*) AS photos FROM photos WHERE guest_id = ?`).get(g.id) as any;
  const p = db.prepare(`SELECT COALESCE(SUM(t.points), 0) AS points, COUNT(*) AS tasks FROM (${SCORED}) d
    JOIN tasks t ON t.id = d.task_id WHERE d.guest_id = $g`).get({ ev: ev.id, g: g.id }) as any;
  return { photos: s.photos, points: p.points, tasks: p.tasks };
}

/** Bestes Rekordfoto einer Aufgabe (oder null). */
export function recordBest(taskId: number, dir: string): any {
  return db.prepare(`SELECT p.id, p.value, p.file, p.guest_id, g.name AS guest, p.comment FROM photos p
    JOIN guests g ON g.id = p.guest_id
    WHERE p.task_id = ? AND p.hidden = 0 AND p.approved = 1 AND p.value IS NOT NULL AND g.blocked = 0
    ORDER BY p.value ${dir === 'min' ? 'ASC' : 'DESC'}, p.id ASC LIMIT 1`).get(taskId) ?? null;
}

/** Alle Rekord-Aufgaben der Feier mit aktuellem Rekord (für die „Rekord-Jagd“). */
export function records(ev: EventRow, g: Guest | null) {
  return (db.prepare(`SELECT id, text, points, record, unit FROM tasks WHERE event_id = ? AND hidden = 0 AND record IS NOT NULL ORDER BY id`).all(ev.id) as any[])
    .map((t) => {
      const b = recordBest(t.id, t.record);
      return { id: t.id, text: t.text, points: t.points, dir: t.record, unit: t.unit,
        best: b ? { value: b.value, guest: b.guest, file: b.file, mine: !!g && b.guest_id === g.id, comment: b.comment } : null };
    });
}
