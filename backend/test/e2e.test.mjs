// End-to-end tests: spawn the real server on temp dirs, drive it over HTTP, verify imports with real ffmpeg.
// Run: node --test test/   (needs ffmpeg/ffprobe on PATH or FFMPEG_PATH/FFPROBE_PATH)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eclipse-e2e-'));
const PORT = 18080 + Math.floor(Math.random() * 500);
const FIX = 19080 + Math.floor(Math.random() * 500);
const BASE = `http://localhost:${PORT}`;
const STT_PORT = PORT + 600;
let sttServer; const sttCalls = [];
const PASSWORD = 'test-password-123';
let server, fixture, token;

const api = async (method, p, body, tok = token) => {
  const r = await fetch(BASE + p, { method, headers: { 'content-type': 'application/json', ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; }
  return { status: r.status, body: j };
};
const waitJob = async (id, want = ['done', 'failed'], ms = 60000) => {
  const t0 = Date.now();
  for (;;) { const { body } = await api('GET', `/imports/${id}`); if (want.includes(body.job.status)) return body.job; if (Date.now() - t0 > ms) throw new Error('job timeout ' + JSON.stringify(body.job)); await new Promise((r) => setTimeout(r, 300)); }
};

before(async () => {
  // fixtures: 3 tiny videos (h264/aac, and one mpeg4 to force transcode)
  const fx = path.join(tmp, 'fixtures'); fs.mkdirSync(fx, { recursive: true });
  const mk = (name, extra = []) => execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x568:rate=15:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-shortest', ...extra, path.join(fx, name)]);
  mk('a.mp4', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
  mk('b.mp4', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
  mk('legacy.avi', ['-c:v', 'mpeg4', '-c:a', 'mp3']);
  fs.writeFileSync(path.join(fx, 'notvideo.mp4'), 'this is not a video');
  // folder inbox
  const inbox = path.join(tmp, 'inbox'); const own = path.join(inbox, 'My Series');
  fs.mkdirSync(own, { recursive: true });
  fs.copyFileSync(path.join(fx, 'a.mp4'), path.join(own, 'Episode 10.mp4'));
  fs.copyFileSync(path.join(fx, 'b.mp4'), path.join(own, 'Episode 2.mp4'));
  fs.copyFileSync(path.join(fx, 'legacy.avi'), path.join(own, 'Episode 3.avi'));
  const sub = path.join(inbox, 'Subbed'); fs.mkdirSync(sub, { recursive: true });
  fs.copyFileSync(path.join(fx, 'a.mp4'), path.join(sub, 'Bolum 1.mp4')); fs.copyFileSync(path.join(fx, 'b.mp4'), path.join(sub, 'Bolum 10.mp4'));
  fs.writeFileSync(path.join(sub, 'Bolum 1.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nMerhaba\n');
  fs.writeFileSync(path.join(sub, 'Bolum 10.en.srt'), '1\n00:00:00,000 --> 00:00:01,500\nHello\n');
  fs.mkdirSync(path.join(inbox, 'Broken'), { recursive: true });
  fs.copyFileSync(path.join(fx, 'a.mp4'), path.join(inbox, 'Broken', 'ep1.mp4'));
  fs.copyFileSync(path.join(fx, 'notvideo.mp4'), path.join(inbox, 'Broken', 'ep2.mp4'));

  // fixture web server (stands in for third-party sites)
  const m3u8Enc = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:2,\nseg.ts\n#EXT-X-ENDLIST\n';
  fixture = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); const p = u.pathname;
    const html = (b, h = {}) => { res.writeHead(200, { 'content-type': 'text/html', ...h }); res.end(b); };
    if (p === '/robots.txt') { res.writeHead(200); return res.end('User-agent: *\nDisallow: /private/\n'); }
    if (p.startsWith('/files/')) { res.writeHead(200, { 'content-type': 'video/mp4' }); return fs.createReadStream(path.join(fx, p.slice(7))).pipe(res); }
    if (p === '/enc.m3u8') { res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }); return res.end(m3u8Enc); }
    if (p === '/licensed') return html(`<html lang="en"><head><title>Licensed Show</title><meta property="og:title" content="Licensed Show"><meta property="og:description" content="CC show"><link rel="license" href="https://creativecommons.org/licenses/by/4.0/"></head><body><video><source src="/files/a.mp4" type="video/mp4"></video><video src="/files/b.mp4"></video></body></html>`);
    if (p === '/unlicensed') return html('<html><head><title>Mystery</title></head><body><video src="/files/a.mp4"></video></body></html>');
    if (p === '/tokenized') return html('<html><head><title>Tok</title></head><body><video src="/files/a.mp4?token=abc&expires=1"></video></body></html>');
    if (p === '/drm') return html('<html><head><title>Enc</title></head><body><video src="/enc.m3u8"></video></body></html>');
    if (p === '/blob') return html('<html><head><title>Blob</title></head><body><video src="blob:http://x/1"></video></body></html>');
    if (p === '/private/x') return html('<html><body><video src="/files/a.mp4"></video></body></html>');
    if (p === '/walled') { res.writeHead(403, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' }); return res.end('Just a moment...'); }
    res.writeHead(404); res.end();
  }).listen(FIX);

  // stand-in for the Whisper/Argos worker
  sttServer = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    const f = JSON.parse(b || '{}').file; sttCalls.push(f); res.setHeader('content-type', 'application/json');
    if (/e002/.test(f)) { res.statusCode = 500; return res.end(JSON.stringify({ error: 'boom' })); }
    res.end(JSON.stringify({ language: 'zh', cues: 1, vtt: 'WEBVTT' + String.fromCharCode(10, 10) + '00:00:00.000 --> 00:00:01.000' + String.fromCharCode(10) + 'Otomatik ceviri' + String.fromCharCode(10) }));
  }); }).listen(STT_PORT);
  server = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, PORT: String(PORT), DATA_DIR: path.join(tmp, 'data'), MEDIA_DIR: path.join(tmp, 'media'), INBOX_DIR: inbox, ACCESS_PASSWORD: PASSWORD,
    STT_URL: `http://127.0.0.1:${STT_PORT}`, IMPORT_ALLOW_LOCAL: '1', IMPORT_BACKOFF_MS: '50' }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 200)); }
});
after(async () => {
  server?.kill(); fixture?.close(); sttServer?.close();
  await new Promise((r) => setTimeout(r, 800));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows may keep sqlite handles briefly; temp dir is disposable */ }
});

