import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ApiError, safeFetch } from './util.mjs'; // robotsAllows kaldırıldı

const exec = promisify(execFile);
const worker = fileURLToPath(new URL('../tools/fetchv-episode.mjs', import.meta.url));
const MAX_EPISODES = 500;

// Host kontrolü yok artık
const ENDPOINTS = {};

const decode = value => String(value || '').replace(/&amp;|&#038;/gi, '&').replace(/&quot;/gi, '"')
 .replace(/&apos;|&#39;|&#039;/gi, "'").replace(/&#8211;/g, '–').replace(/&#8217;/g, '’').trim();

export function seriesURL(value) {
 let url;
 try { url = new URL(value); } catch { /* invalid */ }
 
 // Sadece HTTPS ve geçerli URL kontrolü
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
 const slug = url.pathname.split('/')[2]; // /dizi/slug veya /izle/slug
  
 // Yeni Regex: /dizi/ veya /izle/ ile başlayan ve slug içeren linkleri bul
 // Örnek: /dizi/eski-sevgilim-artik-ceo/bolum-1
 const episodePattern = new RegExp(`^/${slug}/?(?:bolum-(\\d+)|episode/(\\d+))?/?$`, 'i');
 
 const episodes = new Map();
 
 // Tüm linkleri tara
 for (const [, href] of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) {
   let candidate;
   try { candidate = new URL(decode(href), url); } catch { continue; }
   
   // Aynı origin olmalı
   if (candidate.origin !== url.origin) continue;
   
   // Query string veya auth bilgisi olanları atla
   if (candidate.search || candidate.username || candidate.password) continue;
   
   // Path'i normalize et
   const cleanPath = candidate.pathname.replace(/\/?$/, '');
   
   // Bölüm numarasını çıkar
   let number = null;
   
   // 1. Durum: /dizi/slug/bolum-X şeklinde linkler
   const matchBolum = cleanPath.match(new RegExp(`^/${slug}/bolum-(\\d+)$`, 'i'));
   if (matchBolum) {
     number = Number(matchBolum[1]);
   }
   
   // 2. Durum: /dizi/slug/1 veya /izle/slug/1 şeklinde linkler (kısa linkler)
   if (number === null) {
     const matchShort = cleanPath.match(new RegExp(`^/${slug}/(\\d+)$`, 'i'));
     if (matchShort) {
       number = Number(matchShort[1]);
     }
   }
   
   // 3. Durum: /izle/slug-bolum-x şeklinde linkler
   if (number === null) {
     const matchIzle = cleanPath.match(new RegExp(`^/${slug}-bolum-(\\d+)$`, 'i'));
     if (matchIzle) {
       number = Number(matchIzle[1]);
     }
   }
   
   if (number && number >= 1 && number <= MAX_EPISODES) {
     const ref = candidate.origin + candidate.pathname;
     episodes.set(number, { number, season: 1, title: 'Bölüm ' + number, ref });
   }
 }

 // Eğer hiç episode bulunamazsa, HTML'den direkt "Bölüm X" yazılarını veya linkleri dene
 if (episodes.size === 0) {
   // Basit fallback: Sayfadaki tüm sayıları dene (riskli ama gerekli)
   // Veya daha güvenli bir yöntem: /dizi/slug/... pattern'ini tekrar dene
   const numbers = [...html.matchAll(/(?:bolum|episode)[-_](\d+)/gi)].map(m => Number(m[1])).filter(n => n >= 1 && n <= MAX_EPISODES);
   if (numbers.length > 0) {
     const uniqueNumbers = [...new Set(numbers)].sort((a, b) => a - b);
     uniqueNumbers.forEach((num, i) => {
       // Fallback URL yapısını tahmin et
       const fallbackRef = url.origin + '/' + slug + '-bolum-' + num; 
       episodes.set(num, { number: num, season: 1, title: 'Bölüm ' + num, ref: fallbackRef });
     });
   }
 }

 const ordered = [...episodes.values()].sort((a, b) => a.number - b.number);

 // En az 1 bölüm varsa devam et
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
 
 // robotsAllows kaldırıldı, direkt fetch
 const { res, body } = await safeFetch(url, {
 maxBytes: 8 * 1024 * 1024,
 validateTarget(target) {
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
 
 // robotsAllows kaldırıldı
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