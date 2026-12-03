// Side-by-side of the old Argos output (baseline VTT) and one or more pipeline results, aligned by time. For manual rating.
//   node eval/side-by-side.mjs eval/baseline-argos-ep1.vtt eval/results/a.json eval/results/b.json ...
import fs from 'node:fs';
const [base, ...files] = process.argv.slice(2);
const parseVtt = (t) => t.split(/\r?\n\r?\n/).map((b) => { const m = /(\d+):(\d+):(\d+)\.(\d+) --> (\d+):(\d+):(\d+)\.(\d+)\n([\s\S]+)/.exec(b); return m && { start: +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000, end: +m[5] * 3600 + +m[6] * 60 + +m[7] + +m[8] / 1000, text: m[9].replace(/\n/g, ' ') }; }).filter(Boolean);
const bl = base ? parseVtt(fs.readFileSync(base, 'utf8')) : [];
const runs = files.map((f) => ({ f, r: JSON.parse(fs.readFileSync(f, 'utf8')) }));
const segs = runs[0].r.episodes[Object.keys(runs[0].r.episodes)[0]].segments;
for (const s of segs) {
  const ov = bl.filter((c) => Math.min(c.end, s.end) - Math.max(c.start, s.start) > 0.2).map((c) => c.text).join(' / ') || '—';
  console.log(`#${s.seq} [${s.start.toFixed(0)}s]  EN: ${s.text_en_raw}`);
  console.log(`   ARGOS(old): ${ov}`);
  for (const { f, r } of runs) { const x = r.episodes[Object.keys(r.episodes)[0]].segments.find((q) => q.seq === s.seq); console.log(`   ${f.split('/').pop().replace('.json', '').padEnd(14)}: ${x?.final ?? '—'}   {${x?.verdict || ''}${x?.issues?.length ? ' ' + x.issues.join(',') : ''}}`); }
}
