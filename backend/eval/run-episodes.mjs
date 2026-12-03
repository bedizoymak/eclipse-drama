// Runs the AI subtitle pipeline on the live server for given episodes and records measurements.
//   node eval/run-episodes.mjs <label> <ep,ep,...> [from]
// Output: eval/results/<label>.json (status, per-episode timings/tokens, every stage's segments, memory, usage).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const S = process.env.SERVER || 'https://drama.eclipsemuhendislik.com';
const [label, epsArg, from] = process.argv.slice(2);
const nums = epsArg.split(',').map(Number);
const pw = fs.readFileSync(path.join(here, '..', '.prod-password.txt'), 'utf8').trim();
const T = (await (await fetch(`${S}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) })).json()).token;
const j = async (p, o = {}) => (await fetch(S + p, { ...o, headers: { authorization: `Bearer ${T}`, 'content-type': 'application/json' } })).json();

const want = (process.env.DRAMA || 'Altınla').toLowerCase();
const d = (await j('/catalog')).items.find((x) => x.title.toLowerCase().includes(want));
if (!d) throw new Error('drama not found: ' + want);
console.log('drama:', d.title, d.dramaId, '| config:', JSON.stringify((await j('/subtitle-ai/config')).llm));
const t0 = Date.now(); const sinceTs = new Date().toISOString();
console.log('queued:', JSON.stringify(await j(`/dramas/${d.dramaId}/subtitle-ai`, { method: 'POST', body: JSON.stringify({ episodes: nums, ...(from ? { from } : {}), overwriteOk: process.env.OVERWRITE_OK === '1', ...(process.env.MODEL ? { model: process.env.MODEL } : {}) }) })));
let last = '';
for (;;) {
  await new Promise((r) => setTimeout(r, 10000));
  const st = (await j(`/dramas/${d.dramaId}/subtitle-ai`)).episodes.filter((e) => nums.includes(e.num));
  const line = st.map((e) => `ep${e.num}:${e.status}/${e.stage}`).join(' ') + ` (${Math.round((Date.now() - t0) / 1000)}s)`;
  if (line !== last) { console.log(line); last = line; }
  if (st.every((e) => ['done', 'failed', 'needs_approval'].includes(e.status))) break;
  if (Date.now() - t0 > 6 * 3600 * 1000) { console.log('timeout'); break; }
}
const wall = Math.round((Date.now() - t0) / 1000);
const status = await j(`/dramas/${d.dramaId}/subtitle-ai?since=${encodeURIComponent(sinceTs)}`);
const out = { label, wallSeconds: wall, status: status.episodes.filter((e) => nums.includes(e.num)), usage: status.usage, episodes: {} };
for (const n of nums) { const r = await j(`/dramas/${d.dramaId}/episodes/${n}/subtitle-ai`); out.episodes[n] = { segments: r.segments, memory: r.memory }; }
fs.mkdirSync(path.join(here, 'results'), { recursive: true });
fs.writeFileSync(path.join(here, 'results', `${label}.json`), JSON.stringify(out, null, 1));
console.log('WALL', wall, 's | usage', JSON.stringify(status.usage));
console.log(JSON.stringify(out.status.map((e) => ({ ep: e.num, status: e.status, error: e.error, lang: e.language, whisper: e.whisper, counts: e.counts, stats: e.stats, tokensIn: e.tokensIn, tokensOut: e.tokensOut, aiSec: Math.round(e.aiMs / 1000), sttSec: Math.round(e.sttMs / 1000) })), null, 1));
