import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSeriesWorker } from '../lib/series-worker.mjs';

test('authenticated worker receives exactly one lease and stages only a verified payload', async () => {
  const workDir = await mkdtemp(path.join(tmpdir(), 'eclipse-lease-'));
  const worker = createSeriesWorker('worker-test-token');
  const auth = { headers: { authorization: 'Bearer worker-test-token' } };
  try {
    assert.throws(() => worker.claim({ headers: {} }), { code: 'WORKER_UNAUTHORIZED' });
    assert.equal(worker.claim(auth), null);
    const result = worker.download({ workDir }, { number: 3, ref: 'https://shortizle.com/watch/test-series/1/3' });
    const task = worker.claim(auth);
    assert.equal(task.episode, 3);
    assert.equal(worker.claim(auth), null);
    const invalid = { headers: { ...auth.headers, 'x-worker-lease': 'wrong' } };
    assert.throws(() => worker.fail(invalid, task.id, 'NOT_AUTHORIZED'), { code: 'WORKER_LEASE_EXPIRED' });
    const bytes = Buffer.from('test-mp4');
    const req = Readable.from([bytes]);
    req.headers = { ...auth.headers, 'x-worker-lease': task.lease, 'content-length': String(bytes.length),
      'x-video-duration': '50.123', 'x-source-match': 'playlist-url-and-duration' };
    await worker.receive(req, task.id);
    const { path: saved, duration, fromSeries } = await result;
    assert.equal(duration, 50.123);
    assert.ok(fromSeries);
    assert.deepEqual(await readFile(saved), bytes);
    assert.equal(worker.claim(auth), null);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('catalog is parsed on the server and the source cover stays in the staging directory', async () => {
  const workDir = await mkdtemp(path.join(tmpdir(), 'eclipse-catalog-'));
  const worker = createSeriesWorker('worker-test-token');
  const auth = { headers: { authorization: 'Bearer worker-test-token' } };
  try {
    const url = 'https://minidiziizle.com/icerik/bir-dizi/';
    const result = worker.catalog({ url, workDir });
    const task = worker.claim(auth);
    assert.equal(task.kind, 'catalog');
    const html = '<h1>Bir Dizi</h1><meta property="og:image" content="/cover.webp"><a href="/bolum/bir-dizi-1-bolum/">1</a>';
    const cover = Buffer.from('test-cover');
    const req = Readable.from([Buffer.from(JSON.stringify({ html, cover: cover.toString('base64') }))]);
    req.headers = { ...auth.headers, 'x-worker-lease': task.lease };
    await worker.receiveCatalog(req, task.id);
    const catalog = await result;
    assert.equal(catalog.title, 'Bir Dizi');
    assert.equal(catalog.episodes.length, 1);
    assert.equal(path.dirname(catalog.coverUrl), workDir);
    assert.deepEqual(await readFile(catalog.coverUrl), cover);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

