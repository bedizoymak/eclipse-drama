// TV copies: some H.264 that phones play fine cannot be decoded by Samsung TVs. Measured on a QE55S90H (Tizen 10):
// portrait 720x1280 / 1080x1920 streams with 9–16 reference frames fail (HTML5 PIPELINE_ERROR_DECODE, AVPlay
// NOT_SUPPORTED_FORMAT); the same content with ≤6 refs plays. For such episodes a separate TV copy is made next to
// the original (eNNN.mp4 -> eNNN.tv.mp4: short side ≤720 px, High@4.1, 4 refs, 2 s keyframes). The original is never
// modified; /play hands the copy to TV clients only, phones keep the original.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { probe } from './media.mjs';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';

// ---- minimal ISO-BMFF + H.264 SPS reader (only what videoCompat needs)
function readAt(fd, pos, len) { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, pos); return b.subarray(0, n); }
function* boxesIn(b, s, e) {
  let o = s;
  while (o + 8 <= e) {
    let size = b.readUInt32BE(o), hdr = 8; const type = b.toString('latin1', o + 4, o + 8);
    if (size === 1) { size = Number(b.readBigUInt64BE(o + 8)); hdr = 16; } else if (size === 0) size = e - o;
    if (size < hdr) return; yield { type, s: o + hdr, e: Math.min(e, o + size) }; o += size;
  }
}
/** Locates the moov box (start or end of file) and returns it as a buffer, or null. */
function readMoov(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const total = fs.fstatSync(fd).size; let pos = 0;
    while (pos + 8 <= total) {
      const h = readAt(fd, pos, 16); if (h.length < 8) return null;
      let size = h.readUInt32BE(0), hdr = 8; const type = h.toString('latin1', 4, 8);
      if (size === 1) { size = Number(h.readBigUInt64BE(8)); hdr = 16; } else if (size === 0) size = total - pos;
      if (size < hdr) return null;
      if (type === 'moov') return size > 64 * 1048576 ? null : readAt(fd, pos, size);
      pos += size;
    }
    return null;
  } finally { fs.closeSync(fd); }
}
function parseSps(nal) {
  const r = []; for (let i = 0; i < nal.length; i++) { if (i > 1 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0) continue; r.push(nal[i]); }
  let bit = 8; const bitAt = () => { if ((bit >> 3) >= r.length) throw new Error('sps eof'); return (r[bit >> 3] >> (7 - (bit++ & 7))) & 1; };
  const u = (n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 2 + bitAt(); return v; };
  const ue = () => { let z = 0; while (!bitAt()) if (++z > 31) throw new Error('bad ue'); return 2 ** z - 1 + u(z); };
  const se = () => { const k = ue(); return k & 1 ? (k + 1) / 2 : -k / 2; };
  const profile = u(8); u(8); const level = u(8); ue();
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
    const chroma = ue(); if (chroma === 3) u(1); ue(); ue(); u(1);
    if (u(1)) for (let i = 0; i < (chroma !== 3 ? 8 : 12); i++) if (u(1)) { let last = 8, next = 8; for (let j = 0; j < (i < 6 ? 16 : 64); j++) { if (next) next = (last + se() + 256) % 256; last = next || last; } }
  }
  ue(); const poc = ue();
  if (poc === 0) ue(); else if (poc === 1) { u(1); se(); se(); const n = ue(); for (let i = 0; i < n; i++) se(); }
  const refs = ue(); u(1); ue(); ue(); if (!u(1)) u(1); u(1); if (u(1)) { ue(); ue(); ue(); ue(); }
  let maxDecBuf = 0;
  if (u(1)) { // VUI → bitstream_restriction.max_dec_frame_buffering
    if (u(1) && u(8) === 255) { u(16); u(16); } if (u(1)) u(1); if (u(1)) { u(4); if (u(1)) u(24); } if (u(1)) { ue(); ue(); } if (u(1)) { u(32); u(32); u(1); }
    const hrd = () => { const n = ue() + 1; u(8); for (let i = 0; i < n; i++) { ue(); ue(); u(1); } u(20); };
    const nal = u(1); if (nal) hrd(); const vcl = u(1); if (vcl) hrd(); if (nal || vcl) u(1); u(1);
    if (u(1)) { u(1); ue(); ue(); ue(); ue(); ue(); maxDecBuf = ue(); }
  }
  return { profile, level, refs, maxDecBuf };
}
/** {refs, level, profile} of the first H.264 track of an mp4/mov, or null when it cannot be read. refs = max(num_ref_frames, max_dec_frame_buffering). */
export function mp4H264Params(file) {
  try {
    const b = readMoov(file); if (!b) return null;
    const find = (s, e, path) => { let cur = [{ s, e }]; for (const t of path) cur = cur.flatMap((c) => [...boxesIn(b, c.s, c.e)].filter((x) => x.type === t)); return cur; };
    for (const stsd of find(8, b.length, ['trak', 'mdia', 'minf', 'stbl', 'stsd'])) {
      const entry = [...boxesIn(b, stsd.s + 8, stsd.e)][0]; if (!entry || !/^avc[13]$/.test(entry.type)) continue;
      const avcC = [...boxesIn(b, entry.s + 78, entry.e)].find((x) => x.type === 'avcC'); if (!avcC) continue;
      const len = b.readUInt16BE(avcC.s + 6); const s = parseSps(b.subarray(avcC.s + 8, avcC.s + 8 + len));
      return { refs: Math.max(s.refs, s.maxDecBuf), level: s.level, profile: s.profile };
    }
  } catch { /* unreadable → caller falls back to ffprobe data */ }
  return null;
}

