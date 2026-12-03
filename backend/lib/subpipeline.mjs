// Context-aware AI subtitle pipeline (series level).
//
//   transcribe  Whisper (original language + Whisper English) -> sp_raw          [immutable; every run is kept]
//   correct     LLM line-by-line correction using series memory + retrieval        -> sp_corrected (English)
//   memory      LLM extracts deltas (characters, glossary, summary) -> sp_memory snapshot "after episode N"
//   translate   LLM English -> Turkish with memory, glossary, address forms         -> sp_translated
//   review      second LLM pass (+ deterministic checks) vs. corrected English      -> sp_final
//   publish     builds WebVTT, attaches it (never over a manual subtitle w/o approval)
//
// Episodes are processed strictly chronologically per drama because every episode starts from the memory snapshot
// of the previous one. The queue is the sp_episode table, so processing resumes after any restart.
import fs from 'node:fs';
import path from 'node:path';
import { json, now } from './util.mjs';

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const ts = (sec) => { const ms = Math.max(0, Math.round(sec * 1000)); return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`; };
const STOP = new Set('that this with have from they their there what when where which would could should about because been were will your you the and for but not are was his her him she its our out all can had has how just like more now one only over said some than then them these into very well also yeah okay'.split(' '));

// ---------------------------------------------------------------- series memory
const asList = (x) => (Array.isArray(x) ? x : x && typeof x === 'object' ? (x.name || x.term || x.speaker ? [x] : Object.values(x)) : typeof x === 'string' && clean(x) ? [x] : []);
const asStrings = (x) => (Array.isArray(x) ? x : typeof x === 'string' ? [x] : x && typeof x === 'object' ? Object.entries(x).map(([k, v]) => `${k}: ${v}`) : []).map((v) => clean(typeof v === 'string' ? v : JSON.stringify(v))).filter(Boolean);
const asText = (x) => clean(typeof x === 'string' ? x : Array.isArray(x) ? x.join(' ') : '');
// Small models put endearments, titles and descriptions into the character list. Only proper names (every word capitalised, not a known title/endearment) are kept.
const NOT_NAMES = new Set('sweetheart darling babe baby honey dear mouse boss sir madam miss mister master mistress lord lady steward servant maid guard soldier officer police king queen prince princess emperor empress doctor nurse teacher stranger host system narrator man woman boy girl child father mother brother sister uncle aunt granny grandma grandpa'.split(' '));
export function isProperName(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 4) return false;
  if (words.some((w) => !/^\p{Lu}/u.test(w))) return false; // "family disgrace" is a description, not a name
  if (words.length === 1 && NOT_NAMES.has(words[0].toLowerCase())) return false;
  if (words.length > 1 && /^(unnamed|unknown|the|a|an)$/i.test(words[0])) return false;
  return true;
}
export const emptyMemory = () => ({ characters: [], glossary: [], address_forms: [], episodes: [], story_so_far: '', open_threads: [] });
const keyOf = (s) => clean(s).toLowerCase();

/** Merges LLM deltas into the memory. Never drops existing facts (small models tend to forget them). */
export function mergeMemory(mem, delta, epNum) {
  const m = JSON.parse(JSON.stringify(mem || emptyMemory()));
  const upsert = (list, raw, nameKey) => {
    const item = typeof raw === 'string' ? { [nameKey]: raw } : raw && typeof raw === 'object' ? { ...raw } : null;
    if (!item) return;
    for (const f of ['aliases', 'relationships']) if (f in item) item[f] = asStrings(item[f]);
    for (const f of Object.keys(item)) if (typeof item[f] === 'object' && !Array.isArray(item[f]) && item[f] !== null) item[f] = asStrings(item[f]).join('; ');
    if (!clean(item[nameKey])) return;
    const k = keyOf(item[nameKey]);
    const hit = list.find((x) => keyOf(x[nameKey]) === k || (x.aliases || []).some((a) => keyOf(a) === k));
    if (!hit) { list.push({ ...item, [nameKey]: clean(item[nameKey]), ...(epNum != null && nameKey === 'name' ? { first_ep: epNum } : {}) }); return; }
    for (const [f, v] of Object.entries(item)) {
      if (v == null || v === '' || (Array.isArray(v) && !v.length) || f === nameKey) continue; // the canonical name is never renamed by a later mention
      if (Array.isArray(v)) hit[f] = [...new Set([...(hit[f] || []), ...v.map(clean)])].slice(0, 12);
      else if (f === 'tr' && hit.tr && hit.tr_locked) continue; // a fixed Turkish rendering is never silently changed
      else hit[f] = typeof v === 'string' ? clean(v) : v;
    }
  };
  for (const c of asList(delta.characters)) { const nm = typeof c === 'string' ? c : c?.name; const known = m.characters.some((x) => keyOf(x.name) === keyOf(nm) || (x.aliases || []).some((al) => keyOf(al) === keyOf(nm))); if (isProperName(nm) || known) upsert(m.characters, c, 'name'); }
  for (const g of asList(delta.glossary)) upsert(m.glossary, g, 'term');
  for (const a of asList(delta.address_forms)) {
    if (!a || typeof a !== 'object' || !a.speaker || !a.to) continue;
    const hit = m.address_forms.find((x) => keyOf(x.speaker) === keyOf(a.speaker) && keyOf(x.to) === keyOf(a.to));
    if (hit) Object.assign(hit, a); else m.address_forms.push(a);
  }
  if (asText(delta.episode_summary)) { m.episodes = m.episodes.filter((e) => e.ep !== epNum); m.episodes.push({ ep: epNum, summary: asText(delta.episode_summary) }); m.episodes.sort((a, b) => a.ep - b.ep); }
  if (asText(delta.story_so_far)) m.story_so_far = asText(delta.story_so_far);
  if (delta.open_threads != null) m.open_threads = asStrings(delta.open_threads).slice(0, 10);
  return m;
}

/** Compact text rendering for prompts (bounded so small context windows still fit). */
export function renderMemory(m, { maxChars = 3600, forTranslation = false } = {}) {
  if (!m || (!m.characters.length && !m.story_so_far && !m.glossary.length)) return '(no earlier episodes: this is the start of the story)';
  const parts = [];
  if (m.story_so_far) parts.push(`STORY SO FAR: ${m.story_so_far}`);
  const lastEps = m.episodes.slice(-2).map((e) => `Ep ${e.ep}: ${e.summary}`);
  if (lastEps.length) parts.push(`RECENT EPISODES:\n${lastEps.join('\n')}`);
  if (m.characters.length) parts.push('CHARACTERS:\n' + m.characters.slice(-16).map((c) => `- ${c.name}${c.aliases?.length ? ` (aka ${c.aliases.join(', ')})` : ''}${c.role ? `: ${c.role}` : ''}${c.relationships?.length ? ` | relations: ${c.relationships.join('; ')}` : ''}${c.speech_style ? ` | style: ${c.speech_style}` : ''}${forTranslation && c.tr ? ` | Turkish name: ${c.tr}` : ''}`).join('\n'));
  if (m.glossary.length) parts.push('GLOSSARY (keep consistent):\n' + m.glossary.slice(-30).map((g) => `- ${g.term}${g.tr ? ` => ${g.tr}` : ''}${g.note ? ` (${g.note})` : ''}`).join('\n'));
  if (m.address_forms.length) parts.push('FORMS OF ADDRESS:\n' + m.address_forms.slice(-12).map((a) => `- ${a.speaker} -> ${a.to}: ${a.en || ''}${a.tr ? ` => ${a.tr}` : ''}`).join('\n'));
  if (m.open_threads?.length) parts.push(`OPEN THREADS: ${m.open_threads.join('; ')}`);
  let out = parts.join('\n\n');
  if (out.length > maxChars) out = out.slice(0, maxChars - 20) + '\n[...trimmed]';
  return out;
}

const memoryNames = (m) => [...new Set([...(m?.characters || []).flatMap((c) => [c.name, ...(c.aliases || [])]), ...(m?.glossary || []).map((g) => g.term)])].filter(Boolean);

// ---------------------------------------------------------------- prompts
const SYS_CORRECT = `[stage:correct]
You are the continuity supervisor and subtitle editor of a serialized TV drama. The input lines come from automatic speech recognition (Whisper) and contain mistakes: wrong or mangled character names, wrong homophones, broken grammar, missing words.
Fix each line using the surrounding dialogue, the series memory and the earlier lines provided. Rules:
- Keep the speaker's meaning. Never invent dialogue, never add information that is not supported by the audio transcript or context. If a line cannot be recovered reliably, keep the raw wording and set "confidence":"low".
- Use the character names and terms from the memory exactly. Fix names that were misheard.
- If a line is already correct, return it EXACTLY unchanged with an empty note. Do NOT reword for style, do NOT spell numerals out as words, do NOT change quote or apostrophe characters. Only real errors (misheard words/names, grammar, missing words) justify a change.
- Keep it spoken-style and short.
- If you suspect the recognition itself is wrong and the audio should be decoded again, set "recheck" to a short reason (otherwise an empty string).
- When "original" is given it is the source-language transcript; "en_raw" is Whisper's English rendering of it. Produce the corrected ENGLISH line.
Reply with ONLY JSON: {"segments":[{"seq":<int>,"text":"<corrected English>","confidence":"high|medium|low","recheck":"" or "<reason>","note":"<very short reason if changed>"}]}. One entry per input seq, same order.`;

const SYS_ADJUDICATE = `[stage:correct]
You compare two automatic decodings (A and B) of the same audio line from a TV drama and decide the most reliable English wording, using the series memory and context.
Rules: choose A, B, or a minimal merge of the two. Never invent words that appear in neither A nor B unless it is an obvious fix to a memory name. If neither is reliable, answer "unrecoverable" and keep A.
Reply with ONLY JSON: {"segments":[{"seq":<int>,"text":"<English>","decision":"keep_a|use_b|merge|unrecoverable"}]}.`;

const SYS_MEMORY = `[stage:memory]
You maintain the persistent "series bible" of a serialized TV drama. You get the current memory and the corrected English transcript of ONE new episode. Return ONLY the changes (deltas), as JSON:
{"characters":[{"name":"","aliases":[],"role":"","relationships":["X is Y's ..."],"speech_style":""}],
 "glossary":[{"term":"","note":""}],
 "address_forms":[{"speaker":"","to":"","en":"how they address them"}],
 "episode_summary":"<=70 words, what happened in this episode, in order>",
 "story_so_far":"<=180 words rewrite of the whole story up to and including this episode>",
 "open_threads":["unresolved plot points"]}
Rules: only facts supported by the transcript; characters = people with a PROPER NAME only (never endearments like Sweetheart/Babe/Mouse, never titles or roles like Steward/Master/Lord/Guard, never descriptions); unnamed people are not characters; glossary = titles, places, systems, recurring special terms; do not repeat unchanged facts.`;

const SYS_TRANSLATE = `[stage:translate]
You are a senior Turkish subtitle translator for professional TV drama. Translate the corrected English dialogue into natural, fluent Turkish.
Rules:
- Translate the intended meaning, not word by word. Preserve emotion, humor, sarcasm, threats and the relationship between speakers (formal "siz" vs. informal "sen" must stay consistent with the relationship in the memory).
- Use the character names exactly as in the memory (do not translate names). Use the glossary Turkish renderings when given; when you pick a new Turkish rendering for a recurring term/title, list it in "glossary_additions" so it stays consistent in later episodes.
- Subtitle style: short, idiomatic spoken Turkish, max ~42 characters per line and 2 lines, no explanations, no added or omitted information. Each seq maps to exactly one Turkish line (the time stamps stay unchanged).
- Do not leave English words untranslated (except names).
Reply with ONLY JSON: {"segments":[{"seq":<int>,"tr":"<Turkish>"}],"glossary_additions":[{"term":"<English>","tr":"<Turkish>","note":""}]}.`;

const SYS_REVIEW = `[stage:review]
You are the quality-control editor of Turkish TV subtitles. Compare each Turkish line with the corrected English line and the series memory.
Check: missing dialogue, invented content, mistranslation, unnatural or ungrammatical Turkish, inconsistent character names / glossary / forms of address, wrong tone, lines too long to read in their time slot (max ~17 characters per second).
Rules: change a line only when there is a concrete translation defect, and then give the best corrected Turkish line. If the Turkish line is fine, return it UNCHANGED with verdict "ok" and empty issues. Never add information. Do not judge the story content or the characters' behaviour, only translation quality. verdict: "ok" (unchanged), "revised" (you changed the text), "flagged" (a defect you cannot fix without more context).
Reply with ONLY JSON: {"segments":[{"seq":<int>,"verdict":"ok|revised|flagged","tr":"<final Turkish line>","issues":["missing|invented|mistranslation|unnatural|name|address|tone|timing|context"],"note":"<short>"}]}.`;

// JSON schemas (used by providers that support constrained decoding, e.g. Ollama)
const str = { type: 'string' }, int = { type: 'integer' }, strs = { type: 'array', items: str };
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const SCHEMA = {
  correct: obj({ segments: { type: 'array', items: obj({ seq: int, text: str, confidence: { type: 'string', enum: ['high', 'medium', 'low'] }, recheck: str, note: str }) } }),
  adjudicate: obj({ segments: { type: 'array', items: obj({ seq: int, text: str, decision: { type: 'string', enum: ['keep_a', 'use_b', 'merge', 'unrecoverable'] } }) } }),
  memory: obj({ characters: { type: 'array', items: obj({ name: str, aliases: strs, role: str, relationships: strs, speech_style: str }) }, glossary: { type: 'array', items: obj({ term: str, note: str }) },
    address_forms: { type: 'array', items: obj({ speaker: str, to: str, en: str }) }, episode_summary: str, story_so_far: str, open_threads: strs }),
  translate: obj({ segments: { type: 'array', items: obj({ seq: int, tr: str }) }, glossary_additions: { type: 'array', items: obj({ term: str, tr: str, note: str }) } }),
  review: obj({ segments: { type: 'array', items: obj({ seq: int, verdict: { type: 'string', enum: ['ok', 'revised', 'flagged'] }, tr: str, issues: strs, note: str }) } }),
};
const budget = (n, perLine, base = 150) => Math.min(3000, base + n * perLine); // expected output size => a runaway generation is cut early

// ---------------------------------------------------------------- helpers
function alignEnglish(orig, eng) {
  const buckets = orig.map(() => []);
  for (const e of eng || []) {
    let best = -1, bestOv = 0;
    orig.forEach((o, i) => { const ov = Math.min(o.end, e.end) - Math.max(o.start, e.start); if (ov > bestOv) { bestOv = ov; best = i; } });
    if (best < 0) { const mid = (e.start + e.end) / 2; let d = Infinity; orig.forEach((o, i) => { const dd = Math.abs((o.start + o.end) / 2 - mid); if (dd < d) { d = dd; best = i; } }); }
    if (best >= 0) buckets[best].push(e.text);
  }
  return buckets.map((b) => clean(b.join(' ')));
}

export function breakLines(text, max = 42) {
  const t = clean(text);
  if (t.length <= max) return t;
  const words = t.split(' ');
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
    const score = Math.abs(a.length - b.length) + (a.length > max || b.length > max ? 1000 : 0);
    if (!best || score < best.score) best = { a, b, score };
  }
  return best ? `${best.a}\n${best.b}` : t;
}

export function buildVtt(rows) {
  const out = ['WEBVTT', ''];
  let prevEnd = 0;
  rows.forEach((r, i) => {
    const start = Math.max(r.start, prevEnd);
    // Whisper's word-tight spans can be very short: keep the cue on screen long enough to read (about 15 chars/s, 0.7-4 s), without touching the next cue
    const need = Math.min(4, Math.max(0.7, clean(r.text).replace(/\s/g, '').length / 15));
    let end = Math.max(r.end, start + need);
    const next = rows[i + 1];
    if (next && end > next.start) end = Math.max(start + 0.3, next.start - 0.02);
    prevEnd = end;
    if (clean(r.text)) out.push(`${ts(start)} --> ${ts(end)}`, breakLines(r.text), '');
  });
  return out.join('\n');
}

const ONES = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen'];
const TENS = ['','','twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];
function numToWords(n) { if (n < 20) return ONES[n]; if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : ''); if (n < 1000) return ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' ' + numToWords(n % 100) : ''); if (n < 1e6) return numToWords(Math.floor(n / 1000)) + ' thousand' + (n % 1000 ? ' ' + numToWords(n % 1000) : ''); return String(n); }
/** Canonical form for "did the model really change anything?": ignores case, punctuation, quote style and digits-vs-words. */
export function normNoise(t) { return clean(String(t || '').toLowerCase().replace(/(\d),(\d{3})/g, '$1$2').replace(/\d+/g, (m) => numToWords(Number(m))).replace(/[^a-z0-9 ]+/g, ' ')); }
/** Models sometimes put their own commentary into the subtitle text, e.g. "... [Corrected 'dump' to 'place']". Keep it out of the line. */
/** Small models under constrained decoding sometimes leak JSON punctuation into strings (e.g. `Hello. “,` or `text”},{`). Remove such tails. */
export function tidy(t) {
  let x = clean(t);
  x = x.replace(/\s*[”“"]?\s*[,}\]\[{]+[\s”“",}\]\[{]*$/, '');
  if ((x.match(/[“”"]/g) || []).length % 2 === 1) x = x.replace(/\s*[“”"]\s*$/, '').replace(/^\s*[“”"]\s*/, '');
  return clean(x);
}
export function stripNotes(t) { const raw = String(t ?? ''); const notes = []; const text = clean(raw.replace(/\[([^\]]*)\]/g, (_, x) => { notes.push(x); return ' '; })); return { text: tidy(text), notes: tidy(notes.join('; ')) }; }
/** Deterministic, model-independent defect checks of a Turkish line against its English source. blocking = needs repair/flag. */
export function checkLine(en, tr, seconds, names = []) {
  const all = [], blocking = []; const E = clean(en), T = clean(tr);
  if (!T) { blocking.push('missing'); return { all: ['missing'], blocking }; }
  if (E.length >= 25 && (T.length / E.length < 0.4 || T.length / E.length > 2.3)) blocking.push('length-mismatch');
  const digits = (x) => (x.match(/\d[\d.,]*/g) || []).map((m) => m.replace(/[.,]/g, ''));
  const trValues = new Set(digits(T)); // "10 bin" = 10000, "2 milyon" = 2000000
  for (const m of T.matchAll(/(\d+)\s*(bin|milyon)/gi)) trValues.add(String(Number(m[1]) * (/bin/i.test(m[2]) ? 1e3 : 1e6)));
  if (digits(E).some((d) => !trValues.has(d))) blocking.push('number');
  const Tl = T.toLowerCase(), El = E.toLowerCase();
  for (const nm of names) { const k = nm.toLowerCase(); if (k.length >= 3 && El.includes(k) && !Tl.includes(k)) { blocking.push('name'); break; } }
  const laugh = /^(?:(?:ha|he|hi|ah|oh|hm+|mm+)[ !.,?-]*)+$/i.test(E); // laughter/interjections are legitimately identical in both languages
  if (/[\u4e00-\u9fff]/.test(T) || (!laugh && Tl === El && E.split(' ').length > 3)) blocking.push('untranslated');
  const cps = T.replace(/\s/g, '').length / Math.max(0.3, seconds || 0.3);
  if (cps > 21) all.push('timing'); if (cps > 26) blocking.push('timing');
  return { all: [...new Set([...all, ...blocking])], blocking: [...new Set(blocking)], cps };
}
const chunk = (arr, n) => { const o = []; for (let i = 0; i < arr.length; i += n) o.push(arr.slice(i, i + n)); return o; };

// ---------------------------------------------------------------- pipeline
export function createSubPipeline({ db, mediaDir, llm, sttUrl = process.env.STT_URL || 'http://eclipse-stt:8000', fetchImpl = fetch, log = console.log, env = process.env }) {
  const W = { correct: Number(env.SP_WINDOW_CORRECT || 10), translate: Number(env.SP_WINDOW_TRANSLATE || 10), review: Number(env.SP_WINDOW_REVIEW || 10) };
  const whisperModel = () => env.WHISPER_MODEL || 'small';
  const MAX_RECHECK = Number(env.SP_MAX_RECHECK || 8);

  db.exec(`
CREATE TABLE IF NOT EXISTS sp_runs(id INTEGER PRIMARY KEY AUTOINCREMENT, drama_id TEXT, ep_num INTEGER, model TEXT, language TEXT, duration REAL, secs REAL, created TEXT);
CREATE TABLE IF NOT EXISTS sp_raw(run_id INTEGER, drama_id TEXT, ep_num INTEGER, seq INTEGER, start REAL, end REAL, lang TEXT, text_orig TEXT, text_en_raw TEXT, PRIMARY KEY(run_id, seq));
CREATE TABLE IF NOT EXISTS sp_corrected(drama_id TEXT, ep_num INTEGER, seq INTEGER, run_id INTEGER, text_en TEXT, changed INTEGER, confidence TEXT, note TEXT, recheck TEXT, rechecked INTEGER DEFAULT 0, model TEXT, created TEXT, PRIMARY KEY(drama_id, ep_num, seq));
CREATE TABLE IF NOT EXISTS sp_translated(drama_id TEXT, ep_num INTEGER, seq INTEGER, text_tr TEXT, model TEXT, created TEXT, PRIMARY KEY(drama_id, ep_num, seq));
CREATE TABLE IF NOT EXISTS sp_final(drama_id TEXT, ep_num INTEGER, seq INTEGER, start REAL, end REAL, text_tr TEXT, verdict TEXT, issues TEXT, note TEXT, model TEXT, approved INTEGER DEFAULT 0, created TEXT, PRIMARY KEY(drama_id, ep_num, seq));
CREATE TABLE IF NOT EXISTS sp_memory(drama_id TEXT, after_ep INTEGER, data TEXT, created TEXT, PRIMARY KEY(drama_id, after_ep));
CREATE TABLE IF NOT EXISTS sp_episode(drama_id TEXT, ep_num INTEGER, stage TEXT, status TEXT, error TEXT, run_id INTEGER, stale INTEGER DEFAULT 0, overwrite_ok INTEGER DEFAULT 0,
  llm_model TEXT, priority INTEGER DEFAULT 0, manual INTEGER DEFAULT 0, stt_ms INTEGER DEFAULT 0, tokens_in INTEGER DEFAULT 0, tokens_out INTEGER DEFAULT 0, ai_ms INTEGER DEFAULT 0, stats TEXT DEFAULT '{}', created TEXT, updated TEXT, PRIMARY KEY(drama_id, ep_num));
CREATE VIRTUAL TABLE IF NOT EXISTS sp_fts USING fts5(text, drama_id UNINDEXED, ep_num UNINDEXED, seq UNINDEXED);
`);

  /** Asks the model for a window of lines; lines it skipped are re-requested (smaller prompt) up to 2 more times. */
  async function askWindow({ stage, system, items, makeUser, schema, perLine = 90, ctx }) {
    const got = new Map(); const extras = []; let model = null;
    const RECOVERABLE = /repeat limit|prediction aborted|valid JSON|empty/i; // model glitches, not infrastructure failures
    async function ask(list, depth) {
      let pending = list;
      for (let attempt = 0; attempt < 3 && pending.length; attempt++) {
        let r;
        try { r = await llm.chat({ stage, system, user: makeUser(pending), schema, maxTokens: budget(pending.length, perLine), ctx }); }
        catch (e) {
          if (!RECOVERABLE.test(e.message) || depth > 4) { if (RECOVERABLE.test(e.message)) return; throw e; }
          if (pending.length > 1) { const h = Math.ceil(pending.length / 2); log(`[subpipe] ${stage}: model glitch (${e.message}); splitting window ${pending.length} -> ${h}+${pending.length - h}`); await ask(pending.slice(0, h), depth + 1); await ask(pending.slice(h), depth + 1); return; }
          return; // a single line the model cannot handle: the caller's guards keep the raw line / flag it
        }
        bump(ctx.dramaId, ctx.epNum, r); model = r.model; extras.push(r.data);
        const want = new Set(pending.map((p) => p.seq));
        const rows = Array.isArray(r.data) ? r.data : asList(r.data?.segments);
        for (const x of rows) if (x && typeof x === 'object' && want.has(Number(x.seq))) got.set(Number(x.seq), x);
        const before = pending.length; pending = list.filter((i) => !got.has(i.seq));
        if (pending.length === before) break;
      }
    }
    await ask(items, 0);
    return { got, model: model || 'unknown', extras };
  }

  /** LLM call context: usage attribution + optional per-job model override (set via the API for A/B tests). */
  const cx = (d, n) => ({ dramaId: d, epNum: n, model: getEp(d, n)?.llm_model || undefined });
  for (const col of ['llm_model TEXT', 'priority INTEGER DEFAULT 0', 'manual INTEGER DEFAULT 0']) { try { db.exec(`ALTER TABLE sp_episode ADD COLUMN ${col}`); } catch { /* already present */ } }
  const getEp = (d, n) => db.prepare('SELECT * FROM sp_episode WHERE drama_id=? AND ep_num=?').get(d, n);
  const setEp = (d, n, patch) => {
    const keys = Object.keys(patch); if (!keys.length) return;
    db.prepare(`UPDATE sp_episode SET ${keys.map((k) => `${k}=?`).join(',')}, updated=? WHERE drama_id=? AND ep_num=?`).run(...keys.map((k) => patch[k]), now(), d, n);
  };
  const bump = (d, n, r) => { if (r) db.prepare('UPDATE sp_episode SET tokens_in=tokens_in+?, tokens_out=tokens_out+?, ai_ms=ai_ms+? WHERE drama_id=? AND ep_num=?').run(r.tokensIn || 0, r.tokensOut || 0, r.ms || 0, d, n); };
  const memAfter = (d, n) => { if (n <= 0) return emptyMemory(); const r = db.prepare('SELECT data FROM sp_memory WHERE drama_id=? AND after_ep=?').get(d, n); return r ? json(r.data, emptyMemory()) : null; };
  const saveMem = (d, n, m) => db.prepare('INSERT INTO sp_memory(drama_id,after_ep,data,created) VALUES(?,?,?,?) ON CONFLICT(drama_id,after_ep) DO UPDATE SET data=excluded.data, created=excluded.created').run(d, n, JSON.stringify(m), now());
  const mark = (d, n, stage, extra = {}) => setEp(d, n, { stage, ...extra });

  // ---- retrieval of relevant earlier dialogue (FTS5 over corrected English of previous episodes)
  function retrieve(dramaId, epNum, lines, limit = 6) {
    const toks = new Map();
    for (const l of lines) for (const w of clean(l).match(/[\p{L}][\p{L}'-]{3,}/gu) || []) {
      const lw = w.toLowerCase(); if (STOP.has(lw)) continue;
      toks.set(lw, (toks.get(lw) || 0) + (/^\p{Lu}/u.test(w) ? 3 : 1));
    }
    const q = [...toks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w]) => `"${w.replace(/"/g, '')}"`).join(' OR ');
    if (!q) return [];
    try {
      return db.prepare('SELECT ep_num, seq, text FROM sp_fts WHERE sp_fts MATCH ? AND drama_id=? AND CAST(ep_num AS INTEGER)<? ORDER BY bm25(sp_fts) LIMIT ?').all(q, dramaId, epNum, limit)
        .map((r) => `[ep ${r.ep_num}] ${r.text}`);
    } catch { return []; }
  }

  // ---- stage 1: transcription
  async function stageTranscribe(d, n, ep, memory) {
    const names = memoryNames(memory).slice(0, 20).join(', ');
    const t0 = Date.now();
    const res = await fetchImpl(`${sttUrl}/transcribe`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(60 * 60 * 1000),
      body: JSON.stringify({ file: ep.video, model: whisperModel(), prompt: names ? `Names: ${names}.` : null }) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`STT: ${out.error || res.status}`);
    if (!out.segments?.length) throw new Error('no speech detected');
    if (out.language !== 'en' && !out.english?.length) throw new Error('STT returned no English transcript');
    const en = out.language === 'en' ? out.segments.map((s) => clean(s.text)) : alignEnglish(out.segments, out.english);
    const run = db.prepare('INSERT INTO sp_runs(drama_id,ep_num,model,language,duration,secs,created) VALUES(?,?,?,?,?,?,?)').run(d, n, out.model, out.language, out.duration, out.secs, now());
    const runId = Number(run.lastInsertRowid);
    const ins = db.prepare('INSERT INTO sp_raw(run_id,drama_id,ep_num,seq,start,end,lang,text_orig,text_en_raw) VALUES(?,?,?,?,?,?,?,?,?)');
    out.segments.forEach((s, i) => ins.run(runId, d, n, i + 1, s.start, s.end, out.language, clean(s.text), en[i] || ''));
    setEp(d, n, { run_id: runId, stt_ms: Date.now() - t0 });
    return runId;
  }

  const rawRows = (runId) => db.prepare('SELECT * FROM sp_raw WHERE run_id=? ORDER BY seq').all(runId);

  // ---- stage 2: correction (+ audio re-decode for doubtful lines)
  async function stageCorrect(d, n, ep, memory, runId) {
    const raw = rawRows(runId);
    const done = new Set(db.prepare('SELECT seq FROM sp_corrected WHERE drama_id=? AND ep_num=?').all(d, n).map((r) => r.seq));
    const lang = raw[0]?.lang || 'en';
    let rechecks = db.prepare('SELECT COUNT(*) c FROM sp_corrected WHERE drama_id=? AND ep_num=? AND rechecked=1').get(d, n).c;
    const memText = renderMemory(memory);
    for (const win of chunk(raw, W.correct)) {
      if (win.every((r) => done.has(r.seq))) continue;
      const prev = db.prepare('SELECT text_en FROM sp_corrected WHERE drama_id=? AND ep_num=? AND seq<? ORDER BY seq DESC LIMIT 4').all(d, n, win[0].seq).reverse().map((r) => r.text_en);
      const following = raw.filter((r) => r.seq > win[win.length - 1].seq).slice(0, 3).map((r) => ({ seq: r.seq, en_raw: r.text_en_raw }));
      const retrieved = retrieve(d, n, win.map((r) => r.text_en_raw));
      const makeUser = (items) => `SERIES MEMORY:\n${memText}\n\nRELEVANT EARLIER LINES (from previous episodes):\n${retrieved.join('\n') || '(none)'}\n\nPREVIOUSLY CORRECTED LINES OF THIS EPISODE:\n${prev.join('\n') || '(start of episode)'}\n\nINPUT_JSON:\n${JSON.stringify({ source_language: lang, segments: items.map((r) => ({ seq: r.seq, start: r.start, end: r.end, ...(lang !== 'en' ? { original: r.text_orig } : {}), en_raw: r.text_en_raw })), following_lines: following })}`;
      const asked = await askWindow({ stage: 'correct', system: SYS_CORRECT, items: win, makeUser, schema: SCHEMA.correct, perLine: 80, ctx: cx(d, n) });
      const r = { model: asked.model };
      const byseq = asked.got;
      const known = new Set([...memoryNames(memory).flatMap((x) => x.toLowerCase().split(/\s+/)), ...prev.join(' ').toLowerCase().split(/\W+/)]);
      const rows = win.map((row) => {
        const s = byseq.get(row.seq); const base = row.text_en_raw || row.text_orig;
        const sn = stripNotes(s?.text); let text = sn.text, confidence = ['high', 'medium', 'low'].includes(s?.confidence) ? s.confidence : 'medium', note = clean([s?.note, sn.notes].filter(Boolean).join('; ')), recheck = s?.recheck && !/^(none|null|no|n.a)$/i.test(clean(s.recheck)) ? clean(s.recheck) : null;
        if (!text) { text = base; confidence = 'low'; note = 'guard: model returned no line after retries, raw kept'; }
        else if (normNoise(text) === normNoise(base)) { text = clean(base); note = ''; if (confidence === 'low') confidence = 'medium'; } // cosmetic-only rewrite (quotes, numerals) => keep raw exactly
        else if (base && (text.length > base.length * 2.2 + 12 || text.length < base.length * 0.4 - 2)) { text = base; confidence = 'low'; note = 'guard: length changed too much, raw kept'; }
        else { // unexplained new capitalised word => possible invention => verify against the audio
          const rawLow = `${row.text_en_raw} ${row.text_orig}`.toLowerCase();
          const invented = (text.match(/(?<=[a-z,;] )[A-Z][a-z]{2,}/g) || []).filter((w) => !rawLow.includes(w.toLowerCase()) && !known.has(w.toLowerCase()));
          if (invented.length && !recheck) { recheck = `new name not in transcript: ${invented.join(', ')}`; confidence = 'low'; }
        }
        return { row, text, confidence, note, recheck, rechecked: 0 };
      });
      // re-decode the audio of doubtful lines (bounded) and let the model adjudicate A (current) vs B (re-decode)
      const doubts = rows.filter((x) => x.recheck && rechecks < MAX_RECHECK).slice(0, Math.max(0, MAX_RECHECK - rechecks));
      if (doubts.length) {
        const cands = [];
        for (const x of doubts) {
          try {
            const rr = await fetchImpl(`${sttUrl}/retranscribe`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10 * 60 * 1000),
              body: JSON.stringify({ file: ep.video, model: whisperModel(), start: x.row.start, end: x.row.end, language: lang, beam: 8, prompt: `Names: ${memoryNames(memory).slice(0, 15).join(', ')}.${prev.length ? ` ${prev[prev.length - 1]}` : ''}` }) });
            const o = await rr.json().catch(() => ({}));
            if (!rr.ok) throw new Error(o.error || rr.status);
            cands.push({ x, b: clean(lang === 'en' ? o.text : o.english) });
            x.rechecked = 1; rechecks++;
          } catch (e) { log(`[subpipe] re-decode failed ep${n} seq${x.row.seq}: ${e.message}`); }
        }
        const usable = cands.filter((c) => c.b);
        if (usable.length) {
          const adj = await llm.chat({ stage: 'correct', system: SYS_ADJUDICATE, schema: SCHEMA.adjudicate, maxTokens: budget(usable.length, 80), ctx: cx(d, n),
            user: `SERIES MEMORY:\n${memText}\n\nCONTEXT (previous lines):\n${prev.join('\n') || '(none)'}\n\nINPUT_JSON:\n${JSON.stringify({ segments: usable.map((c) => ({ seq: c.x.row.seq, reason: c.x.recheck, a: c.x.text, b: c.b, raw: c.x.row.text_en_raw })) })}` });
          bump(d, n, adj);
          for (const s of Array.isArray(adj.data?.segments) ? adj.data.segments : []) {
            const c = usable.find((u) => u.x.row.seq === Number(s.seq)); if (!c) continue;
            if (s.decision === 'unrecoverable') { c.x.note = `${c.x.note ? `${c.x.note}; ` : ''}unrecoverable after re-decode`; c.x.confidence = 'low'; }
            else if (clean(s.text) && (s.decision === 'use_b' || s.decision === 'merge' || s.decision === 'keep_a')) { if (clean(s.text) !== c.x.text) c.x.note = `${c.x.note ? `${c.x.note}; ` : ''}re-decoded (${s.decision})`; c.x.text = clean(s.text); c.x.confidence = c.x.confidence === 'low' ? 'medium' : c.x.confidence; }
          }
        }
      }
      const ins = db.prepare('INSERT OR REPLACE INTO sp_corrected(drama_id,ep_num,seq,run_id,text_en,changed,confidence,note,recheck,rechecked,model,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
      const fts = db.prepare('INSERT INTO sp_fts(text,drama_id,ep_num,seq) VALUES(?,?,?,?)');
      for (const x of rows) {
        ins.run(d, n, x.row.seq, runId, x.text, x.text !== clean(x.row.text_en_raw) ? 1 : 0, x.confidence, x.note, x.recheck, x.rechecked, r.model, now());
        fts.run(x.text, d, n, x.row.seq);
      }
    }
  }

  // ---- stage 3: memory snapshot after this episode (deltas merged, never lost)
  async function stageMemory(d, n, before) {
    if (memAfter(d, n)) return;
    const lines = db.prepare('SELECT seq, text_en FROM sp_corrected WHERE drama_id=? AND ep_num=? ORDER BY seq').all(d, n).map((r) => `${r.seq}. ${r.text_en}`);
    let mem = before;
    for (const part of chunk(lines, 70)) {
      const r = await llm.chat({ stage: 'memory', system: SYS_MEMORY, schema: SCHEMA.memory, maxTokens: 1500, ctx: cx(d, n),
        user: `CURRENT MEMORY:\n${renderMemory(mem, { maxChars: 3000 })}\n\nEPISODE ${n} CORRECTED TRANSCRIPT${lines.length > 70 ? ' (part)' : ''}:\n${part.join('\n')}` });
      bump(d, n, r);
      mem = mergeMemory(mem, r.data && typeof r.data === 'object' ? r.data : {}, n);
    }
    saveMem(d, n, mem);
  }

  // ---- stage 4: translation
  async function stageTranslate(d, n, mem) {
    const rows = db.prepare('SELECT c.seq, c.text_en, r.start, r.end FROM sp_corrected c JOIN sp_raw r ON r.run_id=c.run_id AND r.seq=c.seq WHERE c.drama_id=? AND c.ep_num=? ORDER BY c.seq').all(d, n);
    const done = new Set(db.prepare('SELECT seq FROM sp_translated WHERE drama_id=? AND ep_num=?').all(d, n).map((r) => r.seq));
    let working = mem;
    for (const win of chunk(rows, W.translate)) {
      if (win.every((r) => done.has(r.seq))) continue;
      const memText = renderMemory(working, { forTranslation: true }); // includes Turkish renderings fixed by earlier windows
      const prev = db.prepare(`SELECT c.text_en en, t.text_tr tr FROM sp_corrected c JOIN sp_translated t ON t.drama_id=c.drama_id AND t.ep_num=c.ep_num AND t.seq=c.seq
        WHERE c.drama_id=? AND c.ep_num=? AND c.seq<? ORDER BY c.seq DESC LIMIT 4`).all(d, n, win[0].seq).reverse();
      const following = rows.filter((r) => r.seq > win[win.length - 1].seq).slice(0, 2).map((r) => ({ seq: r.seq, en: r.text_en }));
      const makeUser = (items) => `SERIES MEMORY:\n${memText}\n\nPREVIOUS LINES (English => your Turkish):\n${prev.map((p) => `${p.en} => ${p.tr}`).join('\n') || '(start of episode)'}\n\nINPUT_JSON:\n${JSON.stringify({ segments: items.map((r) => ({ seq: r.seq, en: r.text_en, seconds: Math.round((r.end - r.start) * 10) / 10 })), following_lines: following })}`;
      const asked = await askWindow({ stage: 'translate', system: SYS_TRANSLATE, items: win, makeUser, schema: SCHEMA.translate, perLine: 110, ctx: cx(d, n) });
      const r = { model: asked.model, data: { glossary_additions: asked.extras.flatMap((x) => asList(x?.glossary_additions)) } };
      const byseq = asked.got;
      const ins = db.prepare('INSERT OR REPLACE INTO sp_translated(drama_id,ep_num,seq,text_tr,model,created) VALUES(?,?,?,?,?,?)');
      for (const row of win) ins.run(d, n, row.seq, stripNotes(byseq.get(row.seq)?.tr).text, r.model, now());
      const add = r.data.glossary_additions.filter((g) => g && typeof g === 'object' && g.term && g.tr).map((g) => ({ term: g.term, tr: g.tr, note: g.note || '', tr_locked: true }));
      if (add.length) { working = mergeMemory(working, { glossary: add }, n); saveMem(d, n, working); }
    }
  }

  /** Re-translates ONE line with an explicit defect list (numbers/names that must appear, length, reading speed). */
  async function repairLine(d, n, row, defects, mem) {
    const numbers = (row.text_en.match(/\d[\d.,]*/g) || []);
    const hint = `Previous attempt had these defects: ${defects.join(', ')}. Translate THIS line again, carefully and completely: keep every number (${numbers.join(', ') || 'none'}), keep character names unchanged, translate all of the meaning of the English line and nothing else, at most ${Math.max(12, Math.floor(26 * Math.max(0.3, row.end - row.start)))} characters.`;
    try {
      const r = await askWindow({ stage: 'translate', system: SYS_TRANSLATE, items: [row], schema: SCHEMA.translate, perLine: 150, ctx: cx(d, n),
        makeUser: (items) => `SERIES MEMORY:\n${renderMemory(mem, { forTranslation: true })}\n\n${hint}\n\nINPUT_JSON:\n${JSON.stringify({ segments: items.map((x) => ({ seq: x.seq, en: x.text_en })) })}` });
      return stripNotes(r.got.get(row.seq)?.tr).text || null;
    } catch (e) { log(`[subpipe] repair failed ep${n} seq${row.seq}: ${e.message}`); return null; }
  }

  // ---- stage 5: independent review + deterministic checks
  async function stageReview(d, n, mem) {
    const rows = db.prepare(`SELECT c.seq, c.text_en, c.confidence, t.text_tr, r.start, r.end FROM sp_corrected c
      JOIN sp_raw r ON r.run_id=c.run_id AND r.seq=c.seq JOIN sp_translated t ON t.drama_id=c.drama_id AND t.ep_num=c.ep_num AND t.seq=c.seq
      WHERE c.drama_id=? AND c.ep_num=? ORDER BY c.seq`).all(d, n);
    const done = new Set(db.prepare('SELECT seq FROM sp_final WHERE drama_id=? AND ep_num=?').all(d, n).map((r) => r.seq));
    const reviewMem = memAfter(d, n) || mem; const memText = renderMemory(reviewMem, { forTranslation: true });
    const charNames = (reviewMem.characters || []).flatMap((c) => [c.name, ...(c.aliases || [])]).filter(Boolean);
    for (const win of chunk(rows, W.review)) {
      if (win.every((r) => done.has(r.seq))) continue;
      const makeUser = (items) => `SERIES MEMORY:\n${memText}\n\nINPUT_JSON:\n${JSON.stringify({ segments: items.map((r) => ({ seq: r.seq, seconds: Math.round((r.end - r.start) * 10) / 10, en: r.text_en, tr: r.text_tr })) })}`;
      const asked = await askWindow({ stage: 'review', system: SYS_REVIEW, items: win, makeUser, schema: SCHEMA.review, perLine: 120, ctx: cx(d, n) });
      const r = { model: asked.model };
      const byseq = asked.got;
      const ins = db.prepare('INSERT OR REPLACE INTO sp_final(drama_id,ep_num,seq,start,end,text_tr,verdict,issues,note,model,approved,created) VALUES(?,?,?,?,?,?,?,?,?,?,0,?)');
      for (const row of win) {
        const s = byseq.get(row.seq);
        let text = stripNotes(s?.tr).text || row.text_tr, verdict = ['ok', 'revised', 'flagged'].includes(s?.verdict) ? s.verdict : 'ok';
        const issues = Array.isArray(s?.issues) ? s.issues.map(String) : []; let note = tidy(s?.note);
        if (verdict === 'revised' && clean(text) === clean(row.text_tr)) { verdict = 'ok'; note = ''; } // a "revision" that changes nothing is not one
        const dur = Math.max(0.3, row.end - row.start);
        let det = checkLine(row.text_en, text, dur, charNames);
        if (det.blocking.length) { // one focused repair attempt for this single line
          const fixed = await repairLine(d, n, row, det.blocking, reviewMem);
          if (fixed && !checkLine(row.text_en, fixed, dur, charNames).blocking.length) { note = `${note ? `${note}; ` : ''}auto-repaired (${det.blocking.join(', ')})`; text = fixed; verdict = 'revised'; det = checkLine(row.text_en, text, dur, charNames); }
        }
        issues.push(...det.all); if (det.blocking.length) { verdict = 'flagged'; note = `${note ? `${note}; ` : ''}unresolved: ${det.blocking.join(', ')}`; }
        if (!text) { verdict = 'flagged'; note = 'no translation produced'; }
        ins.run(d, n, row.seq, row.start, row.end, text, verdict, JSON.stringify([...new Set(issues)]), note, r.model, now());
      }
    }
  }

  // ---- stage 6: publish
  const isManual = (t) => t.lang === 'tr' && !t.auto && !t.ai;
  function publish(dramaId, n, { force = false } = {}) {
    const ep = db.prepare('SELECT * FROM episodes WHERE drama_id=? AND num=?').get(dramaId, n);
    const rows = db.prepare('SELECT * FROM sp_final WHERE drama_id=? AND ep_num=? ORDER BY seq').all(dramaId, n).map((r) => ({ start: r.start, end: r.end, text: r.text_tr }));
    if (!ep || !rows.length) throw new Error('nothing to publish');
    const subs = json(ep.subtitles, []);
    const manual = subs.find(isManual);
    if (manual && !force) { db.prepare('UPDATE sp_final SET approved=0 WHERE drama_id=? AND ep_num=?').run(dramaId, n); return 'needs_approval'; }
    const base = `library/${dramaId}/e${String(n).padStart(3, '0')}`;
    if (manual) { const old = path.join(mediaDir, manual.file); if (fs.existsSync(old)) fs.copyFileSync(old, path.join(mediaDir, `${base}.tr.manual-backup.vtt`)); }
    const rel = `${base}.tr.vtt`;
    fs.writeFileSync(path.join(mediaDir, rel), buildVtt(rows));
    const next = subs.filter((t) => t.lang !== 'tr').concat([{ lang: 'tr', label: 'TR (AI)', file: rel, auto: true, ai: true }]);
    db.prepare('UPDATE episodes SET subtitles=? WHERE id=?').run(JSON.stringify(next), ep.id);
    db.prepare('UPDATE sp_final SET approved=1 WHERE drama_id=? AND ep_num=?').run(dramaId, n);
    return 'published';
  }

  // ---- episode driver (idempotent per stage => resumable)
  async function processEpisode(d, n) {
    const ep = db.prepare('SELECT * FROM episodes WHERE drama_id=? AND num=? AND video!=\'\'').get(d, n);
    if (!ep) throw new Error('episode video not found');
    let state0 = getEp(d, n);
    const before = memAfter(d, n - 1) || (state0.manual ? emptyMemory() : null);
    if (!before) throw new Error(`series memory after episode ${n - 1} is missing`);
    let state = getEp(d, n);
    let runId = state.run_id;
    if (!runId || !db.prepare('SELECT 1 FROM sp_raw WHERE run_id=?').get(runId)) { mark(d, n, 'transcribe'); runId = await stageTranscribe(d, n, ep, before); }
    if (getEp(d, n).manual) { setEp(d, n, { stage: 'raw ready', status: 'awaiting_external', error: null }); return; } // external editor mode: corrected/translated text is imported via importExternal()
    mark(d, n, 'correct'); await stageCorrect(d, n, ep, before, runId);
    mark(d, n, 'memory'); await stageMemory(d, n, before);
    const after = memAfter(d, n);
    mark(d, n, 'translate'); await stageTranslate(d, n, after);
    mark(d, n, 'review'); await stageReview(d, n, memAfter(d, n));
    mark(d, n, 'publish');
    const res = publish(d, n, { force: Boolean(getEp(d, n).overwrite_ok) });
    const f = db.prepare('SELECT verdict, COUNT(*) c FROM sp_final WHERE drama_id=? AND ep_num=? GROUP BY verdict').all(d, n);
    const c = db.prepare('SELECT SUM(changed) changed, SUM(rechecked) rechecked, SUM(confidence=\'low\') low, COUNT(*) total FROM sp_corrected WHERE drama_id=? AND ep_num=?').get(d, n);
    setEp(d, n, { stage: res === 'published' ? 'published' : 'awaiting approval', status: res === 'published' ? 'done' : 'needs_approval', error: null,
      stats: JSON.stringify({ segments: c.total, corrected: c.changed, rechecked: c.rechecked, lowConfidence: c.low, verdicts: Object.fromEntries(f.map((x) => [x.verdict, x.c])) }) });
  }

  // ---- queue
  let running = false;
  function runnable(row) {
    if (row.ep_num <= 1 || row.manual) return true;
    const prev = getEp(row.drama_id, row.ep_num - 1);
    if (prev) return ['done', 'needs_approval'].includes(prev.status);
    return Boolean(memAfter(row.drama_id, row.ep_num - 1));
  }
  async function kick() {
    if (running) return; running = true;
    try {
      for (;;) {
        const row = db.prepare("SELECT * FROM sp_episode WHERE status IN ('queued','running') ORDER BY priority DESC, drama_id, ep_num").all().find(runnable);
        if (!row) break;
        setEp(row.drama_id, row.ep_num, { status: 'running', error: null });
        try { await processEpisode(row.drama_id, row.ep_num); }
        catch (e) { log(`[subpipe] ${row.drama_id} ep${row.ep_num} failed: ${e.message}`); setEp(row.drama_id, row.ep_num, { status: 'failed', error: String(e.message || e).slice(0, 400) }); }
      }
    } finally { running = false; }
  }

  const STAGE_ORDER = ['transcribe', 'correct', 'translate', 'review'];
  /** Removes the outputs of `from` (and everything after it) for one episode. Raw Whisper runs are never deleted. */
  function resetFrom(d, n, from) {
    const i = STAGE_ORDER.indexOf(from);
    if (i <= 0) db.prepare('UPDATE sp_episode SET run_id=NULL WHERE drama_id=? AND ep_num=?').run(d, n); // new raw run; old runs stay
    if (i <= 1) { db.prepare('DELETE FROM sp_corrected WHERE drama_id=? AND ep_num=?').run(d, n); db.prepare('DELETE FROM sp_fts WHERE drama_id=? AND ep_num=?').run(d, n); db.prepare('DELETE FROM sp_memory WHERE drama_id=? AND after_ep=?').run(d, n); }
    if (i <= 2) db.prepare('DELETE FROM sp_translated WHERE drama_id=? AND ep_num=?').run(d, n);
    db.prepare('DELETE FROM sp_final WHERE drama_id=? AND ep_num=?').run(d, n);
    db.prepare('UPDATE sp_episode SET stale=1 WHERE drama_id=? AND ep_num>?').run(d, n); // later episodes were built on the old context of this one
  }

  /** enqueue(drama, nums|null, {from, overwriteOk}) - always includes earlier episodes that have no memory snapshot yet. */
  function enqueue(dramaId, nums, { from = null, overwriteOk = false, model = null, priority = null, manual = null } = {}) {
    const eps = db.prepare("SELECT num FROM episodes WHERE drama_id=? AND video!='' ORDER BY num").all(dramaId).map((e) => e.num);
    let want = nums ? eps.filter((x) => nums.includes(x)) : eps.filter((x) => { const r = getEp(dramaId, x); return !r || !['done', 'needs_approval'].includes(r.status); });
    if (!manual) for (const x of [...want]) for (const e of eps) if (e < x && !memAfter(dramaId, e) && !want.includes(e) && !(getEp(dramaId, e) && ['done', 'needs_approval'].includes(getEp(dramaId, e).status))) want.push(e);
    want = [...new Set(want)].sort((a, b) => a - b);
    // an episode that is being processed right now must not be reset underneath the running job
    const busy = want.filter((x) => getEp(dramaId, x)?.status === 'running');
    want = want.filter((x) => !busy.includes(x));
    for (const x of want) {
      const row = getEp(dramaId, x);
      if (!row) db.prepare("INSERT INTO sp_episode(drama_id,ep_num,stage,status,created,updated) VALUES(?,?,'queued','queued',?,?)").run(dramaId, x, now(), now());
      else {
        if (from && nums && nums.includes(x)) { resetFrom(dramaId, x, from); }
        setEp(dramaId, x, { status: 'queued', error: null, stage: 'queued', tokens_in: from ? 0 : row.tokens_in, tokens_out: from ? 0 : row.tokens_out, ai_ms: from ? 0 : row.ai_ms });
      }
      if (overwriteOk && nums && nums.includes(x)) setEp(dramaId, x, { overwrite_ok: 1 });
      if (manual !== null) setEp(dramaId, x, { manual: manual ? 1 : 0 });
      if (priority !== null) setEp(dramaId, x, { priority: priority ? 1 : 0 }); // priority drama jumps ahead of other queued dramas (never preempts the running episode)
      if (model !== null && nums && nums.includes(x)) setEp(dramaId, x, { llm_model: String(model).slice(0, 120) || null }); // '' clears the override
      setEp(dramaId, x, { stale: 0 });
    }
    kick();
    want.busy = busy; // episodes skipped because a job is running on them
    return want;
  }

  /** External editor mode: corrected English + Turkish written by someone/something outside the built-in LLM stages (e.g. a chat assistant or a human).
   *  Stored in the same separate tables, checked by the same deterministic QC, published with the same protections. */
  function importExternal(d, n, { corrected = [], translated = [], model = 'external' } = {}) {
    const st = getEp(d, n); if (!st?.run_id) throw new Error('no raw transcript for this episode yet');
    const raw = rawRows(st.run_id);
    const en = new Map(corrected.map((x) => [Number(x.seq), clean(x.text_en ?? x.text)]));
    const tr = new Map(translated.map((x) => [Number(x.seq), clean(x.tr ?? x.text_tr)]));
    // corrected English may list only the lines that changed: the rest keeps the raw Whisper text
    for (const r of raw) if (!en.has(r.seq)) en.set(r.seq, clean(r.text_en_raw || r.text_orig));
    const missing = raw.filter((r) => !tr.has(r.seq)).map((r) => r.seq);
    if (missing.length) throw new Error(`missing lines for seq: ${missing.slice(0, 20).join(', ')}`);
    const names = (memAfter(d, n - 1) || emptyMemory()).characters.flatMap((c) => [c.name, ...(c.aliases || [])]);
    db.exec('BEGIN');
    try {
      for (const t of ['sp_corrected', 'sp_translated', 'sp_final']) db.prepare(`DELETE FROM ${t} WHERE drama_id=? AND ep_num=?`).run(d, n);
      db.prepare('DELETE FROM sp_fts WHERE drama_id=? AND ep_num=?').run(d, n);
      const iC = db.prepare('INSERT INTO sp_corrected(drama_id,ep_num,seq,run_id,text_en,changed,confidence,note,recheck,rechecked,model,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
      const iT = db.prepare('INSERT INTO sp_translated(drama_id,ep_num,seq,text_tr,model,created) VALUES(?,?,?,?,?,?)');
      const iF = db.prepare('INSERT INTO sp_final(drama_id,ep_num,seq,start,end,text_tr,verdict,issues,note,model,approved,created) VALUES(?,?,?,?,?,?,?,?,?,?,0,?)');
      const fts = db.prepare('INSERT INTO sp_fts(text,drama_id,ep_num,seq) VALUES(?,?,?,?)');
      for (const r of raw) {
        const e = en.get(r.seq), t = stripNotes(tr.get(r.seq)).text;
        iC.run(d, n, r.seq, st.run_id, e, normNoise(e) !== normNoise(r.text_en_raw) ? 1 : 0, 'high', '', null, 0, model, now());
        iT.run(d, n, r.seq, t, model, now());
        const det = t ? checkLine(e, t, r.end - r.start, names) : { all: [], blocking: [] };
        iF.run(d, n, r.seq, r.start, r.end, t, det.blocking.length ? 'flagged' : 'ok', JSON.stringify(det.all), det.blocking.length ? `unresolved: ${det.blocking.join(', ')}` : '', model, now());
        if (e) fts.run(e, d, n, r.seq);
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    const res = publish(d, n, { force: Boolean(getEp(d, n).overwrite_ok) });
    const f = db.prepare('SELECT verdict, COUNT(*) c FROM sp_final WHERE drama_id=? AND ep_num=? GROUP BY verdict').all(d, n);
    setEp(d, n, { stage: res === 'published' ? 'published' : 'awaiting approval', status: res === 'published' ? 'done' : 'needs_approval', error: null, llm_model: model,
      stats: JSON.stringify({ segments: raw.length, corrected: db.prepare('SELECT SUM(changed) c FROM sp_corrected WHERE drama_id=? AND ep_num=?').get(d, n).c, rechecked: 0, lowConfidence: 0, verdicts: Object.fromEntries(f.map((x) => [x.verdict, x.c])), external: true }) });
    return res;
  }

  /** Explicit approval: attach the finished AI subtitle even over a manually uploaded one (the manual file is backed up). */
  function approve(dramaId, n) {
    const row = getEp(dramaId, n); if (!row) throw new Error('no AI subtitle for this episode');
    const res = publish(dramaId, n, { force: true });
    setEp(dramaId, n, { status: 'done', stage: 'published', overwrite_ok: 1 });
    return res;
  }

  function status(dramaId) {
    const eps = db.prepare("SELECT num FROM episodes WHERE drama_id=? AND video!='' ORDER BY num").all(dramaId).map((e) => e.num);
    const cnt = (t, n) => db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE drama_id=? AND ep_num=?`).get(dramaId, n).c;
    return eps.map((n) => {
      const r = getEp(dramaId, n);
      if (!r) return { num: n, status: 'none' };
      const run = r.run_id ? db.prepare('SELECT * FROM sp_runs WHERE id=?').get(r.run_id) : null;
      return { num: n, status: r.status, stage: r.stage, error: r.error, stale: Boolean(r.stale), language: run?.language || null, whisper: run ? { model: run.model, secs: run.secs, duration: run.duration } : null,
        counts: { raw: r.run_id ? db.prepare('SELECT COUNT(*) c FROM sp_raw WHERE run_id=?').get(r.run_id).c : 0, corrected: cnt('sp_corrected', n), translated: cnt('sp_translated', n), final: cnt('sp_final', n), approved: db.prepare('SELECT COUNT(*) c FROM sp_final WHERE drama_id=? AND ep_num=? AND approved=1').get(dramaId, n).c },
        stats: json(r.stats, {}), llmModel: r.llm_model || null, tokensIn: r.tokens_in, tokensOut: r.tokens_out, aiMs: r.ai_ms, sttMs: r.stt_ms, updated: r.updated };
    });
  }

  /** Side-by-side view of every stage for QA in the admin panel. */
  function segments(dramaId, n) {
    const r = getEp(dramaId, n); if (!r?.run_id) return [];
    return db.prepare(`SELECT w.seq, w.start, w.end, w.lang, w.text_orig, w.text_en_raw, c.text_en, c.confidence, c.note cnote, c.recheck, c.rechecked, t.text_tr tr_draft, f.text_tr final, f.verdict, f.issues, f.note fnote, f.approved
      FROM sp_raw w LEFT JOIN sp_corrected c ON c.drama_id=w.drama_id AND c.ep_num=w.ep_num AND c.seq=w.seq
      LEFT JOIN sp_translated t ON t.drama_id=w.drama_id AND t.ep_num=w.ep_num AND t.seq=w.seq
      LEFT JOIN sp_final f ON f.drama_id=w.drama_id AND f.ep_num=w.ep_num AND f.seq=w.seq WHERE w.run_id=? ORDER BY w.seq`).all(r.run_id).map((x) => ({ ...x, issues: json(x.issues, []) }));
  }

  function resumeOnStartup() { db.prepare("UPDATE sp_episode SET status='queued' WHERE status='running'").run(); kick(); }

  return { enqueue, importExternal, approve, status, segments, kick, resumeOnStartup, memory: (d, n) => memAfter(d, n), publish, config: { windows: W, maxRecheck: MAX_RECHECK, whisperModel: whisperModel() } };
}