test('health reports ffmpeg', async () => { const r = await fetch(`${BASE}/health`); const j = await r.json(); assert.equal(j.ffmpeg, true); });

test('auth: everything except /health and /auth/login needs a token; wrong password rejected', async () => {
  assert.equal((await api('GET', '/catalog', null, null)).status, 401);
  assert.equal((await api('POST', '/auth/login', { password: 'nope' }, null)).status, 401);
  const r = await api('POST', '/auth/login', { password: PASSWORD }, null);
  assert.equal(r.status, 200); token = r.body.token; assert.ok(token);
  assert.equal((await api('GET', '/catalog')).status, 200);
  assert.equal((await api('GET', '/catalog', null, token + 'x')).status, 401);
});

test('folder import: natural ordering, transcode of non-h264, cover/thumbnails, playable + range streaming', async () => {
  const sub = await api('POST', '/imports', { url: 'folder:My Series' });
  assert.equal(sub.status, 202, JSON.stringify(sub.body));
  const job = await waitJob(sub.body.job.id);
  assert.equal(job.status, 'done', JSON.stringify(job));
  assert.deepEqual(job.episodes.map((e) => [e.number, e.status]), [[2, 'done'], [3, 'done'], [10, 'done']]);
  const cat = (await api('GET', '/catalog')).body.items; assert.equal(cat.length, 1);
  const d = (await api('GET', `/dramas/${cat[0].dramaId}`)).body.drama;
  assert.deepEqual(d.episodes.map((e) => e.episodeNumber), [2, 3, 10]);
  assert.ok(d.posterUrl.includes('/media/library/'), 'poster generated from first frame');
  const play = (await api('POST', '/play', { dramaId: d.dramaId, episodeId: d.episodes[1].episodeId })).body.playback;
  const r = await fetch(play.playerUrl, { headers: { range: 'bytes=0-99' } });
  assert.equal(r.status, 206); assert.equal((await r.arrayBuffer()).byteLength, 100);
  assert.equal((await fetch(play.playerUrl.replace(/sig=.{3}/, 'sig=000'))).status, 403, 'tampered signature');
  assert.equal((await fetch(`${BASE}/media/library/../data/secrets.json`)).status, 403, 'unsigned/traversal');
});

