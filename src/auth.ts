// Verwaltungs-Konten (scrypt), Sitzungen und Login-Bremse.
import crypto from 'node:crypto';
import { db, now, sha256, randomToken } from './db.ts';

export const MIN_PW = 10;
export const NAME_RE = /^[A-Za-z0-9._-]{2,32}$/;

export const hashPassword = (pw: string): string => {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${crypto.scryptSync(pw, salt, 64).toString('base64')}`;
};
const DUMMY = `scrypt$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(64).toString('base64')}`;

export function verifyAdmin(name: string, pw: string): boolean {
  const rec = db.prepare('SELECT hash FROM admins WHERE name = ?').get(name) as any;
  const [, salt, hash] = (rec?.hash ?? DUMMY).split('$');
  const calc = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), 64);
  return crypto.timingSafeEqual(calc, Buffer.from(hash, 'base64')) && !!rec;
}
export function setAdmin(name: string, pw: string): string | null {
  if (!NAME_RE.test(name)) return 'Name: 2–32 Zeichen aus Buchstaben, Ziffern, . _ -';
  if (pw.length < MIN_PW) return `Passwort: mindestens ${MIN_PW} Zeichen`;
  db.prepare(`INSERT INTO admins (name, hash, created_at) VALUES (?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET hash = excluded.hash`).run(name, hashPassword(pw), now());
  db.prepare('DELETE FROM admin_sessions WHERE name = ?').run(name);
  return null;
}
export const deleteAdmin = (name: string) => {
  db.prepare('DELETE FROM admins WHERE name = ?').run(name);
  db.prepare('DELETE FROM admin_sessions WHERE name = ?').run(name);
};
export const listAdmins = () => db.prepare(`SELECT a.name, a.created_at, e.slug FROM admins a LEFT JOIN events e ON e.id = a.event_id ORDER BY a.event_id IS NOT NULL, a.name`).all();

const SESSION_MS = 14 * 24 * 3600 * 1000;
export function createAdminSession(name: string): { token: string; maxAge: number } {
  const token = randomToken(32);
  db.prepare('DELETE FROM admin_sessions WHERE exp < ?').run(Date.now());
  db.prepare('INSERT INTO admin_sessions (token_hash, name, exp) VALUES (?, ?, ?)').run(sha256(token), name, Date.now() + SESSION_MS);
  return { token, maxAge: SESSION_MS / 1000 };
}
/** Angemeldetes Konto. eventId = null: Verwaltung (alles); sonst Gastgeber genau dieser Feier. */
export interface AdminInfo { name: string; eventId: number | null }
export function adminBySession(token: string | undefined): AdminInfo | null {
  if (!token) return null;
  const s = db.prepare('SELECT name, exp FROM admin_sessions WHERE token_hash = ?').get(sha256(token)) as any;
  if (!s || s.exp < Date.now()) return null;
  const a = db.prepare('SELECT name, event_id FROM admins WHERE name = ?').get(s.name) as any;
  return a ? { name: a.name, eventId: a.event_id ?? null } : null;
}

/* ---------- Gastgeber-Zugänge (je Feier) ---------- */
export const newPassword = (): string => crypto.randomBytes(9).toString('base64url'); // 12 Zeichen
export const listHosts = (eventId: number) => db.prepare('SELECT name, created_at FROM admins WHERE event_id = ? ORDER BY name').all(eventId);
export function createHost(eventId: number, name: unknown): { name: string; password: string } | string {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!NAME_RE.test(n)) return 'Benutzername: 2–32 Zeichen aus Buchstaben, Ziffern, . _ -';
  if (db.prepare('SELECT 1 FROM admins WHERE lower(name) = lower(?)').get(n)) return 'Diesen Benutzernamen gibt es schon';
  const password = newPassword();
  db.prepare('INSERT INTO admins (name, hash, created_at, event_id) VALUES (?, ?, ?, ?)').run(n, hashPassword(password), now(), eventId);
  return { name: n, password };
}
export function resetHost(eventId: number, name: string): { password: string } | string {
  if (!db.prepare('SELECT 1 FROM admins WHERE name = ? AND event_id = ?').get(name, eventId)) return 'Zugang nicht gefunden';
  const password = newPassword();
  db.prepare('UPDATE admins SET hash = ? WHERE name = ?').run(hashPassword(password), name);
  db.prepare('DELETE FROM admin_sessions WHERE name = ?').run(name);
  return { password };
}
export function deleteHost(eventId: number, name: string): boolean {
  const r = db.prepare('DELETE FROM admins WHERE name = ? AND event_id = ?').run(name, eventId);
  db.prepare('DELETE FROM admin_sessions WHERE name = ?').run(name);
  return r.changes > 0;
}
export const endAdminSession = (token: string | undefined) => { if (token) db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(sha256(token)); };

/* ---------- Login-Bremse (pro IP und Bereich) ---------- */
const fails = new Map<string, { n: number; until: number }>();
export function blocked(key: string): number {
  const f = fails.get(key);
  return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0;
}
export function failed(key: string, freeTries = 5): void {
  const f = fails.get(key) ?? { n: 0, until: 0 };
  f.n++;
  if (f.n >= freeTries) f.until = Date.now() + Math.min(900, 20 * 2 ** (f.n - freeTries)) * 1000;
  fails.set(key, f);
}
export const succeeded = (key: string) => { fails.delete(key); };
setInterval(() => { const t = Date.now(); for (const [k, v] of fails) if (v.until < t - 3600_000) fails.delete(k); }, 600_000).unref();
