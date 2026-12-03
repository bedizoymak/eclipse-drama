// Source adapters. Each adapter is a plugin implementing:
//   id, name
//   canHandle(url)                      -> boolean (sync, URL shape only)
//   fetchMetadata(ctx)                  -> {title, description, coverUrl, language, tags, year, sourceId}
//   listEpisodes(ctx)                   -> [{number, season, title, ref}]  (ordered)
//   validateAuthorization(ctx)          -> {authorized, level, reason, needsConfirmation}
//   resolveStream(ctx, episode)         -> {kind:'file'|'http'|'hls', path?|url?}
// ctx = {url, rightsConfirmed, rightsNote}. Hard refusals (DRM, tokenized URLs, anti-bot walls, robots.txt,
// commercial-app hosts) set {authorized:false, needsConfirmation:false}: user confirmation can NOT override them.
//
// To add a provider: write an object with the methods above and push it onto ADAPTERS (before `generic`).
import fs from 'node:fs';
import path from 'node:path';
import { ApiError, isBlockedHost, naturalCompare, robotsAllows, safeFetch } from './util.mjs';

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|avi|ts|ogv)$/i;
const STREAM_EXT = /\.(mp4|m4v|mov|webm|m3u8)$/i;
const TOKEN_PARAM = /^(token|sig|signature|expires|exp|hmac|policy|key-pair-id|x-amz-[a-z-]+|auth|hdnts|e|st|md5)$/i;
const OPEN_HOSTS = /(^|\.)(blender\.org|wikimedia\.org|archive\.org)$/i; // only blender/wikimedia auto-authorize; see directAdapter
const CC = /creativecommons\.org|publicdomain|\bcc0\b|\bcc-by\b|public domain/i;

const inboxDir = () => path.resolve(process.env.INBOX_DIR || path.join(process.env.MEDIA_DIR || 'media', 'inbox'));
const importRoots = () => (process.env.IMPORT_ROOTS ? process.env.IMPORT_ROOTS.split(path.delimiter === ';' ? ';' : ',') : []).map((p) => path.resolve(p)).concat(inboxDir());

const hasTokenParams = (u) => [...new URL(u).searchParams.keys()].some((k) => TOKEN_PARAM.test(k));
const titleFromName = (n) => n.replace(/\.[a-z0-9]+$/i, '').replace(/[_.]+/g, ' ').replace(/\s+/g, ' ').trim();

function episodeNumberFromName(name, fallback) {
  const base = name.replace(/\.[a-z0-9]+$/i, '');
  const m = base.match(/(?:^|[^a-z])(?:e|ep|episode|bolum|bölüm|part)[ ._-]*(\d{1,4})/i) || [...base.matchAll(/(\d{1,4})/g)].pop();
  return m ? Number(m[1]) : fallback;
}

