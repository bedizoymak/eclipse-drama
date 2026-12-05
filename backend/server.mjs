// Eclipse Drama backend — private, single-user, self-hosted. Zero npm dependencies (Node >= 22, ffmpeg on PATH).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ApiError, json, normalizeUrl, now, rid, sha } from './lib/util.mjs';
import { createImporter } from './lib/importer.mjs';
import { createSeriesWorker } from './lib/series-worker.mjs';
import { isSeriesURL } from './lib/series.mjs';
import { createLlm, llmConfig, describeConfig } from './lib/llm.mjs';
import { createSubPipeline } from './lib/subpipeline.mjs';
import { ADAPTERS } from './lib/adapters.mjs';
import { toolsAvailable, thumbnail, toVtt } from './lib/media.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const MEDIA_DIR = path.resolve(process.env.MEDIA_DIR || path.join(__dirname, 'media'));
process.env.MEDIA_DIR = MEDIA_DIR;
const INBOX_DIR = path.resolve(process.env.INBOX_DIR || path.join(MEDIA_DIR, 'inbox'));
process.env.INBOX_DIR = INBOX_DIR;
for (const d of [DATA_DIR, MEDIA_DIR, INBOX_DIR, path.join(MEDIA_DIR, 'library')]) fs.mkdirSync(d, { recursive: true });

// ---- secrets: env first, else generated once into data/secrets.json (never committed)
const secretsFile = path.join(DATA_DIR, 'secrets.json');
let stored = {}; try { stored = JSON.parse(fs.readFileSync(secretsFile, 'utf8')); } catch { /* first run */ }
function secret(name, gen) {
  if (process.env[name]) return process.env[name];
  if (!stored[name]) { stored[name] = gen(); fs.writeFileSync(secretsFile, JSON.stringify(stored, null, 2)); }
  return stored[name];
}
const ACCESS_PASSWORD = secret('ACCESS_PASSWORD', () => crypto.randomBytes(9).toString('base64url'));
const SIGN_SECRET = secret('SIGN_SECRET', () => crypto.randomBytes(32).toString('hex'));
const PORT = Number(process.env.PORT || 8080);
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const TOKEN_TTL_MS = 365 * 24 * 3600 * 1000;
const MEDIA_TTL_MS = 12 * 3600 * 1000;

