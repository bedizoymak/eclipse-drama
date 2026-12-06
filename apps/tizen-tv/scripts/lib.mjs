import { spawnSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
// Tizen Studio may live in ~/tizen-studio or C:\tizen-studio; TIZEN_HOME wins when set.
const homes = [process.env.TIZEN_HOME, path.join(os.homedir(), 'tizen-studio'), process.platform === 'win32' ? 'C:\\tizen-studio' : null].filter(Boolean);
export const TIZEN_HOME = homes.find((h) => fs.existsSync(path.join(h, 'tools'))) || homes[0];
export const TIZEN = path.join(TIZEN_HOME, 'tools', 'ide', 'bin', process.platform === 'win32' ? 'tizen.bat' : 'tizen');
export const SDB = path.join(TIZEN_HOME, 'tools', process.platform === 'win32' ? 'sdb.exe' : 'sdb');
export const APP_ID = 'EclDramaTV.EclipseDrama';
/** Final signed package name (no spaces: `tizen install -n` fails on the TV with spaces). */
export const WGT_NAME = 'EclipseDrama.wgt';
// The Tizen CLI (Java) misdetects Windows under a Turkish locale ('Windows'.toUpperCase() -> 'WİNDOWS'),
// so password-protected profiles crash with a NullPointerException. Force an English locale for it.
const JAVA_EN = '-Duser.language=en -Duser.country=US';
export function run(cmd, args, opt = {}) {
  const shell = cmd.endsWith('.bat') || cmd.endsWith('.cmd');
  const env = cmd === TIZEN ? { ...process.env, JAVA_TOOL_OPTIONS: [process.env.JAVA_TOOL_OPTIONS, JAVA_EN].filter(Boolean).join(' ') } : process.env;
  // With shell:true Node joins args unquoted: quote anything with spaces.
  const a = shell ? args.map((x) => (/\s/.test(x) && !/^".*"$/.test(x) ? `"${x}"` : x)) : args;
  const r = spawnSync(shell && /\s/.test(cmd) ? `"${cmd}"` : cmd, a, { encoding: 'utf8', shell, env, ...opt });
  if (r.stdout) process.stdout.write(r.stdout); if (r.stderr) process.stderr.write(r.stderr);
  return r;
}
export const need = (p, hint) => { if (!fs.existsSync(p)) { console.error(`Bulunamadı: ${p}\n${hint}`); process.exit(2); } };
