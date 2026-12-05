import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ApiError, sha } from './util.mjs';
import { seriesFromHtml } from './series.mjs';

const MAX_BYTES = 90 * 1024 * 1024;
const WAIT_MS = 25 * 60_000;
const LEASE_MS = 240_000;

export function createSeriesWorker(token) {
  let pending;
  let cooldownUntil = 0;

  function authenticate(req) {
    const supplied = (req.headers.authorization || '').replace(/^Bearer /i, '');
    if (!token || !supplied || !crypto.timingSafeEqual(Buffer.from(sha(token)), Buffer.from(sha(supplied)))) {
      throw new ApiError(401, 'WORKER_UNAUTHORIZED', 'Worker authentication required.');
    }
  }

  function request(ctx, task) {
    ctx.signal?.throwIfAborted();
    if (pending) throw new ApiError(503, 'WORKER_BUSY', 'Sunucu indirme işi zaten açık.');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        settle(job, new ApiError(422, 'WORKER_TIMEOUT', 'Windows indirme çalışanı zamanında sonuç vermedi.'));
      }, WAIT_MS);
      const job = { id: crypto.randomUUID(), lease: null, task, workDir: ctx.workDir, resolve, reject, timer, signal: ctx.signal };
      job.abort = () => { if (!job.uploading) settle(job, job.signal.reason); };
      pending = job;
      job.signal?.addEventListener('abort', job.abort, { once: true });
    });
  }

  function claim(req) {
    authenticate(req);
    if (!pending || pending.uploading || cooldownUntil > Date.now() || (pending.lease && pending.lease.expires > Date.now())) return null;
    pending.lease = { id: crypto.randomUUID(), expires: Date.now() + LEASE_MS };
    return { id: pending.id, lease: pending.lease.id, ...pending.task };
  }

  function get(req, id) {
    authenticate(req);
    if (!pending || pending.id !== id || !pending.lease || pending.lease.id !== req.headers['x-worker-lease'] ||
        pending.lease.expires < Date.now() || pending.uploading) {
      throw new ApiError(409, 'WORKER_LEASE_EXPIRED', 'Worker lease is no longer active.');
    }
    return pending;
  }

  function isActive(req, id) {
    authenticate(req);
    return Boolean(pending && pending.id === id && pending.lease?.id === req.headers['x-worker-lease'] &&
      pending.lease.expires > Date.now() && !pending.signal?.aborted);
  }

  function settle(job, error, value) {
    if (pending !== job) return;
    clearTimeout(job.timer);
    job.signal?.removeEventListener('abort', job.abort);
    pending = null;
    if (error) job.reject(error); else job.resolve(value);
  }

  async function receive(req, id) {
    const job = get(req, id);
    if (job.task.kind !== 'episode') throw new ApiError(422, 'WORKER_BAD_RESULT', 'This task expects a catalog.');
    const size = Number(req.headers['content-length']);
    const duration = Number(req.headers['x-video-duration']);
    const match = req.headers['x-source-match'];
    if (!Number.isSafeInteger(size) || size < 1 || size > MAX_BYTES || !Number.isFinite(duration) || duration <= 0 ||
        !['player-url', 'playlist-url-and-duration'].includes(match)) {
      throw new ApiError(422, 'WORKER_BAD_RESULT', 'Invalid video size or verification metadata.');
    }
    job.uploading = true;
    const dir = path.join(job.workDir, 'episode-' + job.task.episode);
    const file = path.join(dir, 'verified.mp4');
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      let bytes = 0;
      await pipeline(req, async function* (chunks) {
        for await (const chunk of chunks) {
          bytes += chunk.length;
          if (bytes > size || bytes > MAX_BYTES) throw Error('Upload size exceeded.');
          yield chunk;
        }
      }, fs.createWriteStream(file, { flags: 'wx' }), { signal: job.signal });
      if (bytes !== size) throw Error('Incomplete upload.');
      settle(job, null, { kind: 'file', path: file, duration, fromSeries: true });
    } catch {
      await fs.promises.rm(file, { force: true }).catch(() => {});
      settle(job, job.signal?.reason ?? new ApiError(502, 'WORKER_TRANSFER_FAILED', 'Windows çalışanından dosya aktarımı tamamlanamadı.'));
      throw new ApiError(422, 'WORKER_TRANSFER_FAILED', 'Incomplete upload.');
    }
  }

  async function receiveCatalog(req, id) {
    const job = get(req, id);
    if (job.task.kind !== 'catalog') throw new ApiError(422, 'WORKER_BAD_RESULT', 'This task expects a video.');
    job.uploading = true;
    const abortUpload = () => req.destroy();
    job.signal?.addEventListener('abort', abortUpload, { once: true });
    try {
      let length = 0;
      const chunks = [];
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 13 * 1024 * 1024) throw new ApiError(413, 'WORKER_BAD_RESULT', 'Catalog result exceeds the size limit.');
        chunks.push(chunk);
      }
      const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (typeof result.html !== 'string') throw new ApiError(422, 'WORKER_BAD_RESULT', 'Catalog HTML is missing.');
      const catalog = seriesFromHtml(result.html, job.task.url);
      if (catalog.coverUrl && typeof result.cover === 'string') {
        const cover = Buffer.from(result.cover, 'base64');
        if (cover.length > 0 && cover.length <= 3 * 1024 * 1024) {
          await fs.promises.mkdir(job.workDir, { recursive: true });
          const local = path.join(job.workDir, 'cover');
          await fs.promises.writeFile(local, cover);
          catalog.coverUrl = local;
        } else catalog.coverUrl = null;
      } else catalog.coverUrl = null;
      job.signal?.throwIfAborted();
      settle(job, null, catalog);
    } catch (error) {
      const failure = error instanceof ApiError ? error : new ApiError(422, 'WORKER_BAD_RESULT', 'Catalog result could not be parsed.');
      settle(job, job.signal?.reason ?? failure);
      throw failure;
    } finally {
      job.signal?.removeEventListener('abort', abortUpload);
    }
  }

  function fail(req, id, code) {
    const job = get(req, id);
    if (code === 'SOURCE_RATE_LIMIT') {
      cooldownUntil = Date.now() + 180_000;
      job.lease = null;
      return;
    }
    const hard = {
      AGE_VERIFICATION_REQUIRED: 'Yaş doğrulaması gerekiyor. Bu bölüm otomatik olarak işlenemedi.',
      NOT_AUTHORIZED: 'Kaynak oynatmaya izin vermedi veya DRM gerektiriyor.',
      SERIES_NOT_CONFIGURED: 'Windows çalışanında Playwright Chromium ve FetchV 4.0.4 kurulumu gerekli.',
      TOO_LARGE: 'Bölüm, aktarım boyutu sınırını aşıyor (90 MB).',
    };
    const message = Object.hasOwn(hard, code) ? hard[code] : '';
    const fallback = job.task.kind === 'catalog' ? 'Dizi kataloğu Windows çalışanından alınamadı.'
      : 'Bölüm ' + job.task.episode + ' için doğrulanmış MP4 alınamadı.';
    settle(job, new ApiError(message ? 422 : 502, message ? code : 'SOURCE_WORKER_FAILED', message || fallback));
  }

  return {
    download: (ctx, episode) => request(ctx, { kind: 'episode', episode: episode.number, url: episode.ref }),
    catalog: ctx => request(ctx, { kind: 'catalog', url: ctx.url }),
    claim, isActive, receive, receiveCatalog, fail,
  };
}

