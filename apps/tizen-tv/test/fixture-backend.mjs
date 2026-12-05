// Starts a real local backend (repo ../../backend) on temp dirs seeded with vertical 720x1280 test episodes + Turkish WebVTT.
// Usage: import { startBackend } from './fixture-backend.mjs'
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../backend');
export const PASSWORD = 'tv-test-password';
export async function startBackend(port = 18700 + Math.floor(Math.random() * 200), { episodes = 3, seconds = 14 } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-tv-')); const inbox = path.join(tmp, 'inbox'); const dir = path.join(inbox, 'Test Dizisi');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= episodes; i++) {
    const n = String(i).padStart(2, '0');
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=720x1280:rate=24:duration=${seconds}`, '-f', 'lavfi', '-i', `sine=frequency=${300 + i * 100}:duration=${seconds}`, '-vf', `hue=h=${i * 70}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '24', '-c:a', 'aac', '-shortest', path.join(dir, `Bolum ${n}.mp4`)]);
    let vtt = 'WEBVTT\n\n'; for (let s = 0; s < seconds; s += 4) vtt += `00:00:${String(s).padStart(2, '0')}.000 --> 00:00:${String(s + 3).padStart(2, '0')}.000\nBölüm ${i} — altyazı ${s / 4 + 1}: ÇĞİÖŞÜ çğıöşü\n\n`;
    fs.writeFileSync(path.join(dir, `Bolum ${n}.vtt`), vtt);
  }
  const base = `http://localhost:${port}`;
  const server = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, PORT: String(port), PUBLIC_BASE_URL: base, DATA_DIR: path.join(tmp, 'data'), MEDIA_DIR: path.join(tmp, 'media'), INBOX_DIR: inbox, ACCESS_PASSWORD: PASSWORD, IMPORT_ALLOW_LOCAL: '1' }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/health')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 200)); }
  const { token } = await (await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) })).json();
  const imp = await (await fetch(base + '/imports', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ url: 'folder:Test Dizisi' }) })).json();
  const id = imp.job?.id; for (let i = 0; i < 150; i++) { const j = (await (await fetch(`${base}/imports/${id}`, { headers: { authorization: 'Bearer ' + token } })).json()).job; if (j.status === 'done') break; if (j.status === 'failed') throw new Error('import failed ' + j.error); await new Promise((r) => setTimeout(r, 400)); }
  return { base, token, stop: () => { server.kill(); setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ } }, 800); } };
}
