import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startFakeStt, startFakeLlm } from './fakes.mjs';
import { createLlm, llmConfig, parseJson, describeConfig } from '../lib/llm.mjs';
import { createSubPipeline, mergeMemory, emptyMemory, renderMemory, breakLines, buildVtt, normNoise, stripNotes, checkLine, tidy, isProperName } from '../lib/subpipeline.mjs';

let stt, fakeLlm, tmp, db, llm, pipe;
const D = 'd1';
const env = () => ({ LLM_PROVIDER: 'ollama', LLM_BASE_URL: fakeLlm.url, LLM_MODEL: 'fake-model', LLM_MODEL_TRANSLATE: 'fake-translator', SP_WINDOW_CORRECT: '2', SP_WINDOW_TRANSLATE: '2', SP_WINDOW_REVIEW: '2', WHISPER_MODEL: 'fake-small' });
const mk = () => {
  db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE dramas(id TEXT PRIMARY KEY, title TEXT); CREATE TABLE episodes(id TEXT PRIMARY KEY, drama_id TEXT, num INTEGER, video TEXT, subtitles TEXT DEFAULT '[]');");
  db.prepare("INSERT INTO dramas VALUES(?,?)").run(D, 'Test');
  for (const n of [1, 2]) db.prepare('INSERT INTO episodes(id,drama_id,num,video) VALUES(?,?,?,?)').run(`${D}_e${n}`, D, n, `library/${D}/e00${n}.mp4`);
  fs.mkdirSync(path.join(tmp, 'library', D), { recursive: true });
  llm = createLlm({ db, config: llmConfig(env()), log: () => {} });
  pipe = createSubPipeline({ db, mediaDir: tmp, llm, sttUrl: stt.url, log: () => {}, env: env() });
};
const waitDone = async (nums, ms = 8000) => {
  const t0 = Date.now();
  for (;;) {
    const st = pipe.status(D).filter((e) => nums.includes(e.num));
    if (st.every((e) => ['done', 'failed', 'needs_approval', 'awaiting_external'].includes(e.status))) return st;
    if (Date.now() - t0 > ms) throw new Error(`timeout: ${JSON.stringify(st.map((e) => [e.num, e.status, e.stage]))}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
const subs = (n) => JSON.parse(db.prepare('SELECT subtitles FROM episodes WHERE drama_id=? AND num=?').get(D, n).subtitles);

before(async () => { stt = await startFakeStt(); fakeLlm = await startFakeLlm(); tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'subpipe-')); });
after(() => { stt.close(); fakeLlm.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => { stt.calls.transcribe.length = 0; stt.calls.retranscribe.length = 0; fakeLlm.calls.length = 0; fakeLlm.failures.stage = null; fakeLlm.failures.times = 0; fakeLlm.failures.garbage = false; fakeLlm.failures.partial = false; fakeLlm.failures.badTranslate = false; fakeLlm.failures.glitch = null; mk(); });

test('full run keeps raw, corrected, translated and approved records separate and attaches the Turkish WebVTT', async () => {
  pipe.enqueue(D, [1]);
  const [st] = await waitDone([1]);
  assert.equal(st.status, 'done', JSON.stringify(st));
  const raw = db.prepare('SELECT * FROM sp_raw WHERE ep_num=1 ORDER BY seq').all();
  assert.equal(raw.length, 3);
  assert.equal(raw[0].lang, 'zh'); assert.equal(raw[0].text_orig, '原文1'); assert.match(raw[0].text_en_raw, /Lio/, 'raw Whisper output is preserved verbatim');
  assert.ok(raw[0].start === 1 && raw[0].end === 3);
  const cor = db.prepare('SELECT * FROM sp_corrected WHERE ep_num=1 ORDER BY seq').all();
  assert.equal(cor.length, 3); assert.match(cor[0].text_en, /Leo/, 'corrected English lives in its own table');
  assert.match(db.prepare('SELECT text_en_raw FROM sp_raw WHERE seq=1').get().text_en_raw, /Lio/, 'raw not overwritten by correction');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM sp_translated WHERE ep_num=1').get().c, 3);
  const fin = db.prepare('SELECT * FROM sp_final WHERE ep_num=1 ORDER BY seq').all();
  assert.equal(fin.length, 3); assert.ok(fin.every((f) => f.approved === 1));
  assert.equal(fin[1].verdict, 'revised'); assert.match(fin[1].text_tr, /altın para/, 'review pass revised the draft translation');
  const sub = subs(1).find((t) => t.lang === 'tr'); assert.equal(sub.label, 'TR (AI)'); assert.ok(sub.ai);
  const vtt = fs.readFileSync(path.join(tmp, sub.file), 'utf8');
  assert.match(vtt, /^WEBVTT/); assert.match(vtt, /00:00:01\.000 --> 00:00:03\.000/, 'original timestamps are preserved'); assert.match(vtt, /TR Leo/);
  assert.ok(st.tokensIn > 0 && st.tokensOut > 0 && st.aiMs >= 0, 'AI usage is metered');
  assert.ok(llm.usageSummary(D).length >= 4, 'usage rows for every stage');
});

test('per-stage model selection: translation uses its own model', async () => {
  pipe.enqueue(D, [1]); await waitDone([1]);
  const models = Object.fromEntries(fakeLlm.calls.map((c) => [c.stage, c.model]));
  assert.equal(models.correct, 'fake-model'); assert.equal(models.translate, 'fake-translator');
});

test('doubtful line is re-decoded from the audio and adjudicated; raw stays untouched', async () => {
  pipe.enqueue(D, [1]); await waitDone([1]);
  assert.ok(stt.calls.retranscribe.length >= 1, 'audio window re-decoded');
  assert.ok(fakeLlm.calls.some((c) => c.stage === 'adjudicate'));
  const c1 = db.prepare('SELECT * FROM sp_corrected WHERE ep_num=1 AND seq=1').get();
  assert.equal(c1.rechecked, 1); assert.match(c1.text_en, /^Leo/); assert.match(c1.note, /re-decoded/);
  assert.match(db.prepare('SELECT text_en_raw FROM sp_raw WHERE ep_num=1 AND seq=1').get().text_en_raw, /^I am Lio/);
});

test('series memory persists across episodes (character, summary, retrieval) and is used for episode 2', async () => {
  pipe.enqueue(D, [1, 2]); const st = await waitDone([1, 2]);
  assert.deepEqual(st.map((s) => s.status), ['done', 'done']);
  const m1 = pipe.memory(D, 1), m2 = pipe.memory(D, 2);
  assert.ok(m1.characters.some((c) => c.name === 'Leo')); assert.equal(m1.episodes.length, 1);
  assert.equal(m2.episodes.length, 2, 'summaries accumulate'); assert.ok(m2.characters.some((c) => c.name === 'Leo'), 'earlier characters are never dropped');
  const ep2Correct = fakeLlm.calls.filter((c) => c.stage === 'correct' && /Lio is back/.test(c.user))[0];
  assert.match(ep2Correct.user, /SERIES MEMORY:[\s\S]*Leo/, 'episode 2 prompt carries the memory built from episode 1');
  assert.match(ep2Correct.user, /RELEVANT EARLIER LINES[\s\S]*\[ep 1\]/, 'retrieval pulls earlier dialogue');
  assert.equal(db.prepare('SELECT rechecked FROM sp_corrected WHERE ep_num=2 AND seq=1').get().rechecked, 0, 'no re-decode needed once the name is in memory');
  assert.match(db.prepare('SELECT text_en FROM sp_corrected WHERE ep_num=2 AND seq=1').get().text_en, /^Leo is back/);
  assert.ok(stt.calls.transcribe.find((c) => /e002/.test(c.file)).prompt?.includes('Leo'), 'Whisper is primed with known names');
  const trPrompt = fakeLlm.calls.filter((c) => c.stage === 'translate' && /Leo is back/.test(c.user))[0];
  assert.match(trPrompt.user, /Lord => Lord/, 'glossary decisions from episode 1 reach episode 2 translation');
});

test('episodes are processed chronologically: asking for episode 2 first processes episode 1', async () => {
  const queued = pipe.enqueue(D, [2]);
  assert.deepEqual([...queued], [1, 2]);
  await waitDone([1, 2]);
  const order = stt.calls.transcribe.map((c) => /e00(\d)/.exec(c.file)[1]);
  assert.deepEqual(order, ['1', '2']);
});

test('resumable: failure mid-way keeps finished stages; retry does not redo transcription or correction', async () => {
  fakeLlm.failures.stage = 'translate'; fakeLlm.failures.times = 99;
  pipe.enqueue(D, [1]);
  const [bad] = await waitDone([1]);
  assert.equal(bad.status, 'failed'); assert.match(bad.error, /outage|HTTP 500/);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM sp_corrected WHERE ep_num=1').get().c, 3);
  const sttBefore = stt.calls.transcribe.length, corrBefore = fakeLlm.calls.filter((c) => c.stage === 'correct').length;
  fakeLlm.failures.times = 0;
  pipe.enqueue(D, [1]); const [ok] = await waitDone([1]);
  assert.equal(ok.status, 'done'); assert.equal(stt.calls.transcribe.length, sttBefore, 'raw run reused');
  assert.equal(fakeLlm.calls.filter((c) => c.stage === 'correct').length, corrBefore, 'corrected lines reused');
});

test('resumable across restart: a job left "running" is picked up by a fresh instance', async () => {
  db.prepare("INSERT INTO sp_episode(drama_id,ep_num,stage,status,created,updated) VALUES(?,?,?,?,?,?)").run(D, 1, 'correct', 'running', 'x', 'x');
  const fresh = createSubPipeline({ db, mediaDir: tmp, llm, sttUrl: stt.url, log: () => {}, env: env() });
  fresh.resumeOnStartup();
  const t0 = Date.now(); while (Date.now() - t0 < 8000 && fresh.status(D)[0].status !== 'done') await new Promise((r) => setTimeout(r, 25));
  assert.equal(fresh.status(D)[0].status, 'done');
});

test('manual Turkish subtitle is never overwritten without explicit approval (then backed up)', async () => {
  const manualFile = `library/${D}/e001.tr.vtt`;
  fs.writeFileSync(path.join(tmp, manualFile), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nElle yazılmış\n');
  db.prepare('UPDATE episodes SET subtitles=? WHERE drama_id=? AND num=1').run(JSON.stringify([{ lang: 'tr', label: 'TR', file: manualFile }]), D);
  pipe.enqueue(D, [1]); const [st] = await waitDone([1]);
  assert.equal(st.status, 'needs_approval');
  assert.match(fs.readFileSync(path.join(tmp, manualFile), 'utf8'), /Elle yazılmış/); assert.equal(subs(1)[0].label, 'TR', 'manual track untouched');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM sp_final WHERE ep_num=1 AND approved=1').get().c, 0, 'AI result stored but not approved');
  assert.equal(pipe.approve(D, 1), 'published');
  assert.equal(subs(1).find((t) => t.lang === 'tr').label, 'TR (AI)');
  assert.match(fs.readFileSync(path.join(tmp, `library/${D}/e001.tr.manual-backup.vtt`), 'utf8'), /Elle yazılmış/, 'manual file kept as backup');
});

test('regenerate one episode: raw runs are kept, series context before it is reused, later episodes marked stale', async () => {
  pipe.enqueue(D, [1, 2]); await waitDone([1, 2]);
  const m1Before = JSON.stringify(pipe.memory(D, 1));
  fakeLlm.calls.length = 0; stt.calls.transcribe.length = 0;
  pipe.enqueue(D, [2], { from: 'translate' }); await waitDone([2]);
  assert.equal(stt.calls.transcribe.length, 0, 'translate-only regeneration does not touch the audio');
  assert.deepEqual(fakeLlm.calls.map((c) => c.stage).filter((s, i, a) => a.indexOf(s) === i).sort(), ['review', 'translate']);
  assert.equal(JSON.stringify(pipe.memory(D, 1)), m1Before, 'memory of episode 1 untouched');
  pipe.enqueue(D, [1], { from: 'transcribe' }); await waitDone([1]);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM sp_runs WHERE ep_num=1').get().c, 2, 'both raw runs are kept permanently');
  assert.equal(pipe.status(D).find((e) => e.num === 2).stale, true, 'episode 2 was built on the old episode-1 context');
});

test('guards: implausible model output falls back to the raw line; invalid JSON is retried', async () => {
  fakeLlm.failures.garbage = true;
  pipe.enqueue(D, [1]); await waitDone([1]);
  const c = db.prepare('SELECT * FROM sp_corrected WHERE ep_num=1 AND seq=2').get();
  assert.equal(c.text_en, 'The system gave me gold coins'); assert.match(c.note, /guard/); assert.equal(c.confidence, 'low');
  assert.deepEqual(parseJson('Sure! ```json\n{"a":1}\n``` hope it helps'), { a: 1 });
  assert.throws(() => parseJson('no json here'));
});

test('provider adapters build the right requests (openai-compatible, anthropic) and expose no secrets', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, init }); const b = JSON.parse(init.body);
    return { ok: true, status: 200, json: async () => (url.includes('/v1/messages') ? { content: [{ type: 'text', text: '{"ok":1}' }], usage: { input_tokens: 11, output_tokens: 5 } } : { choices: [{ message: { content: '{"ok":1}' } }], usage: { prompt_tokens: 7, completion_tokens: 3 }, echo: b.model }) }; };
  const oa = createLlm({ db, config: llmConfig({ LLM_PROVIDER: 'openai', LLM_BASE_URL: 'https://x.test/v1', LLM_API_KEY: 'sk-secret', LLM_MODEL: 'm1' }), fetchImpl, log: () => {} });
  const r1 = await oa.chat({ stage: 'translate', system: 's', user: 'u' });
  assert.equal(seen[0].url, 'https://x.test/v1/chat/completions'); assert.equal(seen[0].init.headers.authorization, 'Bearer sk-secret');
  assert.equal(JSON.parse(seen[0].init.body).response_format.type, 'json_object'); assert.deepEqual([r1.tokensIn, r1.tokensOut], [7, 3]);
  const an = createLlm({ db, config: llmConfig({ LLM_PROVIDER: 'anthropic', LLM_API_KEY: 'k', LLM_MODEL: 'claude-x' }), fetchImpl, log: () => {} });
  const r2 = await an.chat({ stage: 'review', system: 's', user: 'u' });
  assert.equal(seen[1].url, 'https://api.anthropic.com/v1/messages'); assert.equal(seen[1].init.headers['x-api-key'], 'k'); assert.equal(seen[1].init.headers['anthropic-version'], '2023-06-01');
  assert.equal(JSON.parse(seen[1].init.body).system, 's'); assert.deepEqual([r2.tokensIn, r2.tokensOut], [11, 5]);
  const pub = JSON.stringify(describeConfig(llmConfig({ LLM_PROVIDER: 'openai', LLM_API_KEY: 'sk-secret' })));
  assert.ok(!pub.includes('sk-secret') && pub.includes('"keyConfigured":true'));
});

test('memory merge never loses facts; subtitle formatting helpers', () => {
  let m = mergeMemory(emptyMemory(), { characters: [{ name: 'Leo', role: 'noble', relationships: ['son of A'] }], glossary: [{ term: 'Lord', tr: 'Lord', tr_locked: true }], story_so_far: 's1' }, 1);
  m = mergeMemory(m, { characters: [{ name: 'leo', relationships: ['husband of B'], speech_style: 'blunt' }, { name: 'Vanja' }], glossary: [{ term: 'Lord', tr: 'Efendi' }] }, 2);
  assert.equal(m.characters.length, 2); assert.deepEqual(m.characters[0].relationships, ['son of A', 'husband of B']); assert.equal(m.characters[0].role, 'noble');
  assert.equal(m.glossary[0].tr, 'Lord', 'a locked Turkish rendering is not silently changed');
  assert.match(renderMemory(m), /Leo[\s\S]*Vanja/);
  assert.equal(breakLines('kısa'), 'kısa'); assert.match(breakLines('Bu cümle iki satıra bölünmeli çünkü kırk iki karakterden fazla'), /\n/);
  const vtt = buildVtt([{ start: 1, end: 5, text: 'a' }, { start: 2, end: 3, text: 'b' }]);
  assert.ok(!/00:00:01\.000 --> 00:00:05\.000/.test(vtt), 'overlapping cues are clamped');
});

test('lines the model skipped are re-requested instead of silently kept raw', async () => {
  fakeLlm.failures.partial = true;
  pipe.enqueue(D, [1]); const [st] = await waitDone([1]);
  assert.equal(st.status, 'done');
  const rows = db.prepare('SELECT * FROM sp_corrected WHERE ep_num=1 ORDER BY seq').all();
  assert.ok(rows.every((r) => !/guard/.test(r.note)), 'no line fell back to raw: ' + JSON.stringify(rows.map((r) => r.note)));
  assert.ok(fakeLlm.calls.filter((c) => c.stage === 'correct').length > 2, 'follow-up requests were made for the skipped lines');
});

test('cosmetic-only rewrites (curly quotes, numerals as words) are not counted as corrections', () => {
  assert.equal(normNoise("It's 600 gold, 10,000 people."), normNoise('It’s six hundred gold ten thousand people'));
  assert.notEqual(normNoise('I am Lio'), normNoise('I am Leo'));
});

test('malformed memory deltas from small models (objects/strings instead of arrays) do not crash the pipeline', () => {
  const m = mergeMemory(emptyMemory(), { characters: { name: 'Leo', relationships: 'son of A', aliases: { a: 'x' } }, glossary: 'Lord system', address_forms: 'none', episode_summary: ['one', 'two'], story_so_far: { x: 1 }, open_threads: 'a plot' }, 1);
  assert.equal(m.characters[0].name, 'Leo'); assert.deepEqual(m.characters[0].relationships, ['son of A']); assert.equal(m.glossary[0].term, 'Lord system');
  assert.equal(m.episodes[0].summary, 'one two'); assert.deepEqual(m.open_threads, ['a plot']);
});

test('deterministic QC: a translation that lost its meaning is detected and auto-repaired with a focused single-line retry', async () => {
  fakeLlm.failures.badTranslate = true;
  pipe.enqueue(D, [1]); const [st] = await waitDone([1]);
  assert.equal(st.status, 'done');
  const f = db.prepare('SELECT * FROM sp_final WHERE ep_num=1 AND seq=1').get();
  assert.match(f.text_tr, /^TR /); assert.equal(f.verdict, 'revised'); assert.match(f.note, /auto-repaired [(]length-mismatch/);
  assert.equal(db.prepare('SELECT text_tr FROM sp_translated WHERE ep_num=1 AND seq=1').get().text_tr, 'Kısa.', 'the draft translation is kept as its own record');
  assert.ok(fakeLlm.calls.some((c) => c.stage === 'translate' && /Previous attempt had these defects/.test(c.user)));
});

test('QC helpers: notes stripped from lines; numbers, names, length and reading speed are checked', () => {
  assert.deepEqual(stripNotes("If I weren't useless. [Corrected 'dump' to 'place']"), { text: "If I weren't useless.", notes: "Corrected 'dump' to 'place'" });
  const en = 'We need 10,000 people in three months, Leo.';
  assert.deepEqual(checkLine(en, "Üç ayda 10.000 kişiye ihtiyacımız var Leo.", 4, ['Leo']).blocking, []);
  assert.ok(checkLine(en, 'Üç ayda insana ihtiyacımız var Leo.', 4, ['Leo']).blocking.includes('number'));
  assert.ok(checkLine(en, 'Üç ayda 10.000 kişiye ihtiyacımız var Leyo.', 4, ['Leo']).blocking.includes('name'));
  assert.ok(checkLine(en + ' And more words here to be long enough.', 'Kısa.', 4).blocking.includes('length-mismatch'));
  assert.ok(checkLine('Short line here ok', 'Çok uzun bir çeviri satırı ki okunamaz hızda geçiyor bu', 1).blocking.includes('timing'));
});

test('a model glitch (token-repeat loop) on a multi-line window is survived by splitting the window, not by failing the episode', async () => {
  fakeLlm.failures.glitch = 'translate';
  pipe.enqueue(D, [1]); const [st] = await waitDone([1]);
  assert.equal(st.status, 'done', JSON.stringify(st));
  assert.equal(db.prepare('SELECT COUNT(*) c FROM sp_translated WHERE ep_num=1 AND text_tr!=?').get('').c, 3, 'every line translated via single-line requests');
  assert.ok(db.prepare("SELECT COUNT(*) c FROM ai_usage WHERE ok=0").get().c >= 1, 'glitches are recorded');
});

test('infrastructure failures (provider down) still fail the episode instead of being papered over', async () => {
  fakeLlm.failures.stage = 'correct'; fakeLlm.failures.times = 99;
  pipe.enqueue(D, [1]); const [st] = await waitDone([1]);
  assert.equal(st.status, 'failed'); assert.match(st.error, /HTTP 500|outage/);
});

test('Ollama requests use constrained JSON-schema decoding and a size-proportional output budget', async () => {
  pipe.enqueue(D, [1]); await waitDone([1]);
  for (const c of fakeLlm.calls) { assert.equal(typeof c.format, 'object', c.stage + ' call carries a JSON schema'); assert.ok(c.format.properties, c.stage); }
  const corr = fakeLlm.calls.find((c) => c.stage === 'correct');
  assert.ok(corr.options.num_predict <= 150 + 2 * 80 + 1, 'budget for a 2-line window is small: ' + corr.options.num_predict);
});

test('tidy removes JSON punctuation leaked into model strings but keeps real quotes', () => {
  assert.equal(tidy('Buraya ölmek üzere gönderildim. “,'), 'Buraya ölmek üzere gönderildim.');
  assert.equal(tidy('Slightly awkward. ”},{'), 'Slightly awkward.');
  assert.equal(tidy('“Gel” dedi.'), '“Gel” dedi.');
  assert.equal(stripNotes('Merhaba. “, [not]').text, 'Merhaba.');
});

test('an episode that is being processed is never reset underneath the running job', async () => {
  db.prepare("INSERT INTO sp_episode(drama_id,ep_num,stage,status,created,updated) VALUES(?,?,?,?,?,?)").run(D, 1, 'translate', 'running', 'x', 'x');
  const q = pipe.enqueue(D, [1], { from: 'transcribe' });
  assert.deepEqual([...q], []); assert.deepEqual(q.busy, [1]);
  assert.equal(db.prepare('SELECT status FROM sp_episode WHERE ep_num=1').get().status, 'running');
  await waitDone([1]); // let the (resumed) job finish so it cannot leak into the next test
});

test('per-job model override: one episode can be evaluated with a different model without touching the global config', async () => {
  pipe.enqueue(D, [1], { model: 'experimental-12b' }); const [st] = await waitDone([1]);
  assert.equal(st.llmModel, 'experimental-12b');
  assert.ok(fakeLlm.calls.length > 0 && fakeLlm.calls.every((c) => c.model === 'experimental-12b'), 'every stage used the override: ' + JSON.stringify(fakeLlm.calls.map((c) => [c.stage, c.model])));
  fakeLlm.calls.length = 0; pipe.enqueue(D, [1], { from: 'translate', model: '' }); await waitDone([1]);
  assert.ok(fakeLlm.calls.every((c) => c.model === 'fake-model' || c.model === 'fake-translator'), 'override cleared => configured models again');
});

test('memory only keeps proper names (not endearments, titles or descriptions) and QC accepts Turkish numerals', () => {
  for (const bad of ['Sweetheart', 'Mouse', 'Steward', 'family disgrace', 'Unnamed Police Officer', 'the Lord']) assert.equal(isProperName(bad), false, bad);
  for (const good of ['Leo', 'Vanja Tessela', 'Lord Leo']) assert.equal(isProperName(good), true, good);
  const m = mergeMemory(emptyMemory(), { characters: [{ name: 'Sweetheart' }, { name: 'Leo' }, { name: 'family disgrace' }] }, 1);
  assert.deepEqual(m.characters.map((c) => c.name), ['Leo']);
  assert.deepEqual(checkLine('I need 10,000 in three months and 2,000,000 later.', 'Üç ayda 10 bin, sonra 2 milyon lazım.', 6).blocking, []);
  assert.ok(checkLine('I need 10,000 in three months.', 'Üç ayda 20 bin lazım.', 4).blocking.includes('number'));
});

test('a priority drama jumps ahead of other queued dramas (but not ahead of the episode already running)', async () => {
  db.prepare("INSERT INTO dramas VALUES(?,?)").run('d2', 'Second');
  db.prepare('INSERT INTO episodes(id,drama_id,num,video) VALUES(?,?,?,?)').run('d2_e1', 'd2', 1, 'library/d2/e001.mp4'); fs.mkdirSync(path.join(tmp, 'library', 'd2'), { recursive: true });
  pipe.enqueue(D, [1, 2]);
  pipe.enqueue('d2', [1], { priority: true });
  const t0 = Date.now(); while (Date.now() - t0 < 8000 && !(pipe.status('d2')[0]?.status === 'done' && pipe.status(D).every((e) => e.status === 'done'))) await new Promise((r) => setTimeout(r, 25));
  const order = stt.calls.transcribe.map((c) => c.file.replace('library/', '').replace('.mp4', ''));
  assert.deepEqual(order, ['d1/e001', 'd2/e001', 'd1/e002'], 'priority episode runs before the remaining normal ones');
});

test('external editor mode: Whisper only, then corrected English + Turkish are imported, QC-checked and published', async () => {
  pipe.enqueue(D, [2, 1], { manual: true });
  const st = await waitDone([1, 2]);
  assert.deepEqual(st.map((e) => e.status), ['awaiting_external', 'awaiting_external'] .map((x) => x), JSON.stringify(st));
  assert.equal(fakeLlm.calls.length, 0, 'no built-in LLM stage ran');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM sp_raw WHERE ep_num=2').get().c, 2, 'raw Whisper output stored');
  assert.throws(() => pipe.importExternal(D, 2, { corrected: [{ seq: 1, text_en: 'a' }], translated: [{ seq: 1, tr: 'b' }] }), /missing lines for seq: 2/);
  // corrected may be partial: unlisted lines keep the raw text
  pipe.importExternal(D, 2, { translated: [{ seq: 1, tr: 'x' }, { seq: 2, tr: 'y' }], corrected: [{ seq: 1, text_en: 'Leo is back.' }] });
  assert.equal(db.prepare('SELECT text_en FROM sp_corrected WHERE ep_num=2 AND seq=2').get().text_en, 'The Lord system is awake', 'raw kept for unlisted line');
  const res = pipe.importExternal(D, 2, { model: 'chat-assistant',
    corrected: [{ seq: 1, text_en: 'Leo is back in the capital.' }, { seq: 2, text_en: 'The Lord system is awake.' }],
    translated: [{ seq: 1, tr: 'Leo başkente döndü.' }, { seq: 2, tr: 'Lord sistemi uyandı.' }] });
  assert.equal(res, 'published');
  const sub = JSON.parse(db.prepare('SELECT subtitles FROM episodes WHERE drama_id=? AND num=2').get(D).subtitles).find((x) => x.lang === 'tr');
  assert.ok(sub.ai); assert.match(fs.readFileSync(path.join(tmp, sub.file), 'utf8'), /Leo başkente döndü./);
  assert.equal(db.prepare('SELECT model FROM sp_final WHERE ep_num=2 AND seq=1').get().model, 'chat-assistant');
  assert.match(db.prepare('SELECT text_en_raw FROM sp_raw WHERE ep_num=2 AND seq=1').get().text_en_raw, /Lio/, 'raw untouched');
  assert.equal(pipe.status(D).find((e) => e.num === 2).status, 'done');
  assert.equal(pipe.status(D).find((e) => e.num === 1).status, 'awaiting_external');
  // QC still applies to imported text (a lost number is flagged)
  db.prepare('UPDATE sp_raw SET text_en_raw=? WHERE ep_num=1 AND seq=1').run('We need 10,000 people.');
  pipe.importExternal(D, 1, { corrected: [{ seq: 1, text_en: 'We need 10,000 people.' }, { seq: 2, text_en: 'Ok.' }, { seq: 3, text_en: 'Go.' }], translated: [{ seq: 1, tr: 'İnsan lazım.' }, { seq: 2, tr: 'Tamam.' }, { seq: 3, tr: 'Git.' }] });
  const f = db.prepare('SELECT verdict, note FROM sp_final WHERE ep_num=1 AND seq=1').get(); assert.equal(f.verdict, 'flagged'); assert.match(f.note, /number/);
});

test('short Whisper spans stay on screen long enough to read (without overlapping the next cue); laughter is not "untranslated"', () => {
  const vtt = buildVtt([{ start: 1, end: 1.3, text: 'Hoş geldiniz, efendim.' }, { start: 6, end: 6.2, text: 'Ha ha ha ha!' }]);
  assert.match(vtt, /00:00:01\.000 --> 00:00:02\.33/, 'about 1.33 s for 20 characters: ' + vtt);
  const tight = buildVtt([{ start: 1, end: 1.3, text: 'Uzun bir cümle burada okunmak için süre ister.' }, { start: 1.6, end: 3, text: 'Sonraki.' }]);
  assert.match(tight, /00:00:01\.000 --> 00:00:01\.58/, 'clamped before the next cue: ' + tight);
  assert.deepEqual(checkLine('Ha ha ha ha!', 'Ha ha ha ha!', 1.5).blocking, []);
});
