// TV compatibility of imported video: portrait H.264 with many reference frames is re-encoded (Samsung Tizen cannot decode it).
// Run: node --test test/   (needs ffmpeg/ffprobe on PATH or FFMPEG_PATH/FFPROBE_PATH)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probe, videoCompat, makePlayableMp4, mp4H264Params, MAX_REFS } from '../lib/media.mjs';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ed-media-'));
function encode(name, { w, h, refs }) {
  const f = path.join(dir, name);
  const r = spawnSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=25:duration=3`, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-profile:v', 'high', '-level:v', '5.0', '-refs', String(refs), '-x264-params', `ref=${refs}`, '-c:a', 'aac', '-shortest', '-movflags', '+faststart', f]);
  assert.equal(r.status, 0, String(r.stderr));
  return f;
}

test('reads the reference-frame count from the SPS (ffprobe does not report it)', () => {
  const f = encode('refs9.mp4', { w: 360, h: 640, refs: 9 });
  const p = mp4H264Params(f);
  assert.ok(p && p.refs >= 9, JSON.stringify(p));
});

test('portrait H.264 with >6 refs is incompatible and gets re-encoded to ≤4 refs', async () => {
  const src = encode('bad.mp4', { w: 360, h: 640, refs: 12 });
  const info = await probe(src);
  assert.ok(info.video.refs > MAX_REFS);
  assert.equal(videoCompat(info).ok, false);
  const dest = path.join(dir, 'fixed.mp4');
  const r = await makePlayableMp4(src, dest, info);
  assert.equal(r.transcoded, true);
  const out = await probe(dest);
  assert.ok(out.video.refs <= 4, `refs ${out.video.refs}`);
  assert.equal(videoCompat(out).ok, true);
  assert.ok(out.audio && out.audio.codec === 'aac');
  assert.ok(Math.abs(out.duration - info.duration) < 0.5);
});

test('already compatible H.264/AAC is stream-copied, not re-encoded', async () => {
  const src = encode('good.mp4', { w: 360, h: 640, refs: 3 });
  const info = await probe(src);
  assert.equal(videoCompat(info).ok, true);
  const r = await makePlayableMp4(src, path.join(dir, 'copy.mp4'), info);
  assert.equal(r.transcoded, false);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