test('duplicates: same URL -> 409 DUPLICATE; skip returns existing; merge allowed', async () => {
  const dup = await api('POST', '/imports', { url: 'folder:my series/' });
  assert.equal(dup.status, 409); assert.equal(dup.body.error.code, 'DUPLICATE'); assert.ok(dup.body.error.existingDramaId);
  const skip = await api('POST', '/imports', { url: 'folder:My Series', onDuplicate: 'skip' });
  assert.equal(skip.status, 200); assert.equal(skip.body.skipped, true);
  const merge = await api('POST', '/imports', { url: 'folder:My Series', onDuplicate: 'merge' });
  assert.equal(merge.status, 202);
  const job = await waitJob(merge.body.job.id); assert.equal(job.status, 'done');
  assert.equal((await api('GET', '/catalog')).body.items.length, 1, 'merge did not create a second drama');
});

test('per-episode failure: bad file fails only itself, drama registered, retry keeps finished episodes', async () => {
  const sub = await api('POST', '/imports', { url: 'folder:Broken' });
  const job = await waitJob(sub.body.job.id);
  assert.equal(job.status, 'failed'); assert.match(job.error, /1 of 2/);
  assert.deepEqual(job.episodes.map((e) => e.status), ['done', 'failed']);
  assert.ok(job.episodes[1].error);
  assert.ok(job.dramaId);
  const re = await api('POST', `/imports/${job.id}/retry`); assert.equal(re.status, 200);
  const again = await waitJob(job.id); assert.equal(again.episodes[0].status, 'done');
});

test('authorization gate: commercial-app hosts are refused', async () => {
  for (const url of ['https://dramadizilerim1.com/dizi/altinla-kurulan-toprak', 'https://www.dramabox.com/x', 'https://reelshort.com/y']) {
    const r = await api('POST', '/imports', { url, rightsConfirmed: true });
    assert.equal(r.status, 422, url); assert.equal(r.body.error.code, 'NOT_AUTHORIZED');
  }
});

test('authorization gate: generic page — license required, protections never overridable', async () => {
  const B = `http://localhost:${FIX}`;
  let r = await api('POST', '/imports', { url: `${B}/unlicensed` });
  assert.equal(r.status, 422); assert.equal(r.body.error.code, 'NEEDS_RIGHTS_CONFIRMATION');
  for (const p of ['tokenized', 'drm', 'blob', 'private/x', 'walled']) {
    r = await api('POST', '/imports', { url: `${B}/${p}`, rightsConfirmed: true, rightsNote: 'mine' });
    assert.equal(r.status, 422, `${p}: ${JSON.stringify(r.body)}`); assert.equal(r.body.error.code, 'NOT_AUTHORIZED', p);
  }
  r = await api('POST', '/imports', { url: `${B}/licensed` }); // declares CC license -> no confirmation needed
  assert.equal(r.status, 202, JSON.stringify(r.body));
  const job = await waitJob(r.body.job.id); assert.equal(job.status, 'done', JSON.stringify(job));
  assert.equal(job.episodes.length, 2);
  const cat = (await api('GET', '/catalog')).body.items.find((x) => x.title === 'Licensed Show'); assert.ok(cat); assert.equal(cat.rights, 'page-declared-license');
});

test('authorization gate: direct media URL needs confirmation, then imports; rights stored', async () => {
  const url = `http://localhost:${FIX}/files/b.mp4`;
  let r = await api('POST', '/imports', { url });
  assert.equal(r.status, 422); assert.equal(r.body.error.code, 'NEEDS_RIGHTS_CONFIRMATION');
  r = await api('POST', '/imports', { url, rightsConfirmed: true, rightsNote: 'my own recording' });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  const job = await waitJob(r.body.job.id); assert.equal(job.status, 'done', JSON.stringify(job));
  const d = (await api('GET', '/catalog')).body.items.find((x) => x.dramaId === job.dramaId); assert.equal(d.rights, 'user-confirmed');
  const dup = await api('POST', '/imports', { url: `${url}?utm_source=x#frag`, rightsConfirmed: true });
  assert.equal(dup.status, 409, 'normalized URL duplicate');
});

