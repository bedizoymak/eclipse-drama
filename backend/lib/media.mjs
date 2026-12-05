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
  return { duration, video: { codec: v.codec_name, width: v.width, height: v.height }, audio: a ? { codec: a.codec_name } : null, container: j.format?.format_name || '' };
}

/** Makes a streamable H.264/AAC mp4 (+faststart). Stream-copies when already compatible, otherwise transcodes. */
export async function makePlayableMp4(src, dest, info, signal) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const copyOk = info.video.codec === 'h264' && (!info.audio || info.audio.codec === 'aac');
  const args = ['-y', '-loglevel', 'error', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-sn'];
  if (copyOk) args.push('-c', 'copy');
  else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k');
  args.push('-movflags', '+faststart', dest);
  await run(FFMPEG, args, { signal });
  return { transcoded: !copyOk };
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
