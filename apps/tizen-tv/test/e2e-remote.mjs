// End-to-end: iPhone remote <-> Tizen TV app, over direct local links only.
//
//   real backend (fixture) + built dist in Chrome (the TV app)
//   + Samsung-style MSF relay on :8001 (test/fake-msf.mjs, as the TV would serve)
//   + the phone side = the iOS app's own Dart code (app/tool/tv_remote_cli.dart)
//
// Run: npm run build && node test/e2e-remote.mjs
// Env: ED_PHONE_APP = path to the Flutter app (default ../../../eclipse-drama/app next to this worktree)
import { createRequire } from 'node:module'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import fs from 'node:fs'; import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { startBackend, PASSWORD } from './fixture-backend.mjs'; import { serveDist } from './serve-dist.mjs'; import { startFakeMsf } from './fake-msf.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.resolve(here, '../package.json'));
const { chromium } = require('playwright-core');
const results = []; const rec = (name, ok, ev = '') => { results.push({ name, ok: !!ok, ev: String(ev).slice(0, 160) }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${String(ev).slice(0, 160)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- phone CLI (compiled once so it can be killed like a phone dropping off Wi-Fi)
const appDir = process.env.ED_PHONE_APP || path.resolve(here, '../../../../eclipse-drama/app');
const dart = process.env.DART || 'C:/Users/Bediz/dev/flutter/bin/dart.bat';
const cliExe = path.join(appDir, 'build', 'tv_remote_cli.exe');
if (!fs.existsSync(cliExe) || process.env.REBUILD_CLI) {
  const r = spawnSync(dart, ['compile', 'exe', 'tool/tv_remote_cli.dart', '-o', cliExe], { cwd: appDir, shell: true, encoding: 'utf8' });
  if (r.status !== 0) { console.error(r.stdout, r.stderr); process.exit(2); }
}
const tokens = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'edtv-')), 'tokens.json');
function phone(extra = []) {
  const p = spawn(cliExe, ['--ip', '127.0.0.1', '--port', '8001', '--tokens', tokens, '--device', 'e2e-iphone', ...extra]);
  const events = []; let buf = '';
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); try { events.push(JSON.parse(l)); } catch { /* */ } } });
  p.stderr.on('data', (d) => process.stderr.write('[phone] ' + d));
  const api = {
    p, events,
    send: (line) => p.stdin.write(line + '\n'),
    async next(pred, ms = 15000, from = events.length) {
      for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(50)) { const e = events.slice(from).find(pred); if (e) return e; }
      return null;
    },
    async ask(line, pred, ms) { const from = events.length; api.send(line); return api.next(pred, ms, from); },
    lastState: () => [...events].reverse().find((e) => e.ev === 'state'),
  };
  return api;
}

const be = await startBackend(); const ui = await serveDist(18998);
let msf = await startFakeMsf({ port: 8001 });
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
const tv = () => page.evaluate(() => { const p = window.__ed.player; const v = p?.video;
  return { msf: window.__ed.msf.status, msfDetail: window.__ed.msf.detail, rev: window.__ed.rev.status, authed: window.__ed.remote.authedCount,
    ep: p?.episode?.episodeId || null, t: v?.currentTime ?? null, paused: v?.paused ?? null, rate: v?.playbackRate ?? null, vol: v?.volume ?? null, muted: v?.muted ?? null, src: v?.currentSrc || '' }; });
