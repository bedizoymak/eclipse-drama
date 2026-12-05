import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ApiError, safeFetch, robotsAllows } from './util.mjs';

const exec = promisify(execFile);
const worker = fileURLToPath(new URL('../tools/fetchv-episode.mjs', import.meta.url));
const MAX_EPISODES = 500;
const PROVIDERS = {
  'minidiziizle.com': { catalog: 'icerik', episode: slug => new RegExp('^/bolum/' + slug + '-(\\d+)-bolum/?$') },
  'shortizle.com': { catalog: 'icerik', episode: slug => new RegExp('^/watch/' + slug + '/1/(\\d+)/?$') },
  'dramadizilerim1.com': { catalog: 'dizi', episode: slug => new RegExp('^/izle/' + slug + '/?$') },
};
const decode = value => String(value || '').replace(/&amp;|&#038;/gi, '&').replace(/&quot;/gi, '"')
  .replace(/&apos;|&#39;|&#039;/gi, "'").replace(/&#8211;/g, '–').replace(/&#8217;/g, '’').trim();

export function seriesURL(value) {
  let url;
  try { url = new URL(value); } catch { /* invalid */ }
  const [, section, slug] = url?.pathname.match(/^\/([a-z]+)\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/) ?? [];
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !Object.hasOwn(PROVIDERS, url.hostname) || PROVIDERS[url.hostname].catalog !== section) {
    throw new ApiError(422, 'UNSUPPORTED_SERIES_URL', 'Desteklenen sitelerden birinin HTTPS dizi sayfasını girin.');
  }
  return url.origin + '/' + section + '/' + slug + '/';
}

export function isSeriesURL(value) {
  try { seriesURL(value); return true; } catch { return false; }
}

function htmlMeta(html, key) {
  return [...html.matchAll(/<meta\b[^>]*>/gi)].map(match => match[0]).find(tag => {
    const type = tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i)?.[1];
    return type?.toLowerCase() === key;
  })?.match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1];
}

function episodeLink(candidate, episodePath) {
  const match = episodePath.exec(candidate.pathname);
  if (!match) return null;
  if (candidate.hostname !== 'dramadizilerim1.com') {
    if (candidate.search) return null;
    return { number: Number(match[1]), ref: candidate.origin + candidate.pathname };
  }

  const ref = candidate.origin + candidate.pathname.replace(/\/$/, '');
  if (!candidate.search) return { number: 1, ref };
  const params = candidate.searchParams;
  const episode = params.get('e');
  if (params.size !== 2 || params.get('s') !== '1' || !/^\d+$/.test(episode ?? '')) return null;
  const number = Number(episode);
  return { number, ref: number === 1 ? ref : ref + '?s=1&e=' + number };
}

export function seriesFromHtml(html, address) {
  const url = new URL(seriesURL(address));
  const slug = url.pathname.split('/')[2];
  const episodePath = PROVIDERS[url.hostname].episode(slug);
  const episodes = new Map();
  for (const [, href] of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) {
    let candidate;
    try { candidate = new URL(decode(href), url); } catch { continue; }
    if (candidate.origin !== url.origin || candidate.username || candidate.password) continue;
    const link = episodeLink(candidate, episodePath);
    if (!link) continue;
    const { number, ref } = link;
    if (!Number.isInteger(number) || number < 1 || number > MAX_EPISODES) continue;
    episodes.set(number, { number, season: 1, title: 'Bölüm ' + number, ref });
  }
  if (url.hostname === 'shortizle.com' && episodes.has(1)) {
    const advertised = Number(decode(html).match(/"episode_count"\s*:\s*(\d+)/)?.[1]);
    if (Number.isInteger(advertised) && advertised >= Math.max(...episodes.keys()) && advertised <= MAX_EPISODES) {
      for (let number = 1; number <= advertised; number++) {
        const ref = url.origin + '/watch/' + slug + '/1/' + number;
        if (!episodes.has(number)) episodes.set(number, { number, season: 1, title: 'Bölüm ' + number, ref });
      }
    }
  }
  const ordered = [...episodes.values()].sort((a, b) => a.number - b.number);
  const publishedCount = url.hostname === 'minidiziizle.com' ? Number(html.match(/(\d+)\s+bölümü\s+yayında/i)?.[1]) : 0;
  if (!ordered.length || (publishedCount && publishedCount !== ordered.length) ||
      ordered.some((episode, i) => episode.number !== i + 1)) {
    throw new ApiError(422, 'INCOMPLETE_SERIES', 'Kaynak sayfanın bölüm bağlantıları 1’den itibaren eksiksiz doğrulanamadı.');
  }
  const heading = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, '');
  const title = decode(heading || htmlMeta(html, 'og:title') || html.match(/<title[^>]*>([^<]+)/i)?.[1])
    .replace(/\s*(?:Türkçe\s+(?:Altyazılı|Dublajlı)(?:\s+İzle)?|İzle)(?:\s*\|.*)?$/iu, '')
    .replace(/\s*\|.*$/, '').trim().slice(0, 180);
  if (!title) throw new ApiError(422, 'INCOMPLETE_SERIES', 'Dizi adı doğrulanamadı.');
  const rawCover = htmlMeta(html, 'og:image');
  let coverUrl = null;
  if (rawCover) {
    try {
      const candidate = new URL(decode(rawCover), url);
      if (candidate.origin === url.origin && !candidate.username && !candidate.password) coverUrl = candidate.href;
    } catch { /* use fallback thumbnail */ }
  }
  return {
    title, episodes: ordered, coverUrl, description: decode(htmlMeta(html, 'og:description')).slice(0, 1500),
    language: '', tags: [], sourceId: 'series:' + url.origin + url.pathname,
  };
}

