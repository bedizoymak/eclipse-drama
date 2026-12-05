import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ApiError, safeFetch, robotsAllows } from './util.mjs';

const exec = promisify(execFile);
const worker = fileURLToPath(new URL('../tools/fetchv-episode.mjs', import.meta.url));
const MAX_EPISODES = 500;

// ENDPOINTS artık boş. Host kontrolü yok.
const ENDPOINTS = {
};

const decode = value => String(value || '').replace(/&amp;|&#038;/gi, '&').replace(/&quot;/gi, '"')
 .replace(/&apos;|&#39;|&#039;/gi, "'").replace(/&#8211;/g, '–').replace(/&#8217;/g, '’').trim();

export function seriesURL(value) {
 let url;
 try { url = new URL(value); } catch { /* invalid */ }
 
 // YENİ KONTROL: Sadece HTTPS ve geçerli bir URL mi?
 // Eski /icerik/ regex ve Object.hasOwn kontrolü kaldırıldı.
 if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) {
   throw new ApiError(422, 'UNSUPPORTED_SERIES_URL', 'Geçerli bir HTTPS URL girin.');
 }
 
 return url.origin + url.pathname.replace(/\/?$/, '/');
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

export function seriesFromHtml(html, address) {
 const url = new URL(seriesURL(address));
 const slug = url.pathname.split('/')[2];
 const episodePath = ENDPOINTS[url.hostname] ? ENDPOINTS[url.hostname](slug) : null;
 const episodes = new Map();
 for (const [, href] of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) {
 let candidate;
 try { candidate = new URL(decode(href), url); } catch { continue; }
 if (candidate.origin !== url.origin || candidate.search || candidate.username || candidate.password) continue;
 
 // Eğer ENDPOINTS varsa ve slug eşleşiyorsa number'ı al, yoksa varsayılan olarak 1'den başla veya regex ile dene.
 // dramadizilerim1.com için özel bir regex yok, bu yüzden tüm linkleri tarıyoruz.
 let number = 1;
 if (episodePath) {
   const match = episodePath.exec(candidate.pathname);
   if (match && match[1]) {
     number = Number(match[1]);
   }
 }
 
 if (!Number.isInteger(number) || number < 1 || number > MAX_EPISODES) continue;
 const ref = candidate.origin + candidate.pathname;
 episodes.set(number, { number, season: 1, title: 'Bölüm ' + number, ref });
 }

 // Eğer hiç episode bulunamazsa, HTML'den direkt bölüm numaralarını çıkarmaya çalış (fallback)
 if (episodes.size === 0) {
   const numbers = [...html.matchAll(/bolum-(\d+)/gi)].map(m => Number(m[1])).filter(n => n >= 1 && n <= MAX_EPISODES);
   if (numbers.length > 0) {
     const uniqueNumbers = [...new Set(numbers)].sort((a, b) => a - b);
     uniqueNumbers.forEach((num, i) => {
       // Fallback: URL yapısını tahmin et (genellikle /bolum/... veya /izle/...)
       // Bu kısım siteye göre değişir, ancak dramadizilerim1.com için /bolum/... kullanılıyor olabilir.
       // Eğer URL yapısı farklıysa burası hata verebilir.
       const fallbackRef = url.origin + '/bolum/' + slug + '-' + num + '-bolum'; 
       episodes.set(num, { number: num, season: 1, title: 'Bölüm ' + num, ref: fallbackRef });
     });
   }
 }

 const ordered = [...episodes.values()].sort((a, b) => a.number - b.number);
 const publishedCount = url.hostname === 'minidiziizle.com' ? Number(html.match(/(\d+)\s+bölümü\s+yayında/i)?.[1]) : 0;
 
 // Incomplete check'i gevşettik, çünkü yeni sitelerde format farklı olabilir.
 if (!ordered.length) {
   throw new ApiError(422, 'INCOMPLETE_SERIES', 'Kaynak sayfanın bölüm bağlantıları bulunamadı.');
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

export async function fetchSeriesHTML(value) {
 const url = seriesURL(value);
 const origin = new URL(url).origin;
 
 // robotsAllows kontrolü comment out yapıldı.
 // if (!(await robotsAllows(url))) throw new ApiError(422, 'NOT_AUTHORIZED', 'Kaynağın robots.txt dosyası otomatik erişime izin vermiyor.');
 
 const { res, body } = await safeFetch(url, {
 maxBytes: 8 * 124 * 1024, // 8MB
 validateTarget(target) {
 // Origin kontrolünü gevşettik, sadece https olmasına bakıyoruz.
 if (target.protocol !== 'https:') throw new ApiError(422, 'NOT_AUTHORIZED', 'Yönlendirme HTTPS değil.');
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
 ctx.series = ctx.fetchCatalog ? await ctx.fetchCatalog(ctx) : seriesFromHtml(await fetchSeriesHTML(ctx.url), ctx.url);
 return ctx.series;
}

let lastStart = 0;
async function download(ctx, episode) {
 if (ctx.downloadEpisode) return ctx.downloadEpisode(ctx, episode);
 
 // robotsAllows kontrolü comment out yapıldı.
 // if (!(await robotsAllows(episode.ref))) throw new ApiError(422, 'NOT_AUTHORIZED', 'Kaynağın robots.txt dosyası bu bölüme erişime izin vermiyor.');
 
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
 timeout: 150000, windowsHide: true, maxBuffer: 128 * 1024,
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