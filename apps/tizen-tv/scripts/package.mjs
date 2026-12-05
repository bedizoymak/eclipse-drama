// Builds dist/ and packages it as a .wgt:
//   node scripts/package.mjs [--profile NAME]   signed (profile must exist; Samsung distributor cert for a real TV, see TV_KURULUM.md)
//   node scripts/package.mjs --unsigned          plain zip, NOT installable on a retail TV until re-signed
// Never commit certificates/passwords.
import path from 'node:path'; import fs from 'node:fs'; import { fileURLToPath } from 'node:url';
import { TIZEN, run, need } from './lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pi = process.argv.indexOf('--profile');
const profile = (pi > 0 && process.argv[pi + 1]) || process.env.TIZEN_CERT_PROFILE || 'EclipseDramaTV';
const unsigned = process.argv.includes('--unsigned');
if (!unsigned) need(TIZEN, 'Tizen Studio CLI kurulu değil. TIZEN_HOME ayarlayın (bkz. TV_KURULUM.md). İmzasız paket için: --unsigned');

if (run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: root, shell: true }).status !== 0) process.exit(1);
const out = path.join(root, 'out'); fs.mkdirSync(out, { recursive: true });

if (unsigned) {
  const f = path.join(out, 'EclipseDrama-unsigned.wgt'); fs.rmSync(f, { force: true });
  if (run(process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar', ['-a', '-c', '-f', f, '-C', path.join(root, 'dist'), '.']).status !== 0) process.exit(1);
  console.log("\nİmzasız paket: " + f + " (TV'ye kurulamaz; Samsung sertifikası ile imzalanmalı)");
  process.exit(0);
}
const r = run(TIZEN, ['package', '-t', 'wgt', '-s', profile, '-o', out, '--', path.join(root, 'dist')]);
if (r.status !== 0) { console.error(`\nPaketleme başarısız. İmza profili "${profile}" var mı?  tizen security-profiles list`); process.exit(1); }
console.log('\nHazır:', fs.readdirSync(out).filter((f) => f.endsWith('.wgt')).map((f) => path.join(out, f)).join(', '));
