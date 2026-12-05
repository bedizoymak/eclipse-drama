import { execFile, fork } from 'node:child_process';
import { openAsBlob } from 'node:fs';
import { appendFile, mkdtemp, rm, realpath, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { fetchSeriesHTML, seriesFromHtml } from '../lib/series.mjs';
import { ApiError, robotsAllows, safeFetch } from '../lib/util.mjs';

const exec = promisify(execFile);
const endpoint = new URL(process.env.ECLIPSE_SERIES_SERVER || 'https://drama.eclipsemuhendislik.com');
const token = process.env.SERIES_WORKER_TOKEN;
const extension = process.env.SERIES_FETCHV_DIR;
const browserWorker = fileURLToPath(new URL('./fetchv-episode.mjs', import.meta.url));
const logFile = process.env.SERIES_WORKER_LOG || 'series-worker.log';
if (!token || !extension || (endpoint.protocol !== 'https:' && !['127.0.0.1','localhost'].includes(endpoint.hostname)) ||
    endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
  throw new Error('SERIES_WORKER_TOKEN, SERIES_FETCHV_DIR ve bir HTTPS sunucu adresi gerekiyor.');
}

async function request(route, { lease, body, headers = {} } = {}) {
  const response = await fetch(new URL(route, endpoint), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(body instanceof Blob ? 100_000 : 15_000),
    headers: { authorization: 'Bearer ' + token, ...headers, ...(lease ? { 'x-worker-lease': lease } : {}) }, body,
  });
  if (!response.ok) {
    const error = new Error('Eclipse worker HTTP ' + response.status);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function failureCode(error) {
  if (error instanceof ApiError && error.code === 'SOURCE_RATE_LIMIT') return error.code;
  if (error instanceof ApiError && (error.code === 'NOT_AUTHORIZED' || error.status === 403)) return 'NOT_AUTHORIZED';
  if (error.code === 'TOO_LARGE') return error.code;
  const text = String(error.stderr || error.message);
  if (/AGE_VERIFICATION_REQUIRED/.test(text)) return 'AGE_VERIFICATION_REQUIRED';
  if (/istek sınırı|HTTP hatası: 429/i.test(text)) return 'SOURCE_RATE_LIMIT';
  if (/DRM|oynatma isteği HTTP (401|403)|HTTP hatası: (401|403)/i.test(text)) return 'NOT_AUTHORIZED';
  if (/Executable doesn't exist|Cannot find package|manifest.json/i.test(text)) return 'SERIES_NOT_CONFIGURED';
  return 'EPISODE_DOWNLOAD_FAILED';
}

async function log(message) {
  const line = new Date().toISOString() + ' ' + message;
  console.log(line);
  await appendFile(logFile, line + '\n').catch(() => {});
}

let browserSession;
let browserLastUsed = 0;
async function downloadReusingBrowser(task, dir, env) {
  if (!browserSession || !browserSession.child.connected) {
    const spool = await mkdtemp(path.join(tmpdir(), 'eclipse-browser-session-'));
    const child = fork(browserWorker, ['--worker'], {
      execArgv: [], env: { ...env, FETCHV_DOWNLOAD_DIR: spool }, windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    child.on('exit', () => { void rm(spool, { recursive: true, force: true }).catch(() => {}); });
    browserSession = { child, spool };
  }
  const { child, spool } = browserSession;
  const id = task.id + ':' + task.lease;
  const result = await new Promise((resolve, reject) => {
    function finish(error, value) {
      clearTimeout(timer);
      child.off('message', message);
      child.off('exit', exit);
      child.off('error', exit);
      if (error) reject(error); else resolve(value);
    }
    function message(response) {
      if (response.id === id) finish(response.error && new Error(response.error), response.result);
    }
    function exit() { finish(new Error('FetchV tarayıcı işlemi kapandı.')); }
    const timer = setTimeout(() => {
      finish(new Error('FetchV tarayıcı işlemi zaman aşımına uğradı.'));
      if (child.connected) child.disconnect();
    }, 110_000);
    child.on('message', message);
    child.once('exit', exit);
    child.once('error', exit);
    child.send({ kind: 'episode', id, url: task.url, episode: task.episode }, error => {
      if (error) finish(error);
    });
  }).finally(() => { browserLastUsed = Date.now(); });
  const file = await realpath(result.file);
  if (path.dirname(file) !== await realpath(spool) || !/\.mp4$/i.test(file)) throw Error('Invalid worker result.');
  const destination = path.join(dir, path.basename(file));
  try { await copyFile(file, destination); }
  finally { await rm(file, { force: true }).catch(() => {}); }
  return { ...result, file: destination };
}

async function run(task) {
  const dir = await mkdtemp(path.join(tmpdir(), 'eclipse-series-episode-'));
  const route = '/series-worker/' + encodeURIComponent(task.id);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP|TMPDIR|USERPROFILE|HOME|LOCALAPPDATA|APPDATA|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|PLAYWRIGHT_BROWSERS_PATH)$/i.test(key)));
  try {
    if (task.kind === 'catalog') {
      const html = await fetchSeriesHTML(task.url);
      const catalog = seriesFromHtml(html, task.url);
      let cover;
      if (catalog.coverUrl) {
        try {
          const origin = new URL(task.url).origin;
          const result = await safeFetch(catalog.coverUrl, { maxBytes: 3 * 1024 * 1024, validateTarget(url) {
            if (url.origin !== origin) throw Error('Dış kapak yönlendirmesi.');
          } });
          if (result.res.ok && /^image\/(?:jpeg|png|webp)\b/i.test(result.res.headers.get('content-type') || '')) {
            cover = result.body.toString('base64');
          }
        } catch { /* server uses the first video frame */ }
      }
      await request(route + '/catalog', { lease: task.lease, body: JSON.stringify({ html, cover }),
        headers: { 'content-type': 'application/json' } });
      await log('Katalog aktarıldı · ' + catalog.episodes.length + ' bölüm');
      return;
    }
    if (task.kind !== 'episode' || !(await robotsAllows(task.url))) {
      throw new ApiError(422, 'NOT_AUTHORIZED', 'Bölüm adresi otomatik erişime kapalı.');
    }
    const browserEnv = { ...env, FETCHV_EXTENSION: path.resolve(extension), FETCHV_DOWNLOAD_DIR: dir,
        FETCHV_EXPECT_EPISODE: String(task.episode), FETCHV_REQUIRE_SOURCE: '1',
        ...(process.env.FETCHV_SHORTIZLE_PROFILE ? { FETCHV_SHORTIZLE_PROFILE: process.env.FETCHV_SHORTIZLE_PROFILE } : {}),
        FETCHV_HEADLESS: process.env.SERIES_HEADLESS === '1' ? '1' : '0' };
    const result = process.env.SERIES_REUSE_BROWSER === '1' ? await downloadReusingBrowser(task, dir, browserEnv)
      : JSON.parse((await exec(process.execPath, [browserWorker, task.url], {
      env: browserEnv,
      timeout: 110_000, windowsHide: true, maxBuffer: 128 * 1024,
    })).stdout);
    const file = await realpath(result.file);
    if (path.dirname(file) !== await realpath(dir) || !/\.mp4$/i.test(file)) throw Error('Invalid worker result.');
    const blob = await openAsBlob(file);
    if (blob.size > 90 * 1024 * 1024) throw Object.assign(new Error('Size limit.'), { code: 'TOO_LARGE' });
    await request(route + '/video', { lease: task.lease, body: blob, headers: {
      'content-type': 'application/octet-stream', 'x-video-duration': String(result.duration),
      'x-source-match': result.matchingMethod,
    } });
    await log('Bölüm ' + task.episode + ' aktarıldı');
  } catch (error) {
    const code = failureCode(error);
    const detail = String(error.stderr || error.message);
    const stage = /görev sekmesi başka|harici yönlendirme/i.test(detail) ? 'FETCHV_TASK_REDIRECT' :
      /aktif videoyla güvenli biçimde eşleşen/i.test(detail) ? 'FETCHV_SOURCE_MISMATCH' :
      /locator\.waitFor: Timeout|oynatıcı hazırlanamadı/i.test(detail) ? 'PLAYER_TIMEOUT' : '';
    await log((task.episode ? 'Bölüm ' + task.episode : 'Katalog') + ' · ' + code +
      (stage ? ' · ' + stage : '') + ' · ' + task.url);
    try {
      await request(route + '/fail', { lease: task.lease, body: JSON.stringify({ code }),
        headers: { 'content-type': 'application/json' } });
    } catch (reportError) {
      if (reportError.status !== 409) console.error(reportError.message);
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

await log('Eclipse Drama Windows çalışanı hazır: ' + endpoint.origin);
let lastError;
let connected = false;
for (;;) {
  try {
    const { task } = await request('/series-worker/claim');
    if (!connected) { connected = true; await log('Sunucu bağlantısı doğrulandı.'); }
    lastError = undefined;
    if (task) await run(task);
    else if (browserSession?.child.connected && Date.now() - browserLastUsed > 120_000) {
      browserSession.child.disconnect();
    }
    await delay(task ? 5500 : 2500);
  } catch (error) {
    if (lastError !== error.message) await log(error.message);
    lastError = error.message;
    connected = false;
    await delay(15000);
  }
}

