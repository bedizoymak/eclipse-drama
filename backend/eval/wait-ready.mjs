// node eval/wait-ready.mjs <dramaId> <minReady> <maxSeconds>
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const S = 'https://drama.eclipsemuhendislik.com';
const pw = fs.readFileSync(path.join(here, '..', '.prod-password.txt'), 'utf8').trim();
const T = (await (await fetch(S + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) })).json()).token;
const [id, min, max] = process.argv.slice(2); const t0 = Date.now();
for (;;) {
  const a = (await (await fetch(`${S}/dramas/${id}/subtitle-ai`, { headers: { authorization: 'Bearer ' + T } })).json()).episodes;
  const ready = a.filter((e) => e.status === 'awaiting_external').map((e) => e.num), done = a.filter((e) => e.status === 'done').length;
  console.log(`${Math.round((Date.now() - t0) / 1000)}s raw-ready(not yet translated): ${ready.length} [${ready.slice(0, 12).join(',')}] done: ${done} running: ${a.filter((e) => e.status === 'running').map((e) => e.num).join(',')} failed: ${a.filter((e) => e.status === 'failed').map((e) => e.num + ':' + e.error).join(',')}`);
  if (ready.length >= +min || Date.now() - t0 > +max * 1000) break;
  await new Promise((r) => setTimeout(r, 25000));
}
