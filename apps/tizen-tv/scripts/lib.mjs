import { spawnSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
export const TIZEN_HOME = process.env.TIZEN_HOME || path.join(os.homedir(), 'tizen-studio');
export const TIZEN = path.join(TIZEN_HOME, 'tools', 'ide', 'bin', process.platform === 'win32' ? 'tizen.bat' : 'tizen');
export const SDB = path.join(TIZEN_HOME, 'tools', process.platform === 'win32' ? 'sdb.exe' : 'sdb');
export const APP_ID = 'EclDramaTV.EclipseDrama';
export function run(cmd, args, opt = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell: cmd.endsWith('.bat'), ...opt });
  if (r.stdout) process.stdout.write(r.stdout); if (r.stderr) process.stderr.write(r.stderr);
  return r;
}
export const need = (p, hint) => { if (!fs.existsSync(p)) { console.error(`Bulunamadı: ${p}\n${hint}`); process.exit(2); } };
