// Dumps raw Whisper lines of episodes (awaiting_external) as compact text for external editing.
//   node eval/pull-raw.mjs <dramaId> <from> <to>
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const S = 'https://drama.eclipsemuhendislik.com';
const pw = fs.readFileSync(path.join(here, '..', '.prod-password.txt'), 'utf8').trim();
const T = (await (await fetch(S + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) })).json()).token;
const j = async (p) => (await fetch(S + p, { headers: { authorization: 'Bearer ' + T } })).json();
const [id, a, b] = process.argv.slice(2);
for (let n = +a; n <= +b; n++) {
  const r = await j(`/dramas/${id}/episodes/${n}/subtitle-ai`);
  console.log(`=== EP ${n} (${r.segments.length} lines)`);
  for (const s of r.segments) console.log(`${s.seq}|${s.start.toFixed(1)}|${s.text_en_raw || s.text_orig}`);
}
