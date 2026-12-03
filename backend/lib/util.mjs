import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

export const now = () => new Date().toISOString();
export const rid = (p) => `${p}_${crypto.randomBytes(6).toString('hex')}`;
export const json = (v, d) => { try { return JSON.parse(v); } catch { return d; } };
export const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

const TRACKING = /^(utm_|fbclid|gclid|igshid|mc_|ref$|ref_)/i;

/** Normalizes a URL for duplicate detection (host lowercase, no www, no tracking params, sorted query, no fragment/trailing slash). */
export function normalizeUrl(raw) {
  let s = String(raw || '').trim();
  if (/^folder:/i.test(s)) return `folder:${s.slice(7).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()}`;
  let u;
  try { u = new URL(s); } catch { return s.toLowerCase(); }
  u.hash = '';
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b));
  u.search = '';
  for (const [k, v] of params) u.searchParams.append(k, v);
  let out = u.toString();
  if (out.endsWith('/') && u.pathname !== '/') out = out.slice(0, -1);
  return out.replace(/^http:\/\//, 'https://');
}

export function normalizeTitle(t) {
  return String(t || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function slugify(t) {
  return normalizeTitle(t).replace(/\s+/g, '-').slice(0, 60) || 'drama';
}

/** Natural sort: "ep2" < "ep10". */
export const naturalCompare = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Hosts that carry content ripped from commercial short-drama apps: refused outright.
const BLOCKED = [
  /(^|\.)dramadizilerim\d*\.com$/i, /(^|\.)dramabox\./i, /(^|\.)reelshort\./i, /(^|\.)shortmax\./i, /(^|\.)netshort\./i,
  /(^|\.)goodshort\./i, /(^|\.)flickreels\./i, /(^|\.)dramawave\./i, /(^|\.)flextv\./i, /(^|\.)stardusttv\./i, /(^|\.)moboreels\./i,
];
export const isBlockedHost = (host) => BLOCKED.some((re) => re.test(host));

/** Rejects loopback / link-local targets (SSRF guard). LAN ranges are allowed so a NAS works; set IMPORT_ALLOW_LOCAL=1 to allow loopback too. */
export async function assertFetchableHost(host) {
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!addrs.length) throw new ApiError(422, 'UNREACHABLE', `Cannot resolve host ${host}.`);
  for (const a of addrs) {
    const bad = /^127\./.test(a) || a === '::1' || /^169\.254\./.test(a) || /^fe80:/i.test(a) || a === '0.0.0.0';
    if (bad && process.env.IMPORT_ALLOW_LOCAL !== '1') throw new ApiError(422, 'BLOCKED_TARGET', 'Loopback/link-local targets are not allowed.');
  }
}

export const UA = 'EclipseDramaImporter/1.0 (+personal use; respects robots.txt)';

/** fetch with timeout, size cap, manual redirects (host re-validated), identifying User-Agent. */
export async function safeFetch(url, { timeoutMs = 20000, maxBytes = 5 * 1024 * 1024, headers = {}, asBuffer = true, validateTarget } = {}) {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    const u = new URL(current);
    await validateTarget?.(u);
    if (!/^https?:$/.test(u.protocol)) throw new ApiError(422, 'UNSUPPORTED_SOURCE', 'Only http(s) URLs are supported.');
    if (isBlockedHost(u.hostname)) throw new ApiError(422, 'NOT_AUTHORIZED', 'This host serves content from commercial short-drama apps without a license; it cannot be imported.');
    await assertFetchableHost(u.hostname);
    const res = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': UA, accept: '*/*', ...headers } });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) throw new ApiError(422, 'UNREACHABLE', 'Bad redirect.');
      current = new URL(loc, current).toString();
      continue;
    }
    if (!asBuffer) return { res, url: current };
    const chunks = []; let total = 0;
    for await (const c of res.body) { total += c.length; if (total > maxBytes) throw new ApiError(422, 'TOO_LARGE', 'Response too large.'); chunks.push(c); }
    return { res, url: current, body: Buffer.concat(chunks) };
  }
  throw new ApiError(422, 'UNREACHABLE', 'Too many redirects.');
}

const robotsCache = new Map();
/** Minimal robots.txt check for our UA / '*'. Returns true when fetching `url` is allowed. */
export async function robotsAllows(url) {
  const u = new URL(url);
  const key = u.origin;
  let rules = robotsCache.get(key);
  if (!rules) {
    rules = { disallow: [], allow: [] };
    try {
      const r = await safeFetch(`${u.origin}/robots.txt`, { timeoutMs: 8000, maxBytes: 512 * 1024 });
      if (r.res.status === 200) {
        let applies = false, seenAgent = false;
        for (const raw of r.body.toString('utf8').split(/\r?\n/)) {
          const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
          const [k, ...rest] = line.split(':'); const v = rest.join(':').trim(); const key2 = k.toLowerCase();
          if (key2 === 'user-agent') { if (!seenAgent) applies = false; seenAgent = true; if (v === '*' || /eclipse/i.test(v)) applies = true; }
          else { seenAgent = false; if (applies && v) { if (key2 === 'disallow') rules.disallow.push(v); if (key2 === 'allow') rules.allow.push(v); } }
        }
      }
    } catch { /* unreachable robots => treated as allow; page fetch itself will fail if blocked */ }
    robotsCache.set(key, rules);
  }
  const target = u.pathname + u.search;
  const match = (p) => new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\\\?/g, '\\?').replace(/\*/g, '.*').replace(/\$$/, '$')).test(target);
  const best = (list) => list.filter(match).reduce((m, p) => Math.max(m, p.length), -1);
  return best(rules.allow) >= best(rules.disallow);
}
