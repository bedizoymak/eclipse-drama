// TV copies: originals Samsung TVs cannot decode get a separate eNNN.tv.mp4; the original is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { freshTvCopy, isTvClient, mp4H264Params, startTvCopyWorker, tvIncompatibility, tvPathFor } from '../lib/tv-copy.mjs';

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
let haveFfmpeg = true; try { execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' }); } catch { haveFfmpeg = false; }
const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function makeVideo(file, { w = 360, h = 640, refs = 16 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=25:duration=3`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-refs', String(refs),
    '-x264-params', `ref=${refs}`, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', file]);
}

test('TV client detection and copy paths', () => {
  assert.equal(tvPathFor('library/d/e001.mp4'), 'library/d/e001.tv.mp4');
  const ua = (s) => ({ headers: { 'user-agent': s } });
  assert.ok(isTvClient(ua('Mozilla/5.0 (SMART-TV; LINUX; Tizen 10.0) AppleWebKit/537.36 (KHTML, like Gecko) 130.0 TV Safari/537.36')));
  assert.ok(isTvClient(ua('anything'), { client: 'tv' }));
  assert.ok(!isTvClient(ua('Dart/3.14 (dart:io)')), 'iPhone app (Dart HTTP client) keeps the original');
  assert.ok(!isTvClient(ua('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)')));
});

test('worker makes TV copies only for incompatible originals and never modifies them', { skip: !haveFfmpeg && 'ffmpeg missing' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tvcopy-'));
  const dataDir = path.join(root, 'db'), mediaDir = path.join(root, 'media'); fs.mkdirSync(dataDir, { recursive: true });
  makeVideo(path.join(mediaDir, 'library/d/e001.mp4'), { refs: 16 });          // portrait, 16 refs: TV cannot decode
  makeVideo(path.join(mediaDir, 'library/d/e002.mp4'), { refs: 2 });           // fine as is
  makeVideo(path.join(mediaDir, 'library/d/e003.mp4'), { w: 1280, h: 720, refs: 12 }); // landscape, too many refs
  const db = new DatabaseSync(path.join(dataDir, 'library.db'));
  db.exec('CREATE TABLE episodes (id TEXT, drama_id TEXT, num INT, video TEXT)');
  for (const n of [1, 2, 3]) db.prepare('INSERT INTO episodes VALUES (?,?,?,?)').run(`d_e${n}`, 'd', n, `library/d/e00${n}.mp4`);
  db.close();
  const before = hash(path.join(mediaDir, 'library/d/e001.mp4'));
  assert.deepEqual((await tvIncompatibility(path.join(mediaDir, 'library/d/e001.mp4'))).reasons, ['refs 16']);
  assert.deepEqual((await tvIncompatibility(path.join(mediaDir, 'library/d/e002.mp4'))).reasons, []);

  const logs = []; const w = startTvCopyWorker({ dataDir, mediaDir, log: (m) => logs.push(m), rescanMs: 1e9, idleMs: 0 });
  await w.pass(); w.stop();
  assert.equal(w.state.made, 2, logs.join('\n'));
  assert.equal(hash(path.join(mediaDir, 'library/d/e001.mp4')), before, 'original untouched');
  assert.ok(!fs.existsSync(path.join(mediaDir, 'library/d/e002.tv.mp4')), 'compatible original gets no copy');
  for (const n of [1, 3]) {
    const tv = path.join(mediaDir, `library/d/e00${n}.tv.mp4`);
    assert.ok(mp4H264Params(tv).refs <= 4, `e00${n} copy has ≤4 refs`);
    assert.equal(freshTvCopy(mediaDir, `library/d/e00${n}.mp4`), `library/d/e00${n}.tv.mp4`);
  }
  const dims = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0',
    path.join(mediaDir, 'library/d/e003.tv.mp4')]).toString().trim();
  assert.equal(dims, '1280,720', 'landscape 720p kept');
  assert.equal(freshTvCopy(mediaDir, 'library/d/e002.mp4'), null);
  assert.ok(!fs.readdirSync(path.join(mediaDir, 'library/d')).some((f) => f.includes('.part.')), 'no temp files left');

  // Re-imported original (newer than its copy): copy is not served and gets remade.
  await new Promise((r) => setTimeout(r, 1100));
  makeVideo(path.join(mediaDir, 'library/d/e001.mp4'), { refs: 16, h: 720, w: 404 });
  assert.equal(freshTvCopy(mediaDir, 'library/d/e001.mp4'), null);
  const w2 = startTvCopyWorker({ dataDir, mediaDir, log: () => {}, rescanMs: 1e9, idleMs: 0 });
  await w2.pass(); w2.stop();
  assert.equal(w2.state.made, 1);
  assert.equal(freshTvCopy(mediaDir, 'library/d/e001.mp4'), 'library/d/e001.tv.mp4');
  fs.rmSync(root, { recursive: true, force: true });
});