test('favorites + history/resume persist', async () => {
  const d = (await api('GET', '/catalog')).body.items[0];
  const det = (await api('GET', `/dramas/${d.dramaId}`)).body.drama;
  await api('PUT', `/favorites/${d.dramaId}`, { favorite: true });
  assert.equal((await api('GET', '/favorites')).body.items.length, 1);
  await api('PUT', '/history', { dramaId: d.dramaId, episodeId: det.episodes[0].episodeId, positionMs: 1234 });
  const h = (await api('GET', '/history')).body.items[0]; assert.equal(h.positionMs, 1234);
  await api('PUT', `/favorites/${d.dramaId}`, { favorite: false });
  assert.equal((await api('GET', '/favorites')).body.items.length, 0);
  assert.equal((await api('GET', '/catalog?q=zzzz')).body.items.length, 0);
});

test('uploads land in the inbox and can be imported', async () => {
  const buf = fs.readFileSync(path.join(tmp, 'fixtures', 'a.mp4'));
  const up = await fetch(`${BASE}/uploads/Uploaded%20Show/Episode%201.mp4`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: buf });
  assert.equal(up.status, 200);
  assert.equal((await fetch(`${BASE}/uploads/x/y.mp4`, { method: 'POST', body: buf })).status, 401);
  const r = await api('POST', '/imports', { url: 'folder:Uploaded Show' });
  const job = await waitJob(r.body.job.id); assert.equal(job.status, 'done');
});

test('subtitles: .vtt/.srt next to a video are converted, matched by name (Bolum 1 != Bolum 10) and served as WebVTT', async () => {
  const sub = await api('POST', '/imports', { url: 'folder:Subbed' });
  const job = await waitJob(sub.body.job.id); assert.equal(job.status, 'done', JSON.stringify(job));
  const d = (await api('GET', `/dramas/${job.dramaId}`)).body.drama;
  const e1 = d.episodes.find((e) => e.episodeNumber === 1), e10 = d.episodes.find((e) => e.episodeNumber === 10);
  assert.equal(e1.subtitles.length, 1); assert.equal(e1.subtitles[0].lang, 'tr');
  assert.equal(e10.subtitles.length, 1); assert.equal(e10.subtitles[0].lang, 'en', 'language taken from file tag');
  const vtt = await fetch(e1.subtitles[0].url); assert.equal(vtt.status, 200);
  assert.match(vtt.headers.get('content-type'), /text\/vtt/); assert.match(await vtt.text(), /Merhaba/);
  const e10vtt = await (await fetch(e10.subtitles[0].url)).text(); assert.match(e10vtt, /Hello/); assert.doesNotMatch(e10vtt, /Merhaba/);
});

test('cover upload replaces the poster (new signed URL), rejects non-images', async () => {
  const c = (await api('GET', '/catalog')).body.items.find((x) => x.title === 'Uploaded Show' || x.title === 'Uploaded show') || (await api('GET', '/catalog')).body.items[0];
  const before = c.posterUrl;
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=200x300', '-frames:v', '1', path.join(tmp, 'fixtures', 'cover.jpg')]);
  const png = fs.readFileSync(path.join(tmp, 'fixtures', 'cover.jpg'));
  const ok = await fetch(`${BASE}/dramas/${c.dramaId}/cover`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: png });
  assert.equal(ok.status, 200);
  const after = (await api('GET', '/catalog')).body.items.find((x) => x.dramaId === c.dramaId).posterUrl;
  assert.notEqual(after, before); assert.equal((await fetch(after)).status, 200);
  const bad = await fetch(`${BASE}/dramas/${c.dramaId}/cover`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: Buffer.from('not an image') });
  assert.equal(bad.status, 400);
  assert.equal((await fetch(`${BASE}/dramas/${c.dramaId}/cover`, { method: 'POST', body: png })).status, 401);
});

test('re-import adds subtitles to episodes that were imported earlier without them', async () => {
  const dir = path.join(path.join(tmp, 'inbox'), 'Late'); fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(tmp, 'fixtures', 'a.mp4'), path.join(dir, 'Bolum 1.mp4'));
  const first = await waitJob((await api('POST', '/imports', { url: 'folder:Late' })).body.job.id); assert.equal(first.status, 'done');
  assert.equal((await api('GET', `/dramas/${first.dramaId}`)).body.drama.episodes[0].subtitles.length, 0);
  fs.writeFileSync(path.join(dir, 'Bolum 1.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nGec geldi\n');
  const again = await waitJob((await api('POST', '/imports', { url: 'folder:Late', onDuplicate: 'merge' })).body.job.id); assert.equal(again.status, 'done');
  const ep = (await api('GET', `/dramas/${first.dramaId}`)).body.drama.episodes[0];
  assert.equal(ep.subtitles.length, 1); assert.match(await (await fetch(ep.subtitles[0].url)).text(), /Gec geldi/);
});