export const MAX_REFS = 6;
const H264_PROFILE_IDC = new Set([66, 77, 100]); // Baseline, Main, High (8-bit 4:2:0)

/** Reasons the original cannot be decoded by the TV (empty = plays as is). */
export async function tvIncompatibility(file) {
  const info = await probe(file);
  const v = info.video || {}; const reasons = [];
  if (v.codec !== 'h264') reasons.push(`codec ${v.codec}`);
  else {
    const p = mp4H264Params(file);
    if (p && p.refs > MAX_REFS) reasons.push(`refs ${p.refs}`);
    if (p && !H264_PROFILE_IDC.has(p.profile)) reasons.push(`profile_idc ${p.profile}`);
  }
  return { reasons, info };
}

/** Relative media path of the TV copy for an episode video (library/x/e001.mp4 -> library/x/e001.tv.mp4). */
export const tvPathFor = (rel) => rel.replace(/\.mp4$/i, '') + '.tv.mp4';

/** The TV copy to serve for `rel`, or null (missing, or older than a re-imported original). */
export function freshTvCopy(mediaDir, rel) {
  try { const tv = tvPathFor(rel); return fs.statSync(path.join(mediaDir, tv)).mtimeMs >= fs.statSync(path.join(mediaDir, rel)).mtimeMs ? tv : null; } catch { return null; }
}

/** TV clients: the Tizen app (explicit `client: 'tv'`) or any smart-TV browser. */
export const isTvClient = (req, body = {}) => body.client === 'tv' || /SMART-TV|Tizen|Web0S|webOS|HbbTV/i.test(String(req?.headers?.['user-agent'] || ''));