// ---- database
const db = new DatabaseSync(path.join(DATA_DIR, 'library.db'));
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS dramas(id TEXT PRIMARY KEY,title TEXT NOT NULL,summary TEXT DEFAULT '',poster TEXT DEFAULT '',language TEXT DEFAULT '',
  tags TEXT DEFAULT '[]',year INTEGER,added_at TEXT,source_url TEXT,source_norm TEXT,source_id TEXT,rights_level TEXT,rights_note TEXT,
  published INTEGER DEFAULT 1,views INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS dramas_norm ON dramas(source_norm);
CREATE TABLE IF NOT EXISTS episodes(id TEXT PRIMARY KEY,drama_id TEXT NOT NULL,num INTEGER NOT NULL,season INTEGER DEFAULT 1,title TEXT NOT NULL,
  video TEXT DEFAULT '',kind TEXT DEFAULT 'mp4',duration_sec INTEGER DEFAULT 0,thumb TEXT DEFAULT '',published INTEGER DEFAULT 1,source_ref TEXT,
  UNIQUE(drama_id,num));
CREATE TABLE IF NOT EXISTS favorites(drama_id TEXT PRIMARY KEY,created TEXT);
CREATE TABLE IF NOT EXISTS history(drama_id TEXT PRIMARY KEY,episode_id TEXT,position_ms INTEGER DEFAULT 0,updated TEXT);
CREATE TABLE IF NOT EXISTS import_jobs(id TEXT PRIMARY KEY,url TEXT,norm_url TEXT,status TEXT,done INTEGER DEFAULT 0,total INTEGER DEFAULT 0,title TEXT,cover_url TEXT,
  drama_id TEXT,error TEXT,adapter TEXT,rights_confirmed INTEGER DEFAULT 0,rights_note TEXT,on_duplicate TEXT,episodes TEXT DEFAULT '[]',created TEXT,updated TEXT);
`);

try { db.exec("ALTER TABLE episodes ADD COLUMN subtitles TEXT DEFAULT '[]'"); } catch { /* already migrated */ }
const seriesWorker = process.env.SERIES_WORKER_TOKEN ? createSeriesWorker(process.env.SERIES_WORKER_TOKEN) : null;
const importer = createImporter({ db, mediaDir: MEDIA_DIR, dataDir: DATA_DIR, seriesWorker });
const llm = createLlm({ db, config: llmConfig() });
const subPipe = createSubPipeline({ db, mediaDir: MEDIA_DIR, llm });

// ---- auth (single user): password -> HMAC-signed bearer token; media gets per-file signed URLs
const b64 = (s) => Buffer.from(s).toString('base64url');
const hmac = (s) => crypto.createHmac('sha256', SIGN_SECRET).update(s).digest('base64url');
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const issueToken = () => { const p = b64(JSON.stringify({ exp: Date.now() + TOKEN_TTL_MS, n: crypto.randomBytes(6).toString('hex') })); return `${p}.${hmac(p)}`; };
function tokenValid(tok) {
  const [p, sig] = String(tok || '').split('.');
  if (!p || !sig || !safeEq(sig, hmac(p))) return false;
  try { return JSON.parse(Buffer.from(p, 'base64url').toString()).exp > Date.now(); } catch { return false; }
}
const failures = new Map(); // ip -> {n, until}
function loginGuard(ip) { const f = failures.get(ip); if (f && f.n >= 8 && f.until > Date.now()) throw new ApiError(429, 'TOO_MANY_ATTEMPTS', 'Too many failed attempts. Try again later.'); }

function signMedia(rel) {
  const exp = Date.now() + MEDIA_TTL_MS;
  const sig = hmac(`${rel}|${exp}`);
  return { url: `${PUBLIC_BASE_URL}/media/${rel.split('/').map(encodeURIComponent).join('/')}?exp=${exp}&sig=${sig}`, exp };
}
const signedOrEmpty = (rel) => (rel ? signMedia(rel).url : '');

// ---- views
function dramaJson(d) {
  const c = db.prepare("SELECT COUNT(*) c, SUM(CASE WHEN video!='' THEN 1 ELSE 0 END) r FROM episodes WHERE drama_id=? AND published=1").get(d.id);
  const tags = json(d.tags, []);
  return { dramaId: d.id, title: d.title, summary: d.summary, posterUrl: signedOrEmpty(d.poster), episodeCount: c.c, readyEpisodeCount: c.r || 0, language: d.language || 'en-US',
    regions: [], tags, categorySelections: { genre: tags.map((t) => String(t).toLowerCase()) }, addedAt: d.added_at, year: d.year, rights: d.rights_level };
}
const episodeJson = (e) => ({ episodeId: e.id, episodeNumber: e.num, season: e.season, title: e.title, ready: e.video !== '', durationSec: e.duration_sec, thumbnailUrl: signedOrEmpty(e.thumb),
  subtitles: json(e.subtitles, []).map((t) => ({ lang: t.lang, label: t.label, url: signMedia(t.file).url })) });

// ---- routes
const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({ method, re: new RegExp(`^${pattern}$`), handler, ...opts });
const ok = (body, status = 200) => ({ status, body: { requestId: rid('req'), status: 'ok', ...body } });

route('GET', '/health', async () => ({ status: 200, body: { ok: true, ffmpeg: await toolsAvailable() } }), { open: true });

route('POST', '/auth/login', (req, ctx) => {
  const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '?'; // behind Cloudflare Tunnel all peers share one socket IP
  loginGuard(ip);
  const good = safeEq(sha(String(ctx.body.password || '')), sha(ACCESS_PASSWORD));
  if (!good) {
    const f = failures.get(ip) || { n: 0, until: 0 }; f.n += 1; f.until = Date.now() + 15 * 60 * 1000; failures.set(ip, f);
    throw new ApiError(401, 'APP_AUTH_INVALID', 'Wrong password.');
  }
  failures.delete(ip);
  return ok({ token: issueToken() });
}, { open: true });

route('GET', '/config', () => ok({ config: { tenant: { id: 'eclipse', appKey: '', name: 'Eclipse Drama', brandName: 'Eclipse Drama', defaultLocale: 'en-US', supportedLocales: ['en-US', 'tr-TR'] },
  features: {}, app: { styleTemplate: 'coolshow', storeComplianceMode: 'app_store', authProviders: [], consumerPaymentProviders: [], externalPaymentsAllowed: false }, theme: { primaryColor: '#E50914' }, legal: {} },
  adapters: ADAPTERS.map((a) => ({ id: a.id, name: a.name })) }));

route('GET', '/catalog', (req, ctx) => {
  const q = (ctx.url.searchParams.get('q') || '').trim().toLowerCase();
  let rows = db.prepare('SELECT * FROM dramas WHERE published=1 ORDER BY added_at DESC, title').all();
  if (q) rows = rows.filter((d) => `${d.title} ${d.summary} ${d.tags}`.toLowerCase().includes(q));
  return ok({ items: rows.map(dramaJson) });
});

route('GET', '/dramas/([^/]+)', (req, ctx, id) => {
  const d = db.prepare('SELECT * FROM dramas WHERE id=? AND published=1').get(decodeURIComponent(id));
  if (!d) throw new ApiError(404, 'APP_DRAMA_NOT_AVAILABLE', 'Drama not available.');
  const eps = db.prepare('SELECT * FROM episodes WHERE drama_id=? AND published=1 ORDER BY season,num').all(d.id).map(episodeJson);
  return ok({ drama: { ...dramaJson(d), episodes: eps } });
});

route('PATCH', '/dramas/([^/]+)', (req, ctx, id) => {
  const b = ctx.body; const d = db.prepare('SELECT * FROM dramas WHERE id=?').get(id);
  if (!d) throw new ApiError(404, 'APP_NOT_FOUND', 'Not found.');
  db.prepare('UPDATE dramas SET title=?,summary=?,tags=?,language=?,published=? WHERE id=?').run(b.title ?? d.title, b.summary ?? d.summary, b.tags ? JSON.stringify(b.tags) : d.tags, b.language ?? d.language, b.published === undefined ? d.published : (b.published ? 1 : 0), id);
  return ok({});
});
route('POST', '/dramas/([^/]+)/cover', async (req, ctx, id) => {
  if (!/^[a-z0-9-]+$/i.test(id) || !db.prepare('SELECT 1 FROM dramas WHERE id=?').get(id)) throw new ApiError(404, 'APP_NOT_FOUND', 'Not found.');
  const tmp = path.join(MEDIA_DIR, 'src', `cover-${id}-${Date.now()}`); fs.mkdirSync(path.dirname(tmp), { recursive: true });
  await new Promise((resolve, reject) => { const w = fs.createWriteStream(tmp); req.pipe(w); w.on('finish', resolve); w.on('error', reject); req.on('error', reject); });
  const rel = `library/${id}/poster-${Date.now()}.jpg`;
  try { await thumbnail(tmp, path.join(MEDIA_DIR, rel), 0); } catch { throw new ApiError(400, 'APP_INVALID_REQUEST', 'Not a valid image.'); } finally { fs.rmSync(tmp, { force: true }); }
  db.prepare('UPDATE dramas SET poster=? WHERE id=?').run(rel, id);
  return ok({});
}, { raw: true });
// AI subtitle pipeline (Whisper -> LLM correction -> series memory -> LLM translation -> LLM review -> publish)
const dramaExists = (id) => { if (!/^[a-z0-9-]+$/i.test(id) || !db.prepare('SELECT 1 FROM dramas WHERE id=?').get(id)) throw new ApiError(404, 'APP_NOT_FOUND', 'Not found.'); };
route('GET', '/subtitle-ai/config', () => ok({ llm: describeConfig(llm.config), whisperModel: subPipe.config.whisperModel, windows: subPipe.config.windows, maxRecheck: subPipe.config.maxRecheck }));
route('POST', '/dramas/([^/]+)/subtitle-ai', (req, ctx, id) => {
  dramaExists(id); const b = ctx.body || {};
  const nums = Array.isArray(b.episodes) ? b.episodes.map(Number).filter(Number.isInteger) : null;
  const from = ['transcribe', 'correct', 'translate', 'review'].includes(b.from) ? b.from : null;
  const q = subPipe.enqueue(id, nums, { from, overwriteOk: b.overwriteOk === true, model: typeof b.model === 'string' ? b.model : null, priority: typeof b.priority === 'boolean' ? b.priority : null, manual: typeof b.manual === 'boolean' ? b.manual : null });
  return ok({ queued: [...q], busy: q.busy || [] });
});
route('GET', '/dramas/([^/]+)/subtitle-ai', (req, ctx, id) => { dramaExists(id); return ok({ episodes: subPipe.status(id), usage: llm.usageSummary(id, String(ctx.url.searchParams.get('since') || '')) }); });
route('GET', '/dramas/([^/]+)/episodes/([0-9]+)/subtitle-ai', (req, ctx, id, num) => { dramaExists(id); return ok({ segments: subPipe.segments(id, Number(num)), memory: subPipe.memory(id, Number(num)) }); });
route('POST', '/dramas/([^/]+)/episodes/([0-9]+)/subtitle-ai/import', (req, ctx, id, num) => {
  dramaExists(id); const b = ctx.body || {};
  try { return ok({ result: subPipe.importExternal(id, Number(num), { corrected: b.corrected, translated: b.translated, model: typeof b.model === 'string' ? b.model.slice(0, 80) : 'external' }) }); }
  catch (e) { throw new ApiError(409, 'APP_INVALID_REQUEST', e.message); }
});
route('POST', '/dramas/([^/]+)/episodes/([0-9]+)/subtitle-ai/approve', (req, ctx, id, num) => {
  dramaExists(id);
  try { return ok({ result: subPipe.approve(id, Number(num)) }); } catch (e) { throw new ApiError(409, 'APP_INVALID_REQUEST', e.message); }
});
// manual subtitle management per episode (panel)
const epRow = (dramaId, num) => { const e = /^[a-z0-9-]+$/i.test(dramaId) && db.prepare('SELECT * FROM episodes WHERE drama_id=? AND num=?').get(dramaId, Number(num)); if (!e) throw new ApiError(404, 'APP_NOT_FOUND', 'Episode not found.'); return e; };
route('POST', '/dramas/([^/]+)/episodes/([0-9]+)/subtitle', async (req, ctx, id, num) => {
  const e = epRow(id, num);
  const lang = (ctx.url.searchParams.get('lang') || 'tr').toLowerCase().replace(/[^a-z-]/g, '').slice(0, 8) || 'tr';
  const tmp = path.join(MEDIA_DIR, 'src', `sub-${id}-${Date.now()}`); fs.mkdirSync(path.dirname(tmp), { recursive: true });
  await new Promise((resolve, reject) => { const w = fs.createWriteStream(tmp); req.pipe(w); w.on('finish', resolve); w.on('error', reject); req.on('error', reject); });
  const rel = `library/${id}/e${String(e.num).padStart(3, '0')}.${lang}.vtt`;
  try { await toVtt(tmp, path.join(MEDIA_DIR, rel)); if (!fs.readFileSync(path.join(MEDIA_DIR, rel), 'utf8').includes('-->')) throw new Error('empty'); } catch { fs.rmSync(path.join(MEDIA_DIR, rel), { force: true }); throw new ApiError(400, 'APP_INVALID_REQUEST', 'Not a readable subtitle file (.vtt/.srt/.ass with text lines).'); } finally { fs.rmSync(tmp, { force: true }); }
  const subs = json(e.subtitles, []).filter((t) => t.lang !== lang).concat([{ lang, label: lang.toUpperCase(), file: rel }]);
  db.prepare('UPDATE episodes SET subtitles=? WHERE id=?').run(JSON.stringify(subs), e.id);
  return ok({ lang });
}, { raw: true });
route('DELETE', '/dramas/([^/]+)/episodes/([0-9]+)/subtitle/([a-z-]+)', (req, ctx, id, num, lang) => {
  const e = epRow(id, num); const subs = json(e.subtitles, []);
  for (const t of subs.filter((t) => t.lang === lang)) fs.rmSync(path.join(MEDIA_DIR, t.file), { force: true });
  db.prepare('UPDATE episodes SET subtitles=? WHERE id=?').run(JSON.stringify(subs.filter((t) => t.lang !== lang)), e.id);
  return ok({});
});
route('DELETE', '/dramas/([^/]+)', (req, ctx, id) => {
  db.prepare('DELETE FROM episodes WHERE drama_id=?').run(id); db.prepare('DELETE FROM dramas WHERE id=?').run(id);
  db.prepare('DELETE FROM favorites WHERE drama_id=?').run(id); db.prepare('DELETE FROM history WHERE drama_id=?').run(id);
  if (/^[a-z0-9-]+$/i.test(id)) fs.rmSync(path.join(MEDIA_DIR, 'library', id), { recursive: true, force: true });
  return ok({});
});

route('POST', '/play', (req, ctx) => {
  const e = db.prepare('SELECT * FROM episodes WHERE id=? AND drama_id=? AND published=1').get(ctx.body.episodeId, ctx.body.dramaId);
  if (!e) throw new ApiError(404, 'APP_NOT_FOUND', 'Episode not found.');
  if (!e.video) throw new ApiError(409, 'APP_EPISODE_NOT_READY', 'Episode is not ready.');
  db.prepare('UPDATE dramas SET views=views+1 WHERE id=?').run(e.drama_id);
  const s = signMedia(e.video);
  return ok({ status: 'authorized', grantId: rid('grant'), playback: { playerUrl: s.url, tokenExpiresAt: new Date(s.exp).toISOString(), kind: e.kind || 'mp4', manifestHost: 'eclipse' } });
});

route('GET', '/favorites', () => ok({ items: db.prepare('SELECT d.* FROM favorites f JOIN dramas d ON d.id=f.drama_id WHERE d.published=1 ORDER BY f.created DESC').all().map(dramaJson) }));
route('PUT', '/favorites/([^/]+)', (req, ctx, id) => {
  if (ctx.body.favorite === false) db.prepare('DELETE FROM favorites WHERE drama_id=?').run(id);
  else db.prepare('INSERT OR IGNORE INTO favorites VALUES(?,?)').run(id, now());
  return ok({ dramaId: id, favorite: ctx.body.favorite !== false });
});
route('GET', '/history', () => ok({ items: db.prepare(`SELECT h.*, d.title dtitle, e.title etitle, e.num enum FROM history h JOIN dramas d ON d.id=h.drama_id JOIN episodes e ON e.id=h.episode_id ORDER BY h.updated DESC LIMIT 50`).all()
  .map((h) => ({ dramaId: h.drama_id, dramaTitle: h.dtitle, episodeId: h.episode_id, episodeTitle: h.etitle, episodeNumber: h.enum, positionMs: h.position_ms, updatedAt: h.updated })) }));
route('PUT', '/history', (req, ctx) => {
  const b = ctx.body; if (!b.dramaId || !b.episodeId) throw new ApiError(400, 'APP_INVALID_REQUEST', 'dramaId and episodeId required.');
  db.prepare('INSERT INTO history VALUES(?,?,?,?) ON CONFLICT(drama_id) DO UPDATE SET episode_id=excluded.episode_id,position_ms=excluded.position_ms,updated=excluded.updated').run(b.dramaId, b.episodeId, Math.max(0, Number(b.positionMs) || 0), now());
  return ok({});
});

// ---- imports
if (seriesWorker) {
  route('POST', '/series-worker/claim', (req) => ok({ task: seriesWorker.claim(req) }), { open: true });
  route('POST', '/series-worker/([^/]+)/active', (req, ctx, id) => ok({ active: seriesWorker.isActive(req, id) }), { open: true });
  route('POST', '/series-worker/([^/]+)/video', async (req, ctx, id) => {
    await seriesWorker.receive(req, id);
    return ok({});
  }, { open: true, raw: true });
  route('POST', '/series-worker/([^/]+)/catalog', async (req, ctx, id) => {
    await seriesWorker.receiveCatalog(req, id);
    return ok({});
  }, { open: true, raw: true });
  route('POST', '/series-worker/([^/]+)/fail', (req, ctx, id) => {
    seriesWorker.fail(req, id, ctx.body.code);
    return ok({});
  }, { open: true });
}
route('POST', '/series-imports', async (req, ctx) => {
  const result = await importer.submitSeries({ url: ctx.body.url, rightsConfirmed: ctx.body.rightsConfirmed === true });
  return ok(result, 202);
});
route('POST', '/imports', async (req, ctx) => {
  if (isSeriesURL(ctx.body.url)) {
    const result = await importer.submitSeries({ url: ctx.body.url, rightsConfirmed: ctx.body.rightsConfirmed === true });
    return ok(result, 202);
  }
  const r = await importer.submit({ url: ctx.body.url, rightsConfirmed: ctx.body.rightsConfirmed === true, rightsNote: String(ctx.body.rightsNote || '').slice(0, 500), onDuplicate: ['skip', 'merge'].includes(ctx.body.onDuplicate) ? ctx.body.onDuplicate : null });
  return r.skipped ? ok({ skipped: true, dramaId: r.dramaId }) : ok({ job: r.job }, 202);
});
route('GET', '/imports', () => ok({ items: importer.list() }));
route('GET', '/imports/([^/]+)', (req, ctx, id) => { const j = importer.get(id); if (!j) throw new ApiError(404, 'APP_NOT_FOUND', 'Job not found.'); return ok({ job: j }); });
route('POST', '/imports/([^/]+)/retry', (req, ctx, id) => ok({ job: importer.retry(id) }));
route('DELETE', '/imports/([^/]+)', (req, ctx, id) => { importer.remove(id); return ok({}); });
route('POST', '/imports/([^/]+)/cancel', (req, ctx, id) => ok({ job: importer.cancel(id) }));

// ---- uploads into the inbox (then import `folder:<name>`)
route('GET', '/inbox', () => ok({ folders: fs.readdirSync(INBOX_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => ({ name: d.name, files: fs.readdirSync(path.join(INBOX_DIR, d.name)).length })) }));
route('POST', '/uploads/([^/]+)/([^/]+)', async (req, ctx, folder, file) => {
  const safe = (s) => decodeURIComponent(s).replace(/[\\/:*?"<>|\0]/g, '_').replace(/^\.+/, '_');
  const dir = path.join(INBOX_DIR, safe(folder)); fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, safe(file));
  await new Promise((resolve, reject) => { const w = fs.createWriteStream(dest); req.pipe(w); w.on('finish', resolve); w.on('error', reject); req.on('error', reject); });
  return ok({ saved: path.basename(dest), size: fs.statSync(dest).size });
}, { raw: true });

// ---- HTTP plumbing
const MIME = { '.vtt': 'text/vtt; charset=utf-8', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.html': 'text/html; charset=utf-8' };
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, range', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-expose-headers': 'content-range,accept-ranges,content-length' };

function serveFile(req, res, file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, CORS); return res.end(); }
  const size = fs.statSync(file).size; const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const m = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  if (m) {
    const start = m[1] ? Number(m[1]) : size - Number(m[2]); const end = m[1] && m[2] ? Number(m[2]) : size - 1;
    if (!(start >= 0 && start < size && end < size && start <= end)) { res.writeHead(416, { 'content-range': `bytes */${size}`, ...CORS }); return res.end(); }
    res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1, ...CORS });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': size, 'cache-control': 'private, max-age=3600', ...CORS });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  try {
    if (url.pathname.startsWith('/media/')) {
      const rel = decodeURIComponent(url.pathname.slice(7));
      const exp = url.searchParams.get('exp'), sig = url.searchParams.get('sig');
      if (!exp || !sig || Number(exp) < Date.now() || !safeEq(sig, hmac(`${rel}|${exp}`))) { res.writeHead(403, CORS); return res.end(); }
      const abs = path.resolve(MEDIA_DIR, rel);
      if (!abs.startsWith(path.join(MEDIA_DIR, 'library') + path.sep)) { res.writeHead(403, CORS); return res.end(); }
      return serveFile(req, res, abs);
    }
    if (url.pathname === '/admin' || url.pathname === '/admin/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(fs.readFileSync(path.join(__dirname, 'admin.html'))); }
    if (url.pathname === '/admin/uploader-core.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }); return res.end(fs.readFileSync(path.join(__dirname, 'uploader-core.js'))); }

    const route_ = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
    if (!route_) throw new ApiError(404, 'APP_NOT_FOUND', 'Route not found.');
    if (!route_.open && !tokenValid((req.headers.authorization || '').replace(/^Bearer /i, ''))) throw new ApiError(401, 'APP_UNAUTHORIZED', 'Login required.');
    let body = {};
    if (!route_.raw && (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH')) {
      const chunks = []; for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw) { try { body = JSON.parse(raw); } catch { throw new ApiError(400, 'APP_INVALID_REQUEST', 'Invalid JSON.'); } }
    }
    const out = await route_.handler(req, { url, body }, ...route_.re.exec(url.pathname).slice(1));
    res.writeHead(out.status, { 'content-type': 'application/json; charset=utf-8', ...CORS });
    res.end(JSON.stringify(out.body));
  } catch (e) {
    const status = e.status || 500; if (!e.status) console.error(e);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...CORS });
    res.end(JSON.stringify({ error: { code: e.code || 'APP_INTERNAL', message: e.status ? e.message : 'Internal error.', requestId: rid('req'), ...(e.extra || {}) } }));
  }
});

importer.resumeOnStartup();
subPipe.resumeOnStartup();
server.listen(PORT, () => {
  console.log(`Eclipse Drama backend on ${PUBLIC_BASE_URL}  (data: ${DATA_DIR}, media: ${MEDIA_DIR})`);
  if (!process.env.ACCESS_PASSWORD) console.log(`Access password is stored in ${secretsFile} (ACCESS_PASSWORD).`);
  toolsAvailable().then((okk) => { if (!okk) console.warn('WARNING: ffmpeg/ffprobe not found. Set FFMPEG_PATH / FFPROBE_PATH. Imports will fail.'); });
});
void normalizeUrl;