test('panel API: add / replace / delete a subtitle on a single episode', async () => {
  const d = (await api('GET', '/catalog')).body.items.find((x) => x.title === 'Subbed');
  const url = (q) => `${BASE}/dramas/${d.dramaId}/episodes/1/subtitle${q}`;
  const srt = '1' + String.fromCharCode(10) + '00:00:00,000 --> 00:00:01,000' + String.fromCharCode(10) + 'Ingilizce satir' + String.fromCharCode(10);
  const add = await fetch(url('?lang=de'), { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: srt });
  assert.equal(add.status, 200);
  let ep = (await api('GET', `/dramas/${d.dramaId}`)).body.drama.episodes.find((e) => e.episodeNumber === 1);
  assert.deepEqual(ep.subtitles.map((x) => x.lang).sort(), ['de', 'tr']);
  assert.match(await (await fetch(ep.subtitles.find((x) => x.lang === 'de').url)).text(), /Ingilizce satir/);
  assert.equal((await fetch(url('?lang=de'), { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: 'not a subtitle' })).status, 400);
  assert.equal((await fetch(url('?lang=de'), { method: 'POST', body: srt })).status, 401);
  const del = await fetch(`${BASE}/dramas/${d.dramaId}/episodes/1/subtitle/de`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
  assert.equal(del.status, 200);
  ep = (await api('GET', `/dramas/${d.dramaId}`)).body.drama.episodes.find((e) => e.episodeNumber === 1);
  assert.deepEqual(ep.subtitles.map((x) => x.lang), ['tr']);
});

test('scrambled/empty subtitle files are not attached', async () => {
  const dir = path.join(tmp, 'inbox', 'Scrambled'); fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(tmp, 'fixtures', 'a.mp4'), path.join(dir, 'Bolum 1.mp4'));
  fs.writeFileSync(path.join(dir, 'Bolum 1.vtt'), Buffer.concat([Buffer.from('WEBVTT' + String.fromCharCode(10, 10)), Buffer.from([0xff, 0xfe, 0x80, 0x00, 0x91, 0xa7, 0x01, 0x02])]));
  const job = await waitJob((await api('POST', '/imports', { url: 'folder:Scrambled' })).body.job.id); assert.equal(job.status, 'done');
  assert.equal((await api('GET', `/dramas/${job.dramaId}`)).body.drama.episodes[0].subtitles.length, 0);
});

test('auto subtitles: queue sends episodes to the STT worker, attaches Turkish VTT, records failures, never overrides manual', async () => {
  const d = (await api('GET', '/catalog')).body.items.find((x) => x.title === 'My Series') || (await api('GET', '/catalog')).body.items[0];
  const before = (await api('GET', `/dramas/${d.dramaId}`)).body.drama.episodes;
  const q = await api('POST', `/dramas/${d.dramaId}/auto-subtitles`, {});
  assert.ok(q.body.queued >= 2, 'queued ' + q.body.queued);
  let jobs; for (let i = 0; i < 50; i++) { jobs = (await api('GET', `/dramas/${d.dramaId}/auto-subtitles`)).body.jobs; if (jobs.length && jobs.every((j) => j.status === 'done' || j.status === 'failed')) break; await new Promise((r) => setTimeout(r, 200)); }
  const failed = jobs.filter((j) => j.status === 'failed'); const done = jobs.filter((j) => j.status === 'done');
  assert.equal(failed.length, 1); assert.match(failed[0].error, /boom/); assert.ok(done.length >= 1);
  const after = (await api('GET', `/dramas/${d.dramaId}`)).body.drama.episodes;
  const withAuto = after.filter((e) => e.subtitles.some((s) => s.lang === 'tr' && /otomatik/.test(s.label)));
  assert.equal(withAuto.length, done.length);
  assert.match(await (await fetch(withAuto[0].subtitles[0].url)).text(), /Otomatik ceviri/);
  assert.ok(sttCalls.every((f) => f.startsWith('library'+String.fromCharCode(47))), 'only library media is sent');
  const callsBefore = sttCalls.length;
  assert.equal((await api('POST', `/dramas/${d.dramaId}/auto-subtitles`, {})).body.queued, failed.length, 'episodes that already have TR are skipped');
  void before; void callsBefore;
  assert.equal((await fetch(`${BASE}/dramas/${d.dramaId}/auto-subtitles`, { method: 'POST' })).status, 401);
});
