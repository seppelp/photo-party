// Verwaltungs-Konten auf der Kommandozeile:
//   node src/cli.ts add <name>        (fragt das Passwort ab oder liest PARTY_PW)
//   node src/cli.ts del <name>
//   node src/cli.ts list
import readline from 'node:readline';
import { setAdmin, deleteAdmin, listAdmins } from './auth.ts';

const [cmd, name] = process.argv.slice(2);

async function askPassword(): Promise<string> {
  if (process.env.PARTY_PW) return process.env.PARTY_PW;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const out = process.stdout.write.bind(process.stdout);
  let muted = false;
  (process.stdout as any).write = (s: any, ...a: any[]) => (muted && typeof s === 'string' && !s.includes('Passwort') ? true : out(s, ...a));
  const ask = (q: string) => new Promise<string>((r) => { rl.question(q, (v) => r(v)); muted = true; });
  const a = await ask('Passwort: '); muted = false; out('\n');
  const b = await ask('Wiederholen: '); muted = false; out('\n');
  rl.close();
  (process.stdout as any).write = out;
  if (a !== b) { console.error('Passwörter stimmen nicht überein'); process.exit(1); }
  return a;
}

if (cmd === 'add' && name) {
  const err = setAdmin(name, await askPassword());
  if (err) { console.error(err); process.exit(1); }
  console.log(`Konto ${name} gespeichert.`);
} else if (cmd === 'del' && name) {
  deleteAdmin(name); console.log(`Konto ${name} gelöscht.`);
} else if (cmd === 'list') {
  for (const a of listAdmins() as any[]) console.log(`${a.name}\t${a.slug ? `Gastgeber von ${a.slug}` : 'Verwaltung'}\t${a.created_at}`);
} else {
  console.log('Verwendung: node src/cli.ts add|del <name> | list');
  process.exit(cmd ? 1 : 0);
}
