import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

function run(bin, args, { timeoutMs = 60 * 60 * 1000, signal } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], signal });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`${bin} timed out`)); }, timeoutMs);
    let processError;
    p.on('error', (error) => { processError = error; });
    p.on('close', (code) => {
      clearTimeout(t);
      if (signal?.aborted) reject(signal.reason);
      else if (processError) reject(new Error(`${bin} not available: ${processError.message} (set FFMPEG_PATH / FFPROBE_PATH)`));
      else if (code === 0) resolve(out);
      else reject(new Error(`${bin} exit ${code}: ${err.split('\n').slice(-4).join(' ')}`));
    });
  });
}

export async function toolsAvailable() {
  try { await run(FFPROBE, ['-version'], { timeoutMs: 8000 }); await run(FFMPEG, ['-version'], { timeoutMs: 8000 }); return true; } catch { return false; }
}

/** ffprobe: returns {duration, video:{codec,width,height}, audio:{codec}, encrypted}. Throws when the file is not playable video. */
export async function probe(file, signal) {
  const out = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { timeoutMs: 60000, signal });
  const j = JSON.parse(out);
  const v = (j.streams || []).find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  const duration = Number(j.format?.duration || v?.duration || 0);
  if (!v) throw new Error('No video stream found.');
  if (!(duration > 0)) throw new Error('Video has no duration.');
  const video = { codec: v.codec_name, width: v.width, height: v.height, profile: v.profile || '', level: Number(v.level) || 0, refs: 0, pixFmt: v.pix_fmt || '',
    bitrateKbps: Math.round(Number(v.bit_rate || 0) / 1000) };
  // ffprobe does not report the reference-frame count reliably (0 on ffmpeg 9), so read it from the H.264 SPS in the mp4 header.
  if (video.codec === 'h264') { const p = mp4H264Params(file); if (p) video.refs = p.refs; }
  return { duration, video, audio: a ? { codec: a.codec_name } : null, container: j.format?.format_name || '' };
}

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

/**
 * H.264 that every target can decode in hardware. Measured on a Samsung QE55S90H (Tizen 10): portrait 720x1280 / 1080x1920
 * streams with 9–16 reference frames fail with PIPELINE_ERROR_DECODE (HTML5) / PLAYER_ERROR_NOT_SUPPORTED_FORMAT (AVPlay),
 * while the same content with ≤6 refs plays. Such sources (e.g. libwz264 encodes) are re-encoded instead of stream-copied.
 */
export const MAX_REFS = 6;
const H264_PROFILES = new Set(['Constrained Baseline', 'Baseline', 'Main', 'High']);
export function videoCompat(info) {
  const v = info.video || {}; const reasons = [];
  if (v.codec !== 'h264') reasons.push(`codec ${v.codec}`);
  else {
    if (v.refs > MAX_REFS) reasons.push(`refs ${v.refs}`);
    if (v.profile && !H264_PROFILES.has(v.profile)) reasons.push(`profile ${v.profile}`);
    if (v.pixFmt && !['yuv420p', 'yuvj420p'].includes(v.pixFmt)) reasons.push(`pix_fmt ${v.pixFmt}`);
  }
  return { ok: reasons.length === 0, reasons };
}

/** TV-safe H.264: High@4.1, ≤4 refs, 2 s keyframes (fast seeking), 8-bit 4:2:0. The bitrate is capped near the source's,
 *  so re-encoding an already-compressed short drama does not double its size. */
export function x264Args(video = {}) {
  const src = video.bitrateKbps > 0 ? video.bitrateKbps : 1500;
  const max = Math.round(Math.min(3000, Math.max(900, src * 1.15)));
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', `${max}k`, '-bufsize', `${2 * max}k`,
    '-profile:v', 'high', '-level:v', '4.1', '-refs', '4', '-force_key_frames', 'expr:gte(t,n_forced*2)', '-pix_fmt', 'yuv420p'];
}

/** Makes a streamable H.264/AAC mp4 (+faststart). Stream-copies what is already TV-compatible, re-encodes the rest. */
export async function makePlayableMp4(src, dest, info, signal) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const videoOk = videoCompat(info).ok; const audioOk = !info.audio || info.audio.codec === 'aac';
  const args = ['-y', '-loglevel', 'error', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-sn'];
  args.push(...(videoOk ? ['-c:v', 'copy'] : x264Args(info.video)));
  args.push(...(audioOk ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '128k']));
  args.push('-movflags', '+faststart', dest);
  await run(FFMPEG, args, { signal });
  return { transcoded: !videoOk || !audioOk };
}

/** Downloads an HLS/remote stream (already authorization-checked, non-encrypted) straight into mp4. */
export async function downloadStreamToMp4(url, dest, headers = {}, signal) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const h = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
  const args = ['-y', '-loglevel', 'error'];
  if (h) args.push('-headers', h);
  args.push('-i', url, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-movflags', '+faststart', dest);
  await run(FFMPEG, args, { signal });
}

export async function thumbnail(src, dest, atSec = 1, signal) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const seek = atSec > 0 ? ['-ss', String(atSec)] : []; // -ss on a still image yields an empty output
  await run(FFMPEG, ['-y', '-loglevel', 'error', ...seek, '-i', src, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', dest], { timeoutMs: 60000, signal });
  if (!fs.existsSync(dest) || fs.statSync(dest).size === 0) throw new Error('thumbnail produced no output');
}

/** Converts any subtitle file (srt/vtt/ass) to WebVTT. */
export async function toVtt(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await run(FFMPEG, ['-y', '-loglevel', 'error', '-i', src, '-f', 'webvtt', dest], { timeoutMs: 60000 });
}
