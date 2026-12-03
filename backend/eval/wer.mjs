// Word error rate between two transcripts (proxy for transcription quality when no human reference exists).
import fs from 'node:fs';
const norm = (t) => t.toLowerCase().replace(/[‘’]/g, "'").replace(/(\d),(\d)/g, '$1$2').replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
export function wer(ref, hyp) {
  const r = norm(ref), h = norm(hyp); const d = Array.from({ length: r.length + 1 }, (_, i) => [i, ...Array(h.length).fill(0)]);
  for (let j = 1; j <= h.length; j++) d[0][j] = j;
  for (let i = 1; i <= r.length; i++) for (let j = 1; j <= h.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
  return { wer: d[r.length][h.length] / Math.max(1, r.length), refWords: r.length, hypWords: h.length, edits: d[r.length][h.length] };
}
if (process.argv[1].endsWith('wer.mjs')) {
  const [a, b] = process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
  const text = (x) => x.segments.map((s) => s.text).join(' ');
  console.log(JSON.stringify(wer(text(b), text(a))));
}