function run(args, { signal } = {}) {
  return new Promise((resolve, reject) => {
    // Low priority and 2 threads: streaming and imports stay responsive while copies are made.
    const [bin, pre] = process.platform === 'win32' ? [FFMPEG, []] : ['nice', ['-n', '10', FFMPEG]];
    const p = spawn(bin, [...pre, '-threads', '2', ...args], { stdio: ['ignore', 'ignore', 'pipe'], signal });
    let err = ''; p.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}: ${err.split('\n').slice(-3).join(' ')}`))));
  });
}

/** Encodes the TV copy of `src` to `dest` (temp file + verify + rename). Returns {secs, bytesIn, bytesOut}. */
export async function makeTvCopy(src, dest, info, { signal } = {}) {
  const t0 = Date.now(); const v = info.video || {};
  const portrait = (v.height || 0) >= (v.width || 0);
  const scale = portrait ? "scale='min(720,iw)':-2" : "scale=-2:'min(720,ih)'";
  // Cap near the source's video bitrate (file size / duration, minus audio) so the copy stays small.
  const srcKbps = info.duration > 0 ? fs.statSync(src).size * 8 / info.duration / 1000 - (info.audio ? 64 : 0) : 1300;
  const kbps = Math.round(Math.min(3000, Math.max(900, srcKbps * 1.15)));
  const audio = !info.audio ? [] : info.audio.codec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '128k'];
  const tmp = dest.replace(/\.mp4$/, '') + '.part.mp4';
  try {
    await run(['-y', '-loglevel', 'error', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-vf', scale,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', `${kbps}k`, '-bufsize', `${2 * kbps}k`,
      '-profile:v', 'high', '-level:v', '4.1', '-refs', '4', '-force_key_frames', 'expr:gte(t,n_forced*2)', '-pix_fmt', 'yuv420p',
      ...audio, '-movflags', '+faststart', tmp], { signal });
    const out = await probe(tmp);
    if (Math.abs(out.duration - info.duration) > 1.5) throw new Error(`duration ${out.duration} != ${info.duration}`);
    const p = mp4H264Params(tmp); if (!p || p.refs > MAX_REFS) throw new Error('copy is not TV-compatible');
    fs.renameSync(tmp, dest);
    return { secs: Math.round((Date.now() - t0) / 1000), bytesIn: fs.statSync(src).size, bytesOut: fs.statSync(dest).size };
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

/**
 * Background worker: makes the missing TV copies one at a time (backlog and new imports alike).
 * Results are cached in DATA_DIR/tv-copies.json (keyed by file size + mtime), so rescans only probe new files.
 */
export function startTvCopyWorker({ dataDir, mediaDir, log = console.log, rescanMs = 10 * 60 * 1000, idleMs = 2000 } = {}) {
  const cacheFile = path.join(dataDir, 'tv-copies.json');
  let cache = {}; try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* first run */ }
  const save = () => { try { fs.writeFileSync(cacheFile + '.tmp', JSON.stringify(cache)); fs.renameSync(cacheFile + '.tmp', cacheFile); } catch { /* best effort */ } };
  const ctl = new AbortController(); let timer = null; let running = false;
  const state = { scanned: 0, pending: 0, made: 0, failed: 0, current: null, lastScan: null };

  // Leftovers of an interrupted encode.
  try { for (const d of fs.readdirSync(path.join(mediaDir, 'library'))) for (const f of fs.readdirSync(path.join(mediaDir, 'library', d))) if (f.endsWith('.tv.part.mp4')) fs.rmSync(path.join(mediaDir, 'library', d, f), { force: true }); } catch { /* no library yet */ }

  async function pass() {
    if (running) return; running = true;
    try {
      let rows = [];
      try { const db = new DatabaseSync(path.join(dataDir, 'library.db'), { readOnly: true });
        rows = db.prepare("SELECT id, video FROM episodes WHERE video LIKE '%.mp4' ORDER BY drama_id, num").all(); db.close(); } catch { return; }
      const todo = [];
      for (const r of rows) {
        if (ctl.signal.aborted) return;
        const abs = path.join(mediaDir, r.video); const tv = path.join(mediaDir, tvPathFor(r.video));
        let st; try { st = fs.statSync(abs); } catch { continue; }
        const key = `${st.size}:${Math.round(st.mtimeMs)}`; let c = cache[r.video];
        if (!c || c.key !== key) {
          try { const { reasons } = await tvIncompatibility(abs); c = cache[r.video] = { key, reasons }; } catch (e) { c = cache[r.video] = { key, reasons: [], error: String(e.message).slice(0, 200) }; }
        }
        if (c.reasons.length && fs.existsSync(tv) && fs.statSync(tv).mtimeMs < st.mtimeMs) fs.rmSync(tv, { force: true }); // original re-imported
        if (c.reasons.length && !fs.existsSync(tv) && !c.failedKey) todo.push({ ...r, abs, tv, reasons: c.reasons });
        else if (c.reasons.length && c.failedKey && c.failedKey !== key) { delete c.failedKey; todo.push({ ...r, abs, tv, reasons: c.reasons }); }
      }
      save(); state.scanned = rows.length; state.pending = todo.length; state.lastScan = new Date().toISOString();
      if (todo.length) log(`[tv-copy] ${todo.length} episode(s) need a TV copy`);
      for (const t of todo) {
        if (ctl.signal.aborted) return;
        state.current = t.id;
        try {
          const info = await probe(t.abs);
          const r = await makeTvCopy(t.abs, t.tv, info, { signal: ctl.signal });
          state.made++; state.pending--;
          log(`[tv-copy] ${t.id} (${t.reasons.join(', ')}) ${r.secs}s ${(r.bytesIn / 1048576).toFixed(1)}->${(r.bytesOut / 1048576).toFixed(1)} MB`);
        } catch (e) {
          if (ctl.signal.aborted) return;
          state.failed++; state.pending--; const c = cache[t.video]; if (c) { c.failedKey = c.key; save(); }
          log(`[tv-copy] ${t.id} failed: ${e.message}`);
        }
        await new Promise((r) => setTimeout(r, idleMs));
      }
    } finally { running = false; state.current = null; }
  }
  const loop = async () => { await pass(); if (!ctl.signal.aborted) timer = setTimeout(loop, rescanMs); };
  timer = setTimeout(loop, 5000);
  return { state, pass, stop: () => { ctl.abort(); clearTimeout(timer); } };
}