const waitTv = async (pred, ms = 10000) => { let s; for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(150)) { s = await tv(); if (pred(s)) return s; } return s; };
const auth = { authorization: 'Bearer ' + be.token };
let ph = null;
try {
  // TV app: log in with its own session
  await page.goto('http://localhost:18998/'); await sleep(500);
  await page.fill('[data-k=srv]', be.base); await page.fill('[data-k=pw]', PASSWORD); await page.evaluate(() => document.activeElement.blur());
  await page.evaluate(() => document.querySelector('[data-k=go]').click()); await page.waitForSelector('.hero', { timeout: 10000 });
  let s = await waitTv((x) => x.msf === 'ready');
  rec('TV app joins its Smart View (MSF) channel on 127.0.0.1:8001', s.msf === 'ready', s.msfDetail);

  const cat = (await (await fetch(be.base + '/catalog', { headers: auth })).json()).items; const dramaId = cat[0].dramaId;
  const eps = (await (await fetch(`${be.base}/dramas/${dramaId}`, { headers: auth })).json()).drama.episodes;

  ph = phone(); await ph.next((e) => e.ev === 'ready');
  let e = await ph.ask('connect', (x) => x.ev === 'welcome' || x.ev === 'fail');
  rec('Phone reaches the TV app over the MSF channel (welcome)', e?.ev === 'welcome' && e.paired === false, JSON.stringify(e));
  e = await ph.ask('auth', (x) => x.ev === 'auth' || x.ev === 'fail');
  rec('Unpaired phone cannot authenticate', e?.ev === 'auth' && e.ok === false, JSON.stringify(e));
  e = await ph.ask(`cmd play {"dramaId":"${dramaId}","episodeId":"${eps[0].episodeId}"}`, (x) => x.ev === 'sent');
  // TvSession.command() refuses locally when not authed; send a raw frame through the relay as an attacker would:
  const ws = new WebSocket('ws://127.0.0.1:8001/api/v2/channels/com.eclipsemuhendislik.drama.remote?name=evil');
  await new Promise((r) => ws.addEventListener('open', r)); await sleep(200);
  ws.send(JSON.stringify({ method: 'ms.channel.emit', params: { event: 'ed', data: JSON.stringify({ t: 'cmd', a: 'play', dramaId, episodeId: eps[0].episodeId }), to: 'host' } }));
  await sleep(1500); s = await tv();
  rec('Commands from an unpaired client are ignored by the TV', s.ep === null, JSON.stringify(s)); ws.close();

  e = await ph.ask('pair', (x) => x.ev === 'pairCode' || x.ev === 'fail');
  const shown = await page.evaluate(() => { const b = document.getElementById('pair-code'); return { show: b.classList.contains('show'), code: b.querySelector('.pc-c')?.dataset.code || '', text: b.textContent }; });
  rec('TV shows a 6-digit pairing code on screen', e?.ev === 'pairCode' && /^\d{6}$/.test(shown.code) && shown.show, shown.text);
  const wrong = shown.code === '000000' ? '111111' : '000000';
  e = await ph.ask('code ' + wrong, (x) => x.ev === 'fail' || x.ev === 'paired');
  rec('Wrong code rejected (attempts counted)', e?.ev === 'fail' && e.code === 'code' && e.attemptsLeft === 4, JSON.stringify(e));
  e = await ph.ask('code ' + shown.code, (x) => x.ev === 'paired' || x.ev === 'fail');
  rec('Correct code pairs and authenticates the phone', e?.ev === 'paired' && e.authed === true, JSON.stringify(e));
  rec('Pairing code hidden on the TV after pairing', !(await page.evaluate(() => document.getElementById('pair-code').classList.contains('show'))));

  // Play on TV: phone sends only the episode id; the TV resolves + streams it from the backend itself
  e = await ph.ask(`play ${dramaId} ${eps[1].episodeId} 3000`, (x) => x.ev === 'playing' || x.ev === 'fail', 20000);
  s = await waitTv((x) => x.ep === eps[1].episodeId && x.t > 3 && !x.paused, 12000);
  rec('"Play on TV" starts the chosen episode on the TV at the given position', e?.ev === 'playing' && s.ep === eps[1].episodeId && s.t >= 3 && !s.paused, JSON.stringify(s));
  rec('TV streams directly from the Eclipse Drama server with its own session', s.src.startsWith(be.base), s.src);
  rec('Phone never relays media (only control frames went through the channel)', msf.log.every((x) => String(x.data).length < 2000), 'frames=' + msf.log.length);
  await sleep(2500); const st = ph.lastState();
  rec('TV reports episode, position and state back to the phone', st && st.episodeId === eps[1].episodeId && st.positionMs > 3000 && st.playing === true && st.durationMs > 0, JSON.stringify(st));

  ph.send('cmd toggle'); s = await waitTv((x) => x.paused === true);
  rec('Pause from phone', s.paused === true);
  e = await ph.next((x) => x.ev === 'state' && x.playing === false, 5000);
  rec('Paused state reported to phone', !!e);
  ph.send('cmd toggle'); s = await waitTv((x) => x.paused === false); rec('Play from phone', s.paused === false);
  let t0 = (await tv()).t; ph.send('cmd seekBy {"ms":5000}'); s = await waitTv((x) => x.t >= t0 + 4.5, 4000);
  rec('Seek forward +5 s from phone', s.t >= t0 + 4.5, `${t0.toFixed(2)} -> ${s.t.toFixed(2)}`);
  t0 = s.t; ph.send('cmd seekBy {"ms":-4000}'); s = await waitTv((x) => x.t <= t0 - 3, 4000);
  rec('Seek backward -4 s from phone', s.t <= t0 - 3, `${t0.toFixed(2)} -> ${s.t.toFixed(2)}`);
  ph.send('cmd seekTo {"ms":1000}'); s = await waitTv((x) => x.t < 2.5, 4000); rec('Seek to position from phone', s.t < 2.5, s.t);
  ph.send('cmd volume {"dir":-1}'); s = await waitTv((x) => Math.abs(x.vol - 0.9) < 0.01, 3000);
  e = await ph.next((x) => x.ev === 'state' && x.volume === 90, 4000);
  rec('Volume down from phone (player volume in a browser; TV volume via tvaudiocontrol on the TV)', Math.abs(s.vol - 0.9) < 0.01 && e?.volumeMode === 'video', `vol=${s.vol} state=${JSON.stringify(e)}`);
  ph.send('cmd volume {"dir":1}'); s = await waitTv((x) => x.vol > 0.99, 3000); rec('Volume up from phone', s.vol > 0.99, s.vol);
  ph.send('cmd mute'); s = await waitTv((x) => x.muted === true, 3000); rec('Mute from phone', s.muted === true);
  ph.send('cmd mute'); await waitTv((x) => x.muted === false, 3000);
  ph.send('cmd speed {"rate":1.5}'); s = await waitTv((x) => Math.abs(x.rate - 1.5) < 0.01, 3000);
  e = await ph.next((x) => x.ev === 'state' && Math.abs(x.rate - 1.5) < 0.01, 4000);
  rec('Playback speed ×1.5 from phone (applied + reported)', Math.abs(s.rate - 1.5) < 0.01 && !!e, s.rate);
  ph.send('cmd episode {"dir":1}'); s = await waitTv((x) => x.ep === eps[2].episodeId, 8000);
  rec('Next episode from phone', s.ep === eps[2].episodeId, s.ep);
  e = await ph.ask(`play ${dramaId} ${eps[0].episodeId} 0`, (x) => x.ev === 'playing' || x.ev === 'fail', 20000);
  s = await waitTv((x) => x.ep === eps[0].episodeId && !x.paused, 8000);
  rec('Episode selection from phone while playing', e?.ev === 'playing' && s.ep === eps[0].episodeId, s.ep);

  // Phone vanishes (killed = like locking / leaving Wi-Fi): TV keeps playing on its own
  ph.p.kill('SIGKILL'); await sleep(1500); const a = await tv(); await sleep(3000); const b = await tv();
  rec('TV keeps playing after the phone disconnects abruptly', !b.paused && b.t > a.t + 2 && b.ep === eps[0].episodeId && b.authed === 0, `${a.t.toFixed(1)} -> ${b.t.toFixed(1)}, authed=${b.authed}`);

  // Same phone comes back: token auth, no code
  ph = phone(); await ph.next((x) => x.ev === 'ready');
  e = await ph.ask('connect', (x) => x.ev === 'welcome' || x.ev === 'fail');
  const e2 = await ph.ask('auth', (x) => x.ev === 'auth' || x.ev === 'fail');
  rec('Paired phone reconnects with its token (no new code)', e?.paired === true && e2?.ok === true, JSON.stringify([e, e2]));
  ph.send('cmd pause'); s = await waitTv((x) => x.paused === true); rec('Control works after reconnect', s.paused === true);
  ph.send('quit'); await sleep(500);

  // Smart View unavailable -> reverse transport (TV dials the phone)
  await msf.close(); s = await waitTv((x) => x.msf === 'failed', 15000);
  rec('TV detects Smart View channel unavailable', s.msf === 'failed', s.msfDetail);
  await page.evaluate(() => localStorage.setItem('ed.remote.extraPhones', '127.0.0.1'));
  ph = phone(); await ph.next((x) => x.ev === 'ready');
  ph.send('reverse');
  e = await ph.next((x) => x.ev === 'welcome' || x.ev === 'fail', 20000);
  const e3 = await ph.ask('auth', (x) => x.ev === 'auth' || x.ev === 'fail');
  rec('Fallback: TV connects to the phone directly (reverse WebSocket) and the token still works', e?.ev === 'welcome' && /ters/.test(e.link) && e3?.ok === true, JSON.stringify([e, e3]));
  ph.send('cmd resume'); s = await waitTv((x) => x.paused === false); rec('Play over the fallback link', s.paused === false);
  e = await ph.ask(`play ${dramaId} ${eps[1].episodeId} 0`, (x) => x.ev === 'playing' || x.ev === 'fail', 20000);
  s = await waitTv((x) => x.ep === eps[1].episodeId && !x.paused, 8000); rec('Episode selection over the fallback link', s.ep === eps[1].episodeId);
  ph.p.kill('SIGKILL'); await sleep(1500); const c = await tv(); await sleep(2500); const d = await tv();
  rec('TV keeps playing after the fallback link drops', !d.paused && d.t > c.t + 1.5, `${c.t.toFixed(1)} -> ${d.t.toFixed(1)}`);
  rec('No uncaught page errors', errors.length === 0, errors.join(' | '));
} catch (err) { rec('E2E crashed', false, err?.stack || err); }
finally {
  try { ph?.p.kill('SIGKILL'); } catch { /* */ }
  await browser.close(); ui.close(); await msf.close().catch(() => {}); be.stop?.();
  const fail = results.filter((r) => !r.ok).length;
  fs.writeFileSync(path.join(here, '..', 'e2e-remote-results.json'), JSON.stringify({ date: new Date().toISOString(), pass: results.length - fail, fail, results }, null, 2));
  console.log(`\n${results.length - fail}/${results.length} PASS`); process.exit(fail ? 1 : 0);
}