export async function fetchSeriesHTML(value, signal) {
  const url = seriesURL(value);
  const origin = new URL(url).origin;
  if (!(await robotsAllows(url, signal))) throw new ApiError(422, 'NOT_AUTHORIZED', 'Kaynağın robots.txt dosyası otomatik erişime izin vermiyor.');
  const { res, body } = await safeFetch(url, {
    signal, maxBytes: 8 * 1024 * 1024,
    validateTarget(target) {
      if (target.origin !== origin) throw new ApiError(422, 'NOT_AUTHORIZED', 'Dizi sayfası farklı bir siteye yönlendirildi.');
    },
  });
  if (res.status === 429) throw new ApiError(503, 'SOURCE_RATE_LIMIT', 'Kaynak site geçici istek sınırı koydu.');
  if (!res.ok || res.headers.get('cf-mitigated') || /<title>\s*Just a moment/i.test(body.toString('utf8'))) {
    throw new ApiError(res.status >= 500 && !res.headers.get('cf-mitigated') ? 502 : 422, 'SOURCE_UNAVAILABLE',
      'Dizi sayfasına erişilemedi (HTTP ' + res.status + ').');
  }
  return body.toString('utf8');
}

async function load(ctx) {
  if (ctx.series) return ctx.series;
  ctx.series = ctx.fetchCatalog ? await ctx.fetchCatalog(ctx) : seriesFromHtml(await fetchSeriesHTML(ctx.url, ctx.signal), ctx.url);
  return ctx.series;
}

let lastStart = 0;
async function download(ctx, episode) {
  if (ctx.downloadEpisode) return ctx.downloadEpisode(ctx, episode);
  if (!(await robotsAllows(episode.ref, ctx.signal))) throw new ApiError(422, 'NOT_AUTHORIZED', 'Kaynağın robots.txt dosyası bu bölüme erişime izin vermiyor.');
  const extension = process.env.SERIES_FETCHV_DIR;
  if (!extension) throw new ApiError(422, 'SERIES_NOT_CONFIGURED', 'Sunucuda SERIES_FETCHV_DIR ayarlanmamış.');
  const dir = path.join(ctx.workDir, 'episode-' + episode.number);
  await fs.mkdir(dir, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP|TMPDIR|USERPROFILE|HOME|LOCALAPPDATA|APPDATA|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|PLAYWRIGHT_BROWSERS_PATH)$/i.test(key)));
  for (let attempt = 0; attempt < 3; attempt++) {
    const pause = Math.max(0, lastStart + 5500 - Date.now());
    if (pause) await new Promise(resolve => setTimeout(resolve, pause));
    try {
      lastStart = Date.now();
      const { stdout } = await exec(process.execPath, [worker, episode.ref], {
        env: { ...env, FETCHV_EXTENSION: path.resolve(extension), FETCHV_DOWNLOAD_DIR: dir,
          FETCHV_EXPECT_EPISODE: String(episode.number), FETCHV_REQUIRE_SOURCE: '1',
          FETCHV_HEADLESS: process.env.SERIES_HEADLESS === '1' ? '1' : '0' },
      signal: ctx.signal, timeout: 150000, windowsHide: true, maxBuffer: 128 * 1024,
      });
      const result = JSON.parse(stdout);
      const file = await fs.realpath(result.file);
      if (path.dirname(file) !== await fs.realpath(dir) || !/\.mp4$/i.test(file) ||
          !['player-url', 'playlist-url-and-duration'].includes(result.matchingMethod) || !Number.isFinite(result.duration) || result.duration <= 0) {
        throw new Error('Video, bölümün oynatıcısıyla eşleşmedi.');
      }
      return { kind: 'file', path: file, duration: result.duration, fromSeries: true };
    } catch (error) {
      const detail = String(error.stderr || error.message);
      if (/AGE_VERIFICATION_REQUIRED/.test(detail)) {
        throw new ApiError(422, 'AGE_VERIFICATION_REQUIRED', 'Yaş doğrulaması gerekiyor. Bu bölüm otomatik olarak işlenemedi.');
      }
      if (/istek sınırı|HTTP hatası: 429/i.test(detail)) {
        if (attempt < 2) { await new Promise(resolve => setTimeout(resolve, 180000)); continue; }
        throw new ApiError(422, 'SOURCE_RATE_LIMIT', 'Kaynak site istek sınırı koydu. Bekledikten sonra başarısız bölümleri yeniden deneyin.');
      }
      if (/DRM|oynatma isteği HTTP (401|403)|HTTP hatası: (401|403)/i.test(detail)) {
        throw new ApiError(422, 'NOT_AUTHORIZED', 'Kaynak oynatmaya izin vermedi veya DRM gerektiriyor.');
      }
      if (/tarayıcı.*bulunamadı|Executable doesn't exist|Cannot find package|manifest.json/i.test(detail)) {
        throw new ApiError(422, 'SERIES_NOT_CONFIGURED', 'Sunucuda Playwright Chromium ve FetchV 4.0.4 kurulumu gerekli.');
      }
      throw new ApiError(502, 'EPISODE_DOWNLOAD_FAILED', 'Bölüm ' + episode.number + ' için doğrulanmış MP4 alınamadı.');
    }
  }
}

export const seriesAdapter = {
  id: 'server-series', name: 'Sunucu dizi kuyruğu',
  async fetchMetadata(ctx) { return load(ctx); },
  async listEpisodes(ctx) { return (await load(ctx)).episodes; },
  async validateAuthorization(ctx) {
    return { authorized: false, needsConfirmation: true,
      reason: 'Yalnızca indirme ve kitaplıkta yayınlama hakkına sahip olduğunuz dizileri ekleyin.' };
  },
  resolveStream: download,
};
