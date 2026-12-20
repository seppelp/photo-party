// Foto-Bingo: jeder Gast hat eine „Hand“ mit N Aufgaben. Erledigt = Foto mit dieser Aufgabe hochgeladen.
// Aufgaben mit once=1 verschwinden für alle, sobald jemand sie erledigt hat. Spätere Fotos werden noch
// angenommen, Punkte gibt es aber nur für das erste.
import { db, now, cleanTaskText, nameKey, type EventRow, type Guest } from './db.ts';
import { similarity } from './ocr.ts';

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

/** „Foto mit …“: je Paar zählt nur das erste sichtbare Foto (fällt es weg, rückt das nächste nach). */
const FIRST_PAIRS = `
  SELECT guest_id, person_guest_id FROM (
    SELECT p.guest_id, p.person_guest_id, ROW_NUMBER() OVER (PARTITION BY p.pair_key ORDER BY p.id) AS rn
    FROM photos p JOIN guests gg ON gg.id = p.guest_id
    WHERE p.event_id = $ev AND p.pair_key IS NOT NULL AND p.hidden = 0 AND p.approved = 1 AND gg.blocked = 0
  ) WHERE rn = 1`;

/** Punkte je (Gast, erledigte Sache): Aufgaben/Rekorde aus SCORED; bei „Foto mit …“ bekommen beide Punkte, je Paar
 *  einmal (kind = 'pictured' – fotografiert worden – zählt nicht als erledigte Aufgabe). */
const POINTS = `
  SELECT d.guest_id, t.points AS pts, 'task' AS kind FROM (${SCORED}) d JOIN tasks t ON t.id = d.task_id
  UNION ALL
  SELECT guest_id, $pp, 'person' FROM (${FIRST_PAIRS})
  UNION ALL
  SELECT person_guest_id, $pp, 'pictured' FROM (${FIRST_PAIRS}) WHERE person_guest_id IS NOT NULL
  UNION ALL
  SELECT guest_id, pts, 'challenge' FROM (SELECT DISTINCT p.guest_id, c.id AS cid, c.points AS pts FROM photos p
    JOIN challenges c ON c.id = p.challenge_id
    WHERE p.event_id = $ev AND p.hidden = 0 AND p.approved = 1 AND p.guest_id IS NOT NULL)
  UNION ALL
  SELECT guest_id, $cp, 'card' FROM (SELECT DISTINCT p.guest_id, p.card_key FROM photos p
    WHERE p.event_id = $ev AND p.card_key IS NOT NULL AND p.hidden = 0 AND p.approved = 1 AND p.guest_id IS NOT NULL)`;

/** Rangliste: erledigte Aufgaben (je Aufgabe einmal), gehaltene Rekorde und fotografierte Personen. */
export function leaderboard(ev: EventRow, limit = 20) {
  return db.prepare(`SELECT g.id, g.name, g.avatar, SUM(x.pts) AS points, SUM(x.kind <> 'pictured') AS tasks FROM (${POINTS}) x
    JOIN guests g ON g.id = x.guest_id
    WHERE g.blocked = 0
    GROUP BY g.id ORDER BY points DESC, tasks DESC, MIN(g.id) LIMIT $limit`).all({ ev: ev.id, pp: ev.settings.personPoints, cp: ev.settings.cardPoints, limit });
}

/** Tisch-Rangliste: Summe der Punkte aller Gäste eines Tisches (gesperrte zählen nicht). */
export function teamLeaderboard(ev: EventRow) {
  const pts = new Map((db.prepare(`SELECT g.team AS team, SUM(x.pts) AS points FROM (${POINTS}) x JOIN guests g ON g.id = x.guest_id
    WHERE g.blocked = 0 AND g.team IS NOT NULL GROUP BY g.team`).all({ ev: ev.id, pp: ev.settings.personPoints, cp: ev.settings.cardPoints }) as any[]).map((r) => [r.team, r.points]));
  const members = new Map((db.prepare(`SELECT team, COUNT(*) AS n FROM guests WHERE event_id = ? AND blocked = 0 AND team IS NOT NULL GROUP BY team`)
    .all(ev.id) as any[]).map((r) => [r.team, r.n]));
  return ev.settings.tables.map((t) => ({ team: t, points: pts.get(t) ?? 0, members: members.get(t) ?? 0 }))
    .sort((a, b) => b.points - a.points || b.members - a.members || a.team.localeCompare(b.team, 'de'));
}