// ---------------------------------------------------------------- folder (user's own storage)
export const folderAdapter = {
  id: 'folder', name: 'Local folder / NAS',
  canHandle: (url) => /^(folder:|file:)/i.test(url) || /^[a-z]:[\\/]/i.test(url) || url.startsWith('/'),
  resolveDir(url) {
    let p = url.replace(/^(folder:|file:\/*)/i, '');
    if (/^[a-z]:[\\/]/i.test(url)) p = url;
    if (p.startsWith('//')) p = p.slice(1);
    const candidates = path.isAbsolute(p) ? [path.resolve(p)] : importRoots().map((r) => path.resolve(r, p));
    for (const c of candidates) {
      const inside = importRoots().some((r) => c === r || c.startsWith(r + path.sep));
      if (inside && fs.existsSync(c) && fs.statSync(c).isDirectory()) return c;
    }
    throw new ApiError(422, 'UNSUPPORTED_SOURCE', `Folder not found or outside the allowed import roots (${importRoots().join(', ')}).`);
  },
  async fetchMetadata(ctx) {
    const dir = this.resolveDir(ctx.url);
    let info = {};
    try { info = JSON.parse(fs.readFileSync(path.join(dir, 'info.json'), 'utf8')); } catch { /* optional */ }
    const cover = ['cover', 'poster', 'folder'].flatMap((n) => ['jpg', 'jpeg', 'png', 'webp'].map((e) => `${n}.${e}`)).find((f) => fs.existsSync(path.join(dir, f)));
    return { title: info.title || titleFromName(path.basename(dir)), description: info.description || '', coverUrl: cover ? path.join(dir, cover) : null,
      language: info.language || '', tags: info.tags || [], year: info.year || null, sourceId: dir.toLowerCase() };
  },
  async listEpisodes(ctx) {
    const dir = this.resolveDir(ctx.url);
    const files = fs.readdirSync(dir).filter((f) => VIDEO_EXT.test(f)).sort(naturalCompare);
    const eps = files.map((f, i) => ({ number: episodeNumberFromName(f, i + 1), season: 1, title: titleFromName(f), ref: path.join(dir, f) }));
    return eps.sort((a, b) => a.number - b.number || naturalCompare(a.ref, b.ref));
  },
  async validateAuthorization() { return { authorized: true, level: 'local', reason: "File is on the user's own storage." }; },
  async resolveStream(ctx, ep) { return { kind: 'file', path: ep.ref }; },
};

// ---------------------------------------------------------------- Internet Archive (open-license check via item metadata)
export const archiveAdapter = {
  id: 'archive.org', name: 'Internet Archive',
  canHandle: (url) => { try { const u = new URL(url); return /(^|\.)archive\.org$/i.test(u.hostname) && /^\/details\/[^/]+/.test(u.pathname); } catch { return false; } },
  itemId: (url) => new URL(url).pathname.split('/')[2],
  async item(ctx) {
    ctx._item ||= JSON.parse((await safeFetch(`https://archive.org/metadata/${this.itemId(ctx.url)}`, { maxBytes: 8 * 1024 * 1024 })).body.toString('utf8'));
    if (!ctx._item?.metadata) throw new ApiError(422, 'UNSUPPORTED_SOURCE', 'Internet Archive item not found.');
    return ctx._item;
  },
  async fetchMetadata(ctx) {
    const it = await this.item(ctx); const m = it.metadata; const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
    return { title: arr(m.title)[0] || this.itemId(ctx.url), description: String(arr(m.description)[0] || '').replace(/<[^>]+>/g, ' ').trim(), coverUrl: `https://archive.org/services/img/${this.itemId(ctx.url)}`,
      language: arr(m.language)[0] || '', tags: arr(m.subject).flatMap((s) => String(s).split(/[;,]/)).map((s) => s.trim()).filter(Boolean).slice(0, 8),
      year: Number(String(arr(m.date)[0] || '').slice(0, 4)) || null, sourceId: `archive.org:${this.itemId(ctx.url)}` };
  },
  async listEpisodes(ctx) {
    const it = await this.item(ctx); const groups = new Map();
    const rank = (f) => (f.source === 'original' ? 0 : 1) + (/\.mp4$/i.test(f.name) ? 0 : 2);
    for (const f of it.files || []) {
      if (!VIDEO_EXT.test(f.name) || /_(thumb|preview)/i.test(f.name)) continue;
      const base = f.name.replace(/\.[a-z0-9]+$/i, '').replace(/_(512kb|256kb|h264|hd)$/i, '').replace(/\.(ia|mpeg4)$/i, '');
      const cur = groups.get(base);
      if (!cur || rank(f) < rank(cur)) groups.set(base, f);
    }
    const names = [...groups.keys()].sort(naturalCompare).slice(0, 200);
    return names.map((base, i) => ({ number: names.length === 1 ? 1 : episodeNumberFromName(base, i + 1), season: 1, title: titleFromName(base.split('/').pop()), ref: groups.get(base).name }));
  },
  async validateAuthorization(ctx) {
    const m = (await this.item(ctx)).metadata;
    const lic = [m.licenseurl, m.rights, m.license].flat().filter(Boolean).join(' ');
    if (CC.test(lic)) return { authorized: true, level: 'open-license', reason: `Item declares an open license: ${lic.slice(0, 120)}` };
    return { authorized: false, needsConfirmation: true, reason: 'This Internet Archive item does not declare an open license. Confirm that you own it or are licensed to use it.' };
  },
  async resolveStream(ctx, ep) { return { kind: 'http', url: `https://archive.org/download/${this.itemId(ctx.url)}/${ep.ref.split('/').map(encodeURIComponent).join('/')}` }; },
};

// ---------------------------------------------------------------- direct media URL (mp4 / m3u8)
async function checkPlainMedia(url) {
  if (hasTokenParams(url)) throw new ApiError(422, 'NOT_AUTHORIZED', 'This media URL carries signing/token parameters (access-protected). Protected URLs are never imported — put the file into your inbox folder instead.');
  if (/\.m3u8(\?|$)/i.test(url)) {
    const body = (await safeFetch(url, { maxBytes: 2 * 1024 * 1024 })).body.toString('utf8');
    if (/#EXT-X-(SESSION-)?KEY:(?!.*METHOD=NONE)/i.test(body)) throw new ApiError(422, 'NOT_AUTHORIZED', 'The stream is encrypted (EXT-X-KEY / DRM). Encrypted streams are never imported.');
  }
}
export const directAdapter = {
  id: 'direct', name: 'Direct media URL',
  canHandle: (url) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) && STREAM_EXT.test(u.pathname); } catch { return false; } },
  async fetchMetadata(ctx) { const n = decodeURIComponent(new URL(ctx.url).pathname.split('/').pop()); return { title: titleFromName(n), description: '', coverUrl: null, language: '', tags: [], year: null, sourceId: `url:${ctx.url}` }; },
  async listEpisodes(ctx) { return [{ number: 1, season: 1, title: 'Episode 1', ref: ctx.url }]; },
  async validateAuthorization(ctx) {
    const host = new URL(ctx.url).hostname;
    if (isBlockedHost(host)) return { authorized: false, reason: 'Host serves content from commercial short-drama apps.' };
    await checkPlainMedia(ctx.url).catch((e) => { throw e; });
    if (/(^|\.)(blender\.org|wikimedia\.org)$/i.test(host)) return { authorized: true, level: 'open-license', reason: 'Blender Foundation open movies / Wikimedia Commons are freely licensed.' };
    return { authorized: false, needsConfirmation: true, reason: 'Direct media URL: confirm that you own this video or are licensed to use it.' };
  },
  async resolveStream(ctx, ep) { return { kind: /\.m3u8/i.test(ep.ref) ? 'hls' : 'http', url: ep.ref }; },
};

