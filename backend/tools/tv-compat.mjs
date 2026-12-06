#!/usr/bin/env node
// Re-encodes library episodes that some TVs cannot decode (see videoCompat in lib/media.mjs), in place.
//
//   docker exec eclipse-drama node tools/tv-compat.mjs --dry-run      # report only
//   docker exec eclipse-drama node tools/tv-compat.mjs                # fix everything (resumable, one file at a time)
//   docker exec eclipse-drama node tools/tv-compat.mjs --drama <id> --limit 5
//
// Each file is encoded to a temp file next to the original, verified (ffprobe + duration), then atomically renamed over
// the original. Episode URLs, DB rows and thumbnails stay the same; viewers already streaming keep the old inode.
// Safe to interrupt: already-fixed files are compatible on the next run and are skipped.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { probe, videoCompat, makePlayableMp4 } from '../lib/media.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const DRY = process.argv.includes('--dry-run');
const LIMIT = Number(arg('--limit') || Infinity);
const ONLY = arg('--drama');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const MEDIA_DIR = path.resolve(process.env.MEDIA_DIR || path.join(__dirname, '..', 'media'));

const db = new DatabaseSync(path.join(DATA_DIR, 'library.db'), { readOnly: true });
const rows = db.prepare(`SELECT e.id, e.drama_id, e.num, e.video, d.title FROM episodes e JOIN dramas d ON d.id=e.drama_id
  WHERE e.video != '' ${ONLY ? 'AND e.drama_id = ?' : ''} ORDER BY d.title, e.num`).all(...(ONLY ? [ONLY] : []));
db.close();

const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }));
const stats = { scanned: 0, compatible: 0, incompatible: 0, fixed: 0, failed: 0, missing: 0, bytesBefore: 0, bytesAfter: 0 };
const perDrama = new Map();
const started = Date.now();

for (const r of rows) {
  if (stats.fixed + stats.failed >= LIMIT) break;
  const file = path.join(MEDIA_DIR, r.video);
  if (!fs.existsSync(file)) { stats.missing++; log({ ev: 'missing', id: r.id, file: r.video }); continue; }
  stats.scanned++;
  let info;
  try { info = await probe(file); } catch (e) { stats.failed++; log({ ev: 'probe-failed', id: r.id, error: e.message }); continue; }
  const c = videoCompat(info);
  if (c.ok) { stats.compatible++; continue; }
  stats.incompatible++;
  const d = perDrama.get(r.title) || { n: 0, reasons: new Set() }; d.n++; c.reasons.forEach((x) => d.reasons.add(x)); perDrama.set(r.title, d);
  if (DRY) { log({ ev: 'would-fix', id: r.id, reasons: c.reasons, size: `${info.video.width}x${info.video.height}` }); continue; }
  const tmp = file.replace(/\.mp4$/, '') + '.tvfix.mp4';
  const t0 = Date.now();
  try {
    const before = fs.statSync(file).size;
    await makePlayableMp4(file, tmp, info);
    const out = await probe(tmp);
    if (!videoCompat(out).ok) throw new Error('output still incompatible: ' + videoCompat(out).reasons.join(', '));
    if (Math.abs(out.duration - info.duration) > 1) throw new Error(`duration mismatch ${out.duration} vs ${info.duration}`);
    if (!!out.audio !== !!info.audio) throw new Error('audio track lost');
    fs.renameSync(tmp, file);
    const after = fs.statSync(file).size;
    stats.fixed++; stats.bytesBefore += before; stats.bytesAfter += after;
    log({ ev: 'fixed', id: r.id, reasons: c.reasons, secs: Math.round((Date.now() - t0) / 1000), mb: [+(before / 1048576).toFixed(1), +(after / 1048576).toFixed(1)] });
  } catch (e) {
    stats.failed++; fs.rmSync(tmp, { force: true });
    log({ ev: 'fix-failed', id: r.id, error: e.message });
  }
}

log({ ev: 'summary', dryRun: DRY, minutes: +((Date.now() - started) / 60000).toFixed(1), ...stats,
  dramas: Object.fromEntries([...perDrama].map(([k, v]) => [k, { episodes: v.n, reasons: [...v.reasons] }])) });
process.exit(stats.failed ? 1 : 0);
