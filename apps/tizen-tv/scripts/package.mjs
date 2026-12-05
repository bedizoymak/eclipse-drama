// Builds dist/ and packages it as a signed .wgt:  node scripts/package.mjs [--profile NAME]
// The signing profile must exist (Samsung distributor cert for a real TV; see TV_KURULUM.md). Never commit certificates/passwords.
import path from 'node:path'; import fs from 'node:fs'; import { fileURLToPath } from 'node:url';
import { TIZEN, run, need } from './lib.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pi = process.argv.indexOf('--profile'); const profile = (pi > 0 && process.argv[pi + 1]) || process.env.TIZEN_CERT_PROFILE || 'EclipseDramaTV';
need(TIZEN, 'Tizen Studio CLI kurulu değil. TIZEN_HOME ayarlayın veya Tizen Studio CLI kurun (bkz. TV_KURULUM.md).');
if (run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: root, shell: true }).status !== 0) process.exit(1);
const out = path.join(root, 'out'); fs.mkdirSync(out, { recursive: true });
const r = run(TIZEN, ['package', '-t', 'wgt', '-s', profile, '-o', out, '--', path.join(root, 'dist')]);
if (r.status !== 0) { console.error(`\nPaketleme başarısız. İmza profili "${profile}" var mı?  tizen security-profiles list`); process.exit(1); }
console.log('\nHazır:', fs.readdirSync(out).filter((f) => f.endsWith('.wgt')).map((f) => path.join(out, f)).join(', '));