// ---------------------------------------------------------------- generic page (plain, unprotected media only)
const meta = (html, prop) => (html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']`, 'i')) || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`, 'i')) || [])[1];
const decode = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

function jsonLd(html) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { const j = JSON.parse(m[1]); const stack = [j]; while (stack.length) { const n = stack.pop(); if (Array.isArray(n)) stack.push(...n); else if (n && typeof n === 'object') { out.push(n); stack.push(...Object.values(n).filter((v) => v && typeof v === 'object')); } } } catch { /* ignore */ }
  }
  return out;
}
const typeOf = (n, t) => [n['@type']].flat().some((x) => String(x).toLowerCase() === t.toLowerCase());

async function loadPage(ctx, url = ctx.url) {
  ctx._pages ||= new Map();
  if (ctx._pages.has(url)) return ctx._pages.get(url);
  if (!(await robotsAllows(url))) throw new ApiError(422, 'NOT_AUTHORIZED', 'The site\'s robots.txt disallows automated access to this page.');
  const { res, body } = await safeFetch(url, { maxBytes: 3 * 1024 * 1024, headers: { accept: 'text/html,application/xhtml+xml' } });
  const html = body.toString('utf8');
  if ([401, 403, 429, 451, 503].includes(res.status) || res.headers.get('cf-mitigated') || /cf-chl|Just a moment\.\.\.|Attention Required! \| Cloudflare/i.test(html))
    throw new ApiError(422, 'NOT_AUTHORIZED', `The page refused automated access (HTTP ${res.status}, anti-bot/login wall). Access restrictions are never bypassed.`);
  const page = { url, html, ld: jsonLd(html) };
  ctx._pages.set(url, page);
  return page;
}