export function guestStats(ev: EventRow, g: Guest) {
  const s = db.prepare(`SELECT COUNT(*) AS photos FROM photos WHERE guest_id = ?`).get(g.id) as any;
  const p = db.prepare(`SELECT COALESCE(SUM(x.pts), 0) AS points, COALESCE(SUM(x.kind <> 'pictured'), 0) AS tasks, COALESCE(SUM(x.kind = 'pictured'), 0) AS pictured FROM (${POINTS}) x WHERE x.guest_id = $g`)
    .get({ ev: ev.id, pp: ev.settings.personPoints, cp: ev.settings.cardPoints, g: g.id }) as any;
  return { photos: s.photos, points: p.points, tasks: p.tasks, pictured: p.pictured };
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

/* ---------- Personen-Aufgaben: „Mach ein Foto mit …“ ----------
   Pool = alle angemeldeten, nicht gesperrten Gäste der Feier (gleiche Namen zählen als eine Person), ohne einen selbst.
   Jeder Gast sieht personTasks Namen, tauschen geht nicht. Jedes Paar gibt es nur einmal: Hat Anna mit Ben ein Foto,
   bekommt weder Anna Ben noch Ben Anna noch einmal vorgeschlagen; beide bekommen dafür einmal Punkte.
   Bevorzugt kommen Personen, die bisher selten fotografiert oder ausgeteilt wurden – damit möglichst jeder drankommt. */
export interface PersonCard { key: string; name: string; avatar: string | null }

export const pairKey = (a: string, b: string) => [a, b].sort().join('|');

/** key -> { Anzeigename, Gast-ID (bei gleichen Namen der zuerst angemeldete) }. forHand: ohne als „nicht mehr da“
 *  gemeldete Personen und ohne die, die dieser Gast selbst gemeldet hat. */
function personPool(ev: EventRow, g: Guest, forHand = false): Map<string, { name: string; id: number; avatar: string | null }> {
  const pool = new Map<string, { name: string; id: number; avatar: string | null }>();
  const me = nameKey(g.name);
  for (const r of db.prepare('SELECT id, name, avatar FROM guests WHERE event_id = ? AND blocked = 0 ORDER BY id').all(ev.id) as any[]) {
    const k = nameKey(r.name);
    const cur = pool.get(k);
    if (k && k !== me && !cur) pool.set(k, { name: r.name.replace(/\s+/g, ' ').trim(), id: r.id, avatar: r.avatar ?? null });
    else if (cur && !cur.avatar && r.avatar) cur.avatar = r.avatar;   // gleiches Name, anderes Gerät mit Selfie
  }
  if (forHand) {
    const gone = goneState(ev);
    for (const k of [...pool.keys()]) if (gone.gone.has(k) || gone.byReporter.get(g.id)?.has(k)) pool.delete(k);
  }
  return pool;
}

/* ---------- „Nicht mehr da“ ----------
   Gäste können eine vorgeschlagene Person als nicht mehr auf der Feier melden. Eine Meldung zählt nur, solange sie
   neuer ist als das letzte Lebenszeichen der Person (App benutzt oder mit ihr fotografiert) – taucht sie wieder auf,
   ist sie automatisch zurück. Ab goneReports gültigen Meldungen verschiedener Gäste fällt sie für alle aus der Liste. */
function lastActivity(ev: EventRow): Map<string, string> {
  const last = new Map<string, string>();
  const bump = (k: string, t: string) => { if (t && (!last.has(k) || t > last.get(k)!)) last.set(k, t); };
  for (const r of db.prepare('SELECT name, last_seen FROM guests WHERE event_id = ?').all(ev.id) as any[]) bump(nameKey(r.name), r.last_seen);
  for (const r of db.prepare('SELECT person_key AS k, MAX(created_at) AS t FROM photos WHERE event_id = ? AND person_key IS NOT NULL GROUP BY person_key').all(ev.id) as any[]) bump(r.k, r.t);
  return last;
}

export function goneState(ev: EventRow): { counts: Map<string, number>; gone: Set<string>; byReporter: Map<number, Set<string>> } {
  const last = lastActivity(ev);
  const counts = new Map<string, number>(), byReporter = new Map<number, Set<string>>();
  for (const r of db.prepare(`SELECT pg.person_key AS k, pg.reporter_id AS rid, pg.created_at AS t FROM person_gone pg
      JOIN guests gg ON gg.id = pg.reporter_id WHERE pg.event_id = ? AND gg.blocked = 0`).all(ev.id) as any[]) {
    if (r.t <= (last.get(r.k) ?? '')) continue;            // Person war danach noch aktiv – Meldung verfallen
    counts.set(r.k, (counts.get(r.k) ?? 0) + 1);
    if (!byReporter.has(r.rid)) byReporter.set(r.rid, new Set());
    byReporter.get(r.rid)!.add(r.k);
  }
  const gone = new Set([...counts].filter(([, n]) => n >= ev.settings.goneReports).map(([k]) => k));
  return { counts, gone, byReporter };
}

/** Gast meldet eine Person als nicht mehr da; sie verschwindet sofort aus seiner eigenen Liste. */
export function reportGone(ev: EventRow, g: Guest, key: string): boolean {
  if (!personPool(ev, g).has(key)) return false;
  db.prepare('INSERT OR REPLACE INTO person_gone (event_id, person_key, reporter_id, created_at) VALUES (?, ?, ?, ?)').run(ev.id, key, g.id, now());
  db.prepare('DELETE FROM person_hand WHERE guest_id = ? AND person_key = ?').run(g.id, key);
  return true;
}

/** Verwaltung: Meldungen zu einer Person zurücksetzen. */
export const clearGone = (ev: EventRow, key: string) => db.prepare('DELETE FROM person_gone WHERE event_id = ? AND person_key = ?').run(ev.id, key);

/** Mit wem hat dieser Gast schon ein gemeinsames Foto – egal wer fotografiert hat? */
function pairedWith(ev: EventRow, g: Guest): Set<string> {
  const me = nameKey(g.name), out = new Set<string>();
  for (const r of db.prepare(`SELECT DISTINCT pair_key FROM photos WHERE event_id = ? AND pair_key IS NOT NULL AND hidden = 0`).all(ev.id) as any[]) {
    const [x, y] = String(r.pair_key).split('|');
    if (x === me) out.add(y); else if (y === me) out.add(x);
  }
  return out;
}

export function personHand(ev: EventRow, g: Guest): { persons: PersonCard[]; pool: number } {
  const n = ev.settings.personTasks;
  const pool = personPool(ev, g, true);
  if (!n) return { persons: [], pool: pool.size };
  const paired = pairedWith(ev, g);
  const held = (db.prepare('SELECT person_key AS k FROM person_hand WHERE guest_id = ? ORDER BY dealt_at, rowid').all(g.id) as any[]).map((r) => r.k as string);
  const del = db.prepare('DELETE FROM person_hand WHERE guest_id = ? AND person_key = ?');
  const keep: string[] = [];
  for (const k of held) { if (pool.has(k) && !paired.has(k) && keep.length < n) keep.push(k); else del.run(g.id, k); }
  if (keep.length < n) {
    const weight = new Map<string, number>();
    for (const r of db.prepare(`SELECT person_key AS k, COUNT(*) AS n FROM photos WHERE event_id = ? AND person_key IS NOT NULL AND hidden = 0 GROUP BY person_key`).all(ev.id) as any[]) weight.set(r.k, (weight.get(r.k) ?? 0) + r.n);
    for (const r of db.prepare(`SELECT h.person_key AS k, COUNT(*) AS n FROM person_hand h JOIN guests gg ON gg.id = h.guest_id WHERE gg.event_id = ? GROUP BY h.person_key`).all(ev.id) as any[]) weight.set(r.k, (weight.get(r.k) ?? 0) + r.n);
    const cand = shuffle([...pool.keys()].filter((k) => !keep.includes(k) && !paired.has(k)))
      .sort((a, b) => (weight.get(a) ?? 0) - (weight.get(b) ?? 0));
    const ins = db.prepare('INSERT OR REPLACE INTO person_hand (guest_id, person_key, dealt_at) VALUES (?, ?, ?)');
    for (const k of cand.slice(0, n - keep.length)) { ins.run(g.id, k, now()); keep.push(k); }
  }
  return { persons: keep.map((k) => ({ key: k, name: pool.get(k)!.name, avatar: pool.get(k)!.avatar })), pool: pool.size };
}

/** Foto mit dieser Person zulässig? again = dieses Paar hat schon ein gemeinsames Foto (keine Punkte mehr). */
export function checkPersonForUpload(ev: EventRow, g: Guest, raw: string): { name: string; key: string; guestId: number; pairKey: string; again: boolean } | string {
  const key = nameKey(raw), me = nameKey(g.name);
  if (key === me) return 'Ein Foto mit dir selbst zählt leider nicht 😉';
  const p = personPool(ev, g).get(key);
  if (!p) return 'Diese Person ist nicht (mehr) auf der Feier angemeldet';
  return { name: p.name, key, guestId: p.id, pairKey: pairKey(me, key), again: pairedWith(ev, g).has(key) };
}

/* ---------- Analoge Fotoaufgaben (Karten auf den Tischen) ---------- */
/** Gleiche Karte = gleicher Schlüssel: Groß/klein, Leer- und Satzzeichen egal; „Nr. 7“, „#07“ und „7“ sind dieselbe Karte. */
export function cardKey(text: string): string {
  const k = text.replace(/ß/g, 'ss').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const m = /^(?:nr|no|nummer|karte|aufgabe)?0*(\d+)$/.exec(k);
  return m ? m[1] || '0' : k;
}
/** Karte fürs Hochladen prüfen: null = leer; again = dieser Gast hat die Karte schon (Foto ja, Punkte nein). */
export function cardForUpload(ev: EventRow, g: Guest, raw: string): { text: string; key: string; again: boolean } | null {
  const text = raw.replace(/\s+/g, ' ').trim().slice(0, 60);
  let key = cardKey(text);
  if (!text || !key) return null;
  // Vorgelesener oder abgetippter Text weicht oft leicht ab („Brautigam“, fehlendes Wort): sehr ähnliche Texte = dieselbe Karte
  if (!/^\d+$/.test(key) && key.length >= 8) {
    const keys = (db.prepare('SELECT DISTINCT card_key AS k FROM photos WHERE event_id = ? AND card_key IS NOT NULL').all(ev.id) as any[]).map((r) => r.k as string);
    if (!keys.includes(key)) {
      let best = '', score = 0;
      for (const k of keys) if (k.length >= 8) { const s = similarity(key, k); if (s > score) { score = s; best = k; } }
      if (score >= 0.85) key = best;
    }
  }
  const again = !!db.prepare('SELECT 1 FROM photos WHERE event_id = ? AND guest_id = ? AND card_key = ? AND hidden = 0 LIMIT 1').get(ev.id, g.id, key);
  return { text, key, again };
}
