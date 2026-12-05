// Persistent import queue. Jobs live in SQLite (survive restarts); one job runs at a time, episodes sequentially.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pickAdapter, authorize } from './adapters.mjs';
import { seriesAdapter, seriesURL } from './series.mjs';
import { downloadStreamToMp4, makePlayableMp4, probe, thumbnail, toVtt } from './media.mjs';
import { ApiError, isBlockedHost, json, normalizeTitle, normalizeUrl, now, rid, safeFetch, slugify } from './util.mjs';

const MAX_BYTES = Number(process.env.IMPORT_MAX_MB || 8192) * 1024 * 1024;
const BACKOFF_MS = Number(process.env.IMPORT_BACKOFF_MS || 2000);
const ATTEMPTS = 3;
const ACTIVE = ['queued', 'fetching', 'extracting', 'validating', 'importing', 'cancelling'];
const CANCEL_MESSAGE = 'Kullanıcı isteğiyle durduruldu.';

export function createImporter({ db, mediaDir, dataDir, seriesWorker = null, log = console.log }) {
  const lib = path.join(mediaDir, 'library');
  const tmpRoot = path.join(dataDir, 'tmp');
  let running = false;
  let wake = null;
  let current;

  const rowToJob = (r) => r && ({
    id: r.id, url: r.url, status: r.status, progress: { done: r.done, total: r.total }, title: r.title, coverUrl: r.cover_url,
    dramaId: r.drama_id, error: r.error, adapter: r.adapter, episodes: json(r.episodes, []), rightsConfirmed: !!r.rights_confirmed,
    onDuplicate: r.on_duplicate, createdAt: r.created, updatedAt: r.updated,
  });
  const getRow = (id) => db.prepare('SELECT * FROM import_jobs WHERE id=?').get(id);
  const setQueued = (id, url, norm, adapter, rightsConfirmed, rightsNote, onDuplicate, episodes = [], title = null, dramaId = null) => {
    db.prepare(`INSERT INTO import_jobs(id,url,norm_url,status,done,total,title,cover_url,drama_id,adapter,rights_confirmed,rights_note,on_duplicate,episodes,created,updated)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, url, norm, 'queued', 0, episodes.length, title, null, dramaId, adapter,
      rightsConfirmed ? 1 : 0, rightsNote, onDuplicate, JSON.stringify(episodes), now(), now());
    kick();
    return { job: rowToJob(getRow(id)) };
  };
  const save = (id, patch) => {
    const cols = { status: 'status', done: 'done', total: 'total', title: 'title', cover_url: 'cover_url', drama_id: 'drama_id', error: 'error', adapter: 'adapter' };
    const sets = []; const vals = [];
    for (const [k, v] of Object.entries(patch)) { if (k === 'episodes') { sets.push('episodes=?'); vals.push(JSON.stringify(v)); } else if (cols[k]) { sets.push(`${cols[k]}=?`); vals.push(v); } }
    sets.push('updated=?'); vals.push(now());
    db.prepare(`UPDATE import_jobs SET ${sets.join(',')} WHERE id=?`).run(...vals, id);
  };

  // ---- duplicate detection
  function findDuplicate({ norm, sourceId, title, count }) {
    let d = db.prepare('SELECT id,title FROM dramas WHERE source_norm=?').get(norm);
    if (d) return { dramaId: d.id, title: d.title, reason: 'same source URL' };
    if (sourceId) { d = db.prepare('SELECT id,title FROM dramas WHERE source_id=?').get(sourceId); if (d) return { dramaId: d.id, title: d.title, reason: 'same source id' }; }
    const nt = normalizeTitle(title);
    for (const row of db.prepare('SELECT d.id,d.title,(SELECT COUNT(*) FROM episodes e WHERE e.drama_id=d.id) c FROM dramas d').all()) {
      if (normalizeTitle(row.title) === nt && row.c === count) return { dramaId: row.id, title: row.title, reason: 'same title and episode count' };
    }
    return null;
  }

  // ---- public API
  async function submit({ url, rightsConfirmed = false, rightsNote = '', onDuplicate = null }) {
    url = String(url || '').trim();
    if (!url) throw new ApiError(400, 'APP_INVALID_REQUEST', 'url is required.');
    try { if (/^https?:/i.test(url) && isBlockedHost(new URL(url).hostname)) throw new ApiError(422, 'NOT_AUTHORIZED', 'This host serves content ripped from commercial short-drama apps without a license. It cannot be imported.'); }
    catch (e) { if (e instanceof ApiError) throw e; throw new ApiError(400, 'APP_INVALID_REQUEST', 'Invalid URL.'); }
    const norm = normalizeUrl(url);
    const active = db.prepare(`SELECT id FROM import_jobs WHERE norm_url=? AND status IN (${ACTIVE.map(() => '?').join(',')})`).get(norm, ...ACTIVE);
    if (active) throw new ApiError(409, 'DUPLICATE', 'This URL is already being imported.', { existingJobId: active.id });

    const adapter = pickAdapter(url);
    const ctx = { url, rightsConfirmed, rightsNote };
    const meta = await adapter.fetchMetadata(ctx);
    const eps = await adapter.listEpisodes(ctx);
    if (!eps.length) throw new ApiError(422, 'UNSUPPORTED_SOURCE', 'No episodes found.');
    await authorize(adapter, ctx); // throws NOT_AUTHORIZED / NEEDS_RIGHTS_CONFIRMATION
    const dup = findDuplicate({ norm, sourceId: meta.sourceId, title: meta.title, count: eps.length });
    if (dup && !onDuplicate) throw new ApiError(409, 'DUPLICATE', `Already in your library (${dup.reason}): "${dup.title}". Choose skip or merge.`, { existingDramaId: dup.dramaId });
    if (dup && onDuplicate === 'skip') return { skipped: true, dramaId: dup.dramaId };

    const id = rid('imp');
    return setQueued(id, url, norm, adapter.id, rightsConfirmed, rightsNote, onDuplicate,
      eps.map(e => ({ number: e.number, title: e.title, status: 'pending', error: null })), meta.title,
      dup && onDuplicate === 'merge' ? dup.dramaId : null);
  }

  async function submitSeries({ url, rightsConfirmed }) {
    url = seriesURL(String(url || '').trim());
    await authorize(seriesAdapter, { url, rightsConfirmed });
    if (!process.env.SERIES_FETCHV_DIR && !seriesWorker) throw new ApiError(422, 'SERIES_NOT_CONFIGURED', 'Sunucuda FetchV otomasyonu yapılandırılmamış.');
    const norm = normalizeUrl(url);
    const active = db.prepare(`SELECT id FROM import_jobs WHERE norm_url=? AND status IN (${ACTIVE.map(() => '?').join(',')})`).get(norm, ...ACTIVE);
    if (active) return { job: get(active.id), existing: true };
    const failed = db.prepare("SELECT id FROM import_jobs WHERE norm_url=? AND adapter=? AND status='failed' ORDER BY created DESC LIMIT 1").get(norm, seriesAdapter.id);
    if (failed) return { job: retry(failed.id), existing: true };
    return setQueued(rid('imp'), url, norm, seriesAdapter.id, rightsConfirmed, '', 'merge');
  }

  const list = () => db.prepare('SELECT * FROM import_jobs ORDER BY created DESC LIMIT 100').all().map(rowToJob);
  const get = (id) => rowToJob(getRow(id));
  function retry(id) {
    const r = getRow(id); if (!r) throw new ApiError(404, 'APP_NOT_FOUND', 'Job not found.');
    if (ACTIVE.includes(r.status)) return rowToJob(r);
    const eps = json(r.episodes, []).map((e) => (e.status === 'done' ? e : { ...e, status: 'pending', error: null }));
    save(id, { status: 'queued', error: null, episodes: eps });
    kick();
    return get(id);
  }
  function remove(id) {
    const r = getRow(id); if (!r) return;
    if (ACTIVE.includes(r.status) && r.status !== 'queued') throw new ApiError(409, 'APP_CONFLICT', 'Job is running.');
    db.prepare('DELETE FROM import_jobs WHERE id=?').run(id);
  }

  function cancel(id) {
    const row = getRow(id);
    if (!row) throw new ApiError(404, 'APP_NOT_FOUND', 'Job not found.');
    if (row.status === 'queued') save(id, { status: 'cancelled', error: CANCEL_MESSAGE });
    else if (ACTIVE.includes(row.status) && row.status !== 'cancelling') {
      save(id, { status: 'cancelling' });
      if (current?.id === id) current.controller.abort(new ApiError(409, 'IMPORT_CANCELLED', CANCEL_MESSAGE));
    }
    return get(id);
  }

  function checkCancellation(id) {
    if (getRow(id).status === 'cancelling') throw new ApiError(409, 'IMPORT_CANCELLED', CANCEL_MESSAGE);
  }

  // ---- worker
  function kick() { if (wake) wake(); else loop(); }
  async function loop() {
    if (running) return; running = true;
    try {
      for (;;) {
        const next = db.prepare("SELECT id FROM import_jobs WHERE status='queued' ORDER BY created LIMIT 1").get();
        if (!next) break;
        try { await runJob(next.id); } catch (e) { log(`[import ${next.id}] crashed:`, e); save(next.id, { status: 'failed', error: e.message || String(e) }); }
      }
    } finally { running = false; }
  }
  function resumeOnStartup() {
    db.prepare("UPDATE import_jobs SET status='cancelled', error=?, updated=? WHERE status='cancelling'").run(CANCEL_MESSAGE, now());
    db.prepare("UPDATE import_jobs SET status='queued' WHERE status IN ('fetching','extracting','validating','importing')").run();
    for (const r of db.prepare("SELECT id,episodes FROM import_jobs WHERE status='queued'").all()) {
      save(r.id, { episodes: json(r.episodes, []).map((e) => (e.status === 'importing' ? { ...e, status: 'pending' } : e)) });
    }
    kick();
  }

  async function withRetry(fn, label, id) {
    let last;
    for (let i = 0; i < ATTEMPTS; i++) {
      checkCancellation(id);
      try { return await fn(); } catch (e) {
        checkCancellation(id);
        last = e;
        if (e instanceof ApiError && e.status < 500 && e.code !== 'UNREACHABLE') throw e; // hard refusals are not retried
        log(`[import] ${label} attempt ${i + 1} failed: ${e.message}`);
        if (i < ATTEMPTS - 1) await delay(BACKOFF_MS * 4 ** i, undefined, { signal: current?.controller.signal });
      }
    }
    throw last;
  }

  async function runJob(id) {
    const r = getRow(id); const url = r.url;
    const isSeries = r.adapter === seriesAdapter.id;
    const adapter = isSeries ? seriesAdapter : pickAdapter(url);
    const controller = new AbortController();
    current = { id, controller };
    const ctx = { url, rightsConfirmed: !!r.rights_confirmed, rightsNote: r.rights_note || '', workDir: path.join(tmpRoot, id),
      downloadEpisode: seriesWorker?.download, fetchCatalog: seriesWorker?.catalog, signal: controller.signal };
    try {
      save(id, { status: 'fetching', error: null });
      const meta = await withRetry(() => adapter.fetchMetadata(ctx), 'metadata', id);
      checkCancellation(id);
      save(id, { status: 'extracting', title: meta.title });
      const eps = await withRetry(() => adapter.listEpisodes(ctx), 'episodes', id);
      checkCancellation(id);
      save(id, { status: 'validating' });
      const auth = await authorize(adapter, ctx);
      checkCancellation(id);

      // register / merge the drama
      let dramaId = getRow(id).drama_id;
      if (isSeries && !dramaId) {
        const duplicate = findDuplicate({ norm: r.norm_url, sourceId: meta.sourceId, title: meta.title, count: eps.length });
        if (duplicate) {
          const prior = db.prepare('SELECT source_norm,published FROM dramas WHERE id=?').get(duplicate.dramaId);
          const ready = db.prepare("SELECT num FROM episodes WHERE drama_id=? AND published=1 AND video!='' ORDER BY num").all(duplicate.dramaId);
          if (prior?.published && ready.length === eps.length && eps.every((ep, i) => ep.number === ready[i].num)) {
            save(id, { drama_id: duplicate.dramaId, status: 'done', total: ready.length, done: ready.length,
              episodes: eps.map(ep => ({ number: ep.number, title: ep.title, status: 'done', error: null })) });
            return;
          }
          if (prior?.source_norm === r.norm_url) dramaId = duplicate.dramaId;
        }
      }
      if (!dramaId) {
        const existing = db.prepare('SELECT id FROM dramas WHERE source_norm=?').get(r.norm_url);
        dramaId = existing ? existing.id : `${slugify(meta.title)}-${Math.random().toString(36).slice(2, 6)}`;
      }
      if (!db.prepare('SELECT 1 FROM dramas WHERE id=?').get(dramaId)) {
        db.prepare(`INSERT INTO dramas(id,title,summary,language,tags,year,added_at,source_url,source_norm,source_id,rights_level,rights_note,published)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(dramaId, meta.title, meta.description || '', meta.language || '', JSON.stringify(meta.tags || []), meta.year || null, now(), url, r.norm_url, meta.sourceId || null,
          auth.level, `${auth.reason}`, isSeries ? 0 : 1);
      } else {
        db.prepare('UPDATE dramas SET rights_level=?, rights_note=? WHERE id=?').run(auth.level, auth.reason, dramaId);
      }
      save(id, { drama_id: dramaId });

      // reconcile discovered episodes with stored statuses (keeps finished ones on retry)
      const prev = json(getRow(id).episodes, []);
      const state = eps.map((e, i) => { const old = prev.find((p) => p.number === e.number) || (!isSeries ? prev[i] : undefined); return {
        number: e.number, title: e.title, status: old?.status === 'done' ? 'done' : 'pending', error: null, ref: e.ref,
        ...(old?.sha256 ? { sha256: old.sha256 } : {}),
      }; });
      save(id, { episodes: state, total: state.length, done: state.filter((e) => e.status === 'done').length });

      // poster
      if (meta.coverUrl) await importCover(dramaId, meta.coverUrl, isSeries ? new URL(url).origin : null, ctx.signal).catch((e) => log(`[import ${id}] cover skipped: ${e.message}`));
      checkCancellation(id);

      save(id, { status: 'importing' });
      for (let i = 0; i < state.length; i++) {
        checkCancellation(id);
        const ep = state[i];
        // re-import of an existing local episode: pick up newly added subtitle files
        if (!isSeries && (ep.status === 'done' || db.prepare("SELECT 1 FROM episodes WHERE drama_id=? AND num=? AND video!=''").get(dramaId, ep.number))) {
          try {
            const st = await adapter.resolveStream(ctx, eps[i]);
            if (st.kind === 'file') {
              const subs = await scanSubs(st.path, dramaId, String(ep.number).padStart(3, '0'), id);
              if (subs.length) db.prepare('UPDATE episodes SET subtitles=? WHERE drama_id=? AND num=?').run(JSON.stringify(subs), dramaId, ep.number);
            }
          } catch (e) { log(`[import ${id}] subtitle refresh ep ${ep.number}: ${e.message}`); }
        }
        if (ep.status === 'done') continue;
        if (db.prepare('SELECT 1 FROM episodes WHERE drama_id=? AND num=? AND video!=\'\'').get(dramaId, ep.number)) { ep.status = 'done'; save(id, { episodes: state, done: state.filter((e) => e.status === 'done').length }); continue; }
        ep.status = 'importing'; save(id, { episodes: state });
        try {
          const usedHashes = isSeries ? new Set(state.filter(e => e.number !== ep.number && e.sha256).map(e => e.sha256)) : null;
          const result = await withRetry(() => importEpisode({ adapter, ctx, dramaId, ep: eps[i], jobId: id, auth, usedHashes }), `episode ${ep.number}`, id);
          ep.status = 'done'; ep.error = null;
          if (result.sha256) ep.sha256 = result.sha256;
        } catch (e) {
          if (ctx.signal.aborted) {
            ep.status = 'pending';
            save(id, { episodes: state });
            throw e;
          }
          ep.status = 'failed'; ep.error = e.message || String(e);
          log(`[import ${id}] episode ${ep.number} failed: ${ep.error}`);
          if (isSeries && e.code === 'AGE_VERIFICATION_REQUIRED') {
            save(id, { episodes: state, done: state.filter(x => x.status === 'done').length });
            throw e;
          }
        }
        save(id, { episodes: state, done: state.filter((x) => x.status === 'done').length });
      }
      checkCancellation(id);
      if (!db.prepare("SELECT 1 FROM dramas WHERE id=? AND poster!=''").get(dramaId)) {
        const first = db.prepare("SELECT thumb FROM episodes WHERE drama_id=? AND thumb!='' ORDER BY num LIMIT 1").get(dramaId);
        if (first) { fs.copyFileSync(path.join(mediaDir, first.thumb), path.join(lib, dramaId, 'poster.jpg')); db.prepare("UPDATE dramas SET poster=? WHERE id=?").run(`library/${dramaId}/poster.jpg`, dramaId); }
      }
      const failed = state.filter((e) => e.status === 'failed');
      if (failed.length) save(id, { status: 'failed', error: `${failed.length} of ${state.length} episode(s) failed. Use “Retry failed”.` });
      else {
        if (isSeries) {
          db.exec('BEGIN');
          try {
            db.prepare("UPDATE episodes SET published=1 WHERE drama_id=? AND video!=''").run(dramaId);
            db.prepare('UPDATE dramas SET published=1 WHERE id=?').run(dramaId);
            save(id, { status: 'done', error: null });
            db.exec('COMMIT');
          } catch (error) { db.exec('ROLLBACK'); throw error; }
        } else save(id, { status: 'done', error: null });
      }
      if (!state.some((e) => e.status === 'done') && !db.prepare('SELECT 1 FROM episodes WHERE drama_id=?').get(dramaId)) db.prepare('DELETE FROM dramas WHERE id=?').run(dramaId);
    } catch (e) {
      if (getRow(id).status === 'cancelling') save(id, { status: 'cancelled', error: CANCEL_MESSAGE });
      else save(id, { status: 'failed', error: e instanceof ApiError ? `${e.code}: ${e.message}` : e.message || String(e) });
    } finally {
      current = null;
      fs.rmSync(path.join(tmpRoot, id), { recursive: true, force: true });
    }
  }

  async function importCover(dramaId, coverUrl, allowedOrigin = null, signal) {
    const dest = path.join(lib, dramaId, 'poster.jpg');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    let src = coverUrl;
    if (/^https?:/i.test(coverUrl)) {
      const { res, url } = await safeFetch(coverUrl, { signal, asBuffer: false, timeoutMs: 20000, validateTarget(target) {
        if (allowedOrigin && target.origin !== allowedOrigin) throw new Error('Kapak farklı bir siteye yönlendirildi.');
      } });
      if (!res.ok || !/^image\//i.test(res.headers.get('content-type') || '')) throw new Error(`cover not an image (${res.status})`);
      src = path.join(tmpRoot, `cover-${dramaId}`); fs.mkdirSync(tmpRoot, { recursive: true });
      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(src), { signal });
      void url;
    }
    await thumbnail(src, dest, 0, signal); // converts any image to a 480px-wide jpg
    db.prepare('UPDATE dramas SET poster=? WHERE id=?').run(`library/${dramaId}/poster.jpg`, dramaId);
  }

  // subtitles next to a local file: same base name (+ optional .tr/.en language tag), .vtt/.srt/.ass
  async function scanSubs(srcPath, dramaId, num, jobId) {
    const subs = [];
    const dir = path.dirname(srcPath); const base = path.basename(srcPath).replace(/\.[^.]+$/, '');
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/\.(vtt|srt|ass)$/i); if (!m || !f.startsWith(base)) continue;
      const rest = f.slice(base.length, -m[0].length);
      if (rest !== '' && !/^[._-]/.test(rest)) continue; // 'Bolum 1' must not match 'Bolum 10.vtt'
      const lang = rest.replace(/^[._-]+/, '').toLowerCase() || 'tr';
      const rel = `library/${dramaId}/e${num}.${lang}.vtt`;
      try {
        await toVtt(path.join(dir, f), path.join(mediaDir, rel));
        if (!fs.readFileSync(path.join(mediaDir, rel), 'utf8').includes('-->')) { fs.rmSync(path.join(mediaDir, rel), { force: true }); throw new Error('no readable subtitle lines (file is empty or scrambled)'); }
        subs.push({ lang, label: lang.toUpperCase(), file: rel });
      } catch (e) { log(`[import ${jobId}] subtitle ${f} skipped: ${e.message}`); }
    }
    return subs;
  }

  async function importEpisode({ adapter, ctx, dramaId, ep, jobId, auth, usedHashes }) {
    const { signal } = ctx;
    const stream = await adapter.resolveStream(ctx, ep);
    signal.throwIfAborted();
    const tmp = path.join(tmpRoot, jobId); fs.mkdirSync(tmp, { recursive: true });
    const num = String(ep.number).padStart(3, '0');
    let src;
    if (stream.kind === 'file') src = stream.path;
    else if (stream.kind === 'hls') { src = path.join(tmp, `e${num}.hls.mp4`); await downloadStreamToMp4(stream.url, src, {}, signal); }
    else {
      src = path.join(tmp, `e${num}.src`);
      const { res } = await safeFetch(stream.url, { signal, asBuffer: false, timeoutMs: 60000 });
      if (!res.ok) throw new ApiError(res.status >= 500 ? 502 : 422, res.status >= 500 ? 'UNREACHABLE' : 'NOT_AUTHORIZED', `Source answered HTTP ${res.status}${[401, 403].includes(res.status) ? ' (access restricted — not bypassed)' : ''}.`);
      const len = Number(res.headers.get('content-length') || 0);
      if (len > MAX_BYTES) throw new ApiError(422, 'TOO_LARGE', 'File exceeds IMPORT_MAX_MB.');
      let got = 0;
      const limiter = async function* (s) { for await (const c of s) { got += c.length; if (got > MAX_BYTES) throw new ApiError(422, 'TOO_LARGE', 'File exceeds IMPORT_MAX_MB.'); yield c; } };
      await pipeline(Readable.fromWeb(res.body), limiter, fs.createWriteStream(src), { signal });
    }
    const info = await probe(src, signal); // rejects non-video / empty files
    if (stream.fromSeries && (!info.audio || Math.abs(info.duration - stream.duration) > 0.15)) {
      throw new ApiError(422, 'EPISODE_MISMATCH', 'İndirilen dosyanın sesi veya süresi oynatıcıyla eşleşmedi.');
    }
    let sha256;
    if (stream.fromSeries) {
      if ((await fs.promises.stat(src)).size > MAX_BYTES) throw new ApiError(422, 'TOO_LARGE', 'Video boyut sınırını aşıyor.');
      const digest = createHash('sha256');
      for await (const chunk of fs.createReadStream(src, { signal })) digest.update(chunk);
      sha256 = digest.digest('hex');
      if (usedHashes.has(sha256)) throw new ApiError(422, 'DUPLICATE_EPISODE', 'Bu dosya, dizideki başka bir bölümle birebir aynı.');
    }
    const rel = `library/${dramaId}/e${num}.mp4`; const dest = path.join(mediaDir, rel);
    const thumbRel = `library/${dramaId}/e${num}.jpg`;
    const partial = dest + '.partial.mp4';
    let subs;
    try {
      await makePlayableMp4(src, partial, info, signal);
      if (stream.fromSeries) await fs.promises.rm(src, { force: true });
      await thumbnail(partial, path.join(mediaDir, thumbRel), Math.min(1, info.duration / 10), signal).catch(() => {});
      subs = stream.kind === 'file' && !stream.fromSeries ? await scanSubs(stream.path, dramaId, num, jobId) : [];
      signal.throwIfAborted();
      fs.renameSync(partial, dest);
    } catch (error) {
      fs.rmSync(partial, { force: true });
      throw error;
    }
    const id = `${dramaId}_e${ep.number}`;
    db.prepare(`INSERT INTO episodes(id,drama_id,num,season,title,video,kind,duration_sec,thumb,published,source_ref,subtitles)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET subtitles=excluded.subtitles,video=excluded.video,duration_sec=excluded.duration_sec,thumb=excluded.thumb,title=excluded.title`)
      .run(id, dramaId, ep.number, ep.season || 1, ep.title || `Episode ${ep.number}`, rel, 'mp4', Math.round(info.duration), fs.existsSync(path.join(mediaDir, thumbRel)) ? thumbRel : '', stream.fromSeries ? 0 : 1, String(ep.ref).slice(0, 500), JSON.stringify(subs));
    void auth;
    return { sha256 };
  }

  return { submit, submitSeries, list, get, retry, cancel, remove, resumeOnStartup, kick };
}