function mediaFromPage(page) {
  const found = [];
  const add = (u) => { if (!u) return; try { const abs = new URL(decode(u), page.url).toString(); if (!found.includes(abs)) found.push(abs); } catch { /* ignore */ } };
  for (const n of page.ld) if (typeOf(n, 'VideoObject')) add(n.contentUrl);
  add(meta(page.html, 'og:video:secure_url') || meta(page.html, 'og:video'));
  for (const m of page.html.matchAll(/<(?:video|source)[^>]+src=["']([^"']+)["']/gi)) add(m[1]);
  for (const m of page.html.matchAll(/<a[^>]+href=["']([^"']+\.(?:mp4|m4v|webm|m3u8)(?:\?[^"']*)?)["']/gi)) add(m[1]);
  return found;
}

export const genericAdapter = {
  id: 'generic-page', name: 'Generic page (plain unprotected media only)',
  canHandle: (url) => { try { return /^https?:$/.test(new URL(url).protocol); } catch { return false; } },
  async fetchMetadata(ctx) {
    const { html, ld, url } = await loadPage(ctx);
    const series = ld.find((n) => typeOf(n, 'TVSeries') || typeOf(n, 'VideoObject') || typeOf(n, 'CreativeWorkSeries'));
    const img = (series && (Array.isArray(series.image) ? series.image[0] : series.image?.url || series.image || series.thumbnailUrl)) || meta(html, 'og:image');
    return { title: decode(series?.name || meta(html, 'og:title') || (html.match(/<title>([^<]*)/i) || [])[1] || new URL(url).hostname),
      description: decode(series?.description || meta(html, 'og:description') || ''), coverUrl: img ? new URL(decode(img), url).toString() : null,
      language: (html.match(/<html[^>]+lang=["']([^"']+)/i) || [])[1] || '', tags: [].concat(series?.genre || []).slice(0, 8),
      year: Number(String(series?.datePublished || series?.dateCreated || '').slice(0, 4)) || null, sourceId: `page:${new URL(url).origin}${new URL(url).pathname}` };
  },
  async listEpisodes(ctx) {
    const page = await loadPage(ctx);
    const eps = [];
    const epNodes = page.ld.filter((n) => typeOf(n, 'Episode') || (typeOf(n, 'VideoObject') && n.episodeNumber));
    const seriesEpisodes = page.ld.filter((n) => n.episode).flatMap((n) => [].concat(n.episode));
    for (const n of [...epNodes, ...seriesEpisodes]) {
      const num = Number(n.episodeNumber) || null;
      let media = n.contentUrl; let refPage = n.url;
      if (!media && refPage) {
        const sub = await loadPage(ctx, new URL(refPage, page.url).toString()); media = mediaFromPage(sub)[0];
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (media) eps.push({ number: num, season: Number(n.partOfSeason?.seasonNumber) || 1, title: decode(n.name || `Episode ${num ?? eps.length + 1}`), ref: new URL(media, page.url).toString() });
    }
    if (!eps.length) mediaFromPage(page).forEach((u, i) => eps.push({ number: null, season: 1, title: `Episode ${i + 1}`, ref: u }));
    if (!eps.length) throw new ApiError(422, 'UNSUPPORTED_SOURCE', 'No plain, unprotected video file (mp4/m3u8 in <video>/<source>/JSON-LD) was found on this page. Streams hidden behind players, blob: URLs, tokens or DRM are not supported.');
    let n = 0; // order: season, explicit number, then appearance
    const ordered = eps.map((e, i) => ({ ...e, _i: i })).sort((a, b) => a.season - b.season || (a.number ?? 1e9) - (b.number ?? 1e9) || a._i - b._i);
    return ordered.map((e) => ({ number: e.number ?? ++n, season: e.season, title: e.title, ref: e.ref }));
  },
  async validateAuthorization(ctx) {
    const host = new URL(ctx.url).hostname;
    if (isBlockedHost(host)) return { authorized: false, reason: 'This host serves content ripped from commercial short-drama apps without a license. It cannot be imported.' };
    const page = await loadPage(ctx);
    for (const u of mediaFromPage(page)) { if (u.startsWith('blob:')) return { authorized: false, reason: 'Page uses blob/MSE playback (protected).' }; await checkPlainMedia(u); }
    const declared = [meta(page.html, 'license'), ...[...page.html.matchAll(/<link[^>]+rel=["']license["'][^>]*href=["']([^"']+)/gi)].map((m) => m[1]), ...page.ld.map((n) => n.license)].flat().filter(Boolean).join(' ');
    if (CC.test(declared)) return { authorized: true, level: 'page-declared-license', reason: `Page declares an open license: ${decode(declared).slice(0, 120)}` };
    return { authorized: false, needsConfirmation: true, reason: 'The page exposes plain media but declares no license. Confirm that you own it or are licensed to use it.' };
  },
  async resolveStream(ctx, ep) { await checkPlainMedia(ep.ref); return { kind: /\.m3u8/i.test(ep.ref) ? 'hls' : 'http', url: ep.ref }; },
};

export const ADAPTERS = [folderAdapter, archiveAdapter, directAdapter, genericAdapter];

export function pickAdapter(url) {
  const a = ADAPTERS.find((x) => x.canHandle(url));
  if (!a) throw new ApiError(422, 'UNSUPPORTED_SOURCE', 'This kind of URL is not supported.');
  return a;
}

/** Authorization gate. Returns {level, reason} or throws 422 NOT_AUTHORIZED / NEEDS_RIGHTS_CONFIRMATION. */
export async function authorize(adapter, ctx) {
  const a = await adapter.validateAuthorization(ctx);
  if (a.authorized) return { level: a.level, reason: a.reason };
  if (a.needsConfirmation) {
    if (ctx.rightsConfirmed) return { level: 'user-confirmed', reason: `Confirmed by user${ctx.rightsNote ? `: ${ctx.rightsNote}` : ''}` };
    throw new ApiError(422, 'NEEDS_RIGHTS_CONFIRMATION', a.reason);
  }
  throw new ApiError(422, 'NOT_AUTHORIZED', a.reason || 'Not authorized.');
}
