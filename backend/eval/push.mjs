// Pushes externally edited subtitles. File format (one or more episodes):
//   EP 3
//   #EN            (only lines that changed:  seq|corrected English)
//   5|text
//   #TR            (every line:  seq|Turkish; an empty text drops a noise line)
//   1|metin
//   node eval/push.mjs <dramaId> <file> [model-label]
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const S = 'https://drama.eclipsemuhendislik.com';
const pw = fs.readFileSync(path.join(here, '..', '.prod-password.txt'), 'utf8').trim();
const T = (await (await fetch(S + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pw }) })).json()).token;
const [id, file, model = 'chat-assistant'] = process.argv.slice(2);
const eps = {}; let cur = null, sec = null;
for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
  const m = /^EP (\d+)/.exec(line); if (m) { cur = eps[m[1]] = { corrected: [], translated: [] }; sec = null; continue; }
  if (line.trim() === '#EN') { sec = 'corrected'; continue; } if (line.trim() === '#TR') { sec = 'translated'; continue; }
  const x = /^(\d+)\|(.*)$/.exec(line); if (x && cur && sec) cur[sec].push(sec === 'corrected' ? { seq: +x[1], text_en: x[2] } : { seq: +x[1], tr: x[2] });
}
// patch mode: lines not listed keep what is already stored for that episode
for (const [n, body] of Object.entries(eps)) {
  const cur = (await (await fetch(`${S}/dramas/${id}/episodes/${n}/subtitle-ai`, { headers: { authorization: 'Bearer ' + T } })).json()).segments || [];
  const have = new Set(body.translated.map((x) => x.seq)), haveEn = new Set(body.corrected.map((x) => x.seq));
  for (const s of cur) { if (s.final != null && !have.has(s.seq)) body.translated.push({ seq: s.seq, tr: s.final }); if (s.text_en && s.text_en !== s.text_en_raw && !haveEn.has(s.seq)) body.corrected.push({ seq: s.seq, text_en: s.text_en }); }
  body.translated.sort((x, y) => x.seq - y.seq);
  const r = await (await fetch(`${S}/dramas/${id}/episodes/${n}/subtitle-ai/import`, { method: 'POST', headers: { authorization: 'Bearer ' + T, 'content-type': 'application/json' }, body: JSON.stringify({ ...body, model }) })).json();
  console.log('EP', n, r.error ? 'ERROR ' + r.error.message : r.result, `(${body.translated.length} TR, ${body.corrected.length} EN fixes)`);
}
