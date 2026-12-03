// Objective (reference-free) metrics for a result file produced by run-episodes.mjs.
//   node eval/report.mjs eval/results/<label>.json
import fs from 'node:fs';
import { checkLine, normNoise } from '../lib/subpipeline.mjs';

const f = process.argv[2];
const r = JSON.parse(fs.readFileSync(f, 'utf8'));
const pct = (a, b) => (b ? `${(100 * a / b).toFixed(1)}%` : 'n/a');
for (const st of r.status) {
  const ep = r.episodes[st.num]; const segs = ep.segments;
  const names = (ep.memory?.characters || []).flatMap((c) => [c.name, ...(c.aliases || [])]);
  const changed = segs.filter((s) => s.text_en != null && normNoise(s.text_en) !== normNoise(s.text_en_raw));
  const finals = segs.filter((s) => s.final);
  const qc = segs.map((s) => ({ s, c: checkLine(s.text_en || s.text_en_raw, s.final || '', s.end - s.start, names) }));
  const verdicts = {}; for (const s of segs) verdicts[s.verdict || 'none'] = (verdicts[s.verdict || 'none'] || 0) + 1;
  const issues = {}; for (const s of segs) for (const i of s.issues || []) issues[i] = (issues[i] || 0) + 1;
  const cps = qc.filter((x) => x.s.final).map((x) => x.c.cps);
  console.log(`\n=== ${r.label} · episode ${st.num} · status ${st.status}${st.error ? ' · ' + st.error : ''}`);
  console.log(`segments                 ${segs.length}  (language ${st.language}, whisper ${st.whisper?.model}, ${st.whisper?.secs}s for ${st.whisper?.duration}s audio)`);
  console.log(`English lines changed    ${changed.length} (${pct(changed.length, segs.length)})  [cosmetic-only rewrites excluded]`);
  console.log(`re-decoded from audio    ${segs.filter((s) => s.rechecked).length}   low-confidence ${segs.filter((s) => s.confidence === 'low').length}`);
  console.log(`translated + final       ${finals.length}/${segs.length} (${pct(finals.length, segs.length)} coverage)`);
  console.log(`review verdicts          ${JSON.stringify(verdicts)}`);
  console.log(`issues recorded          ${JSON.stringify(issues)}`);
  console.log(`deterministic QC fails   ${qc.filter((x) => x.s.final && x.c.blocking.length).length} lines  ${JSON.stringify(qc.filter((x) => x.s.final && x.c.blocking.length).map((x) => [x.s.seq, x.c.blocking.join('+')]))}`);
  console.log(`reading speed (chars/s)  mean ${(cps.reduce((a, b) => a + b, 0) / Math.max(1, cps.length)).toFixed(1)}  >21: ${cps.filter((c) => c > 21).length}  >26: ${cps.filter((c) => c > 26).length}`);
  console.log(`names kept               ${names.length ? names.join(', ') : '(none in memory)'}`);
  console.log(`resources                stt ${Math.round((st.sttMs || 0) / 1000)}s · LLM ${Math.round((st.aiMs || 0) / 1000)}s · ${st.tokensIn} in + ${st.tokensOut} out tokens · wall ${r.wallSeconds}s`);
}
console.log('\nper-stage LLM usage:'); for (const u of r.usage) console.log(`  ${u.stage.padEnd(10)} ${u.model.padEnd(12)} calls ${String(u.calls).padStart(2)}  in ${String(u.tokens_in).padStart(6)}  out ${String(u.tokens_out).padStart(5)}  ${(u.ms / 1000).toFixed(0)}s  ${u.tokens_out && u.ms ? (u.tokens_out / (u.ms / 1000)).toFixed(2) : '-'} tok/s  failures ${u.failures}`);
