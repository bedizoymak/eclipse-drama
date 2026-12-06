// Installs + launches the .wgt on a Samsung TV over LAN:  node scripts/deploy.mjs <TV_IP> [--no-launch]
// TV must be in Developer Mode with this PC's IP set (see TV_KURULUM.md).
import path from 'node:path'; import fs from 'node:fs'; import { fileURLToPath } from 'node:url';
import { TIZEN, SDB, APP_ID, WGT_NAME, run, need } from './lib.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ip = process.argv[2]; if (!ip || ip.startsWith('--')) { console.error('Kullanım: node scripts/deploy.mjs <TV_IP> [--no-launch]'); process.exit(2); }
need(SDB, 'Tizen Studio kurulu değil.'); const out = path.join(root, 'out');
// Only the signed package can be installed on a retail TV (never pick EclipseDrama-unsigned.wgt).
const wgt = fs.existsSync(path.join(out, WGT_NAME)) ? WGT_NAME : null;
if (!wgt) { console.error(`out/${WGT_NAME} yok. Önce imzalı paketi üretin: npm run wgt`); process.exit(2); }
run(SDB, ['connect', ip]); const d = run(SDB, ['devices']);
const line = (d.stdout || '').split('\n').find((l) => l.startsWith(ip)); if (!line || /offline|unauthorized/.test(line)) { console.error(`TV'ye bağlanılamadı (${ip}). Developer Mode açık mı, PC IP'si TV'ye girildi mi?`); process.exit(1); }
const target = line.split(/\s+/)[0];
// No uninstall first: installing over the app keeps its login and settings (uninstall would wipe localStorage).
const inst = run(TIZEN, ['install', '-n', wgt, '-s', target, '--', out]); if (inst.status !== 0) { console.error('Kurulum başarısız (çoğunlukla sertifika/DUID uyumsuzluğu: TV_KURULUM.md "Sorun giderme").'); process.exit(1); }
if (!process.argv.includes('--no-launch')) run(TIZEN, ['run', '-p', APP_ID, '-s', target]);
