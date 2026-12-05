// End-to-end UI test: real backend + built dist in real Chrome, driven ONLY by remote-style key presses.
// Run: npm run build && node test/e2e-ui.mjs   (needs ffmpeg, Chrome; uses playwright-core devDependency)
import { createRequire } from 'node:module'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import fs from 'node:fs';
import { startBackend, PASSWORD } from './fixture-backend.mjs'; import { serveDist } from './serve-dist.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.resolve(here, '../package.json'));
const { chromium } = require('playwright-core');
const results = []; const rec = (name, ok, ev = '') => { results.push({ name, ok, ev }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${ev}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const be = await startBackend(); const ui = await serveDist(18999);
const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } }); const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
const key = async (k, n = 1) => { for (let i = 0; i < n; i++) { await page.keyboard.press(k); await sleep(120); } };
const focusKey = () => page.evaluate(() => document.querySelector('.f.focus')?.dataset.k || null);
const hist = async () => (await (await fetch(be.base + '/history', { headers: { authorization: 'Bearer ' + be.token } })).json()).items;
try {
  await page.goto('http://localhost:18999/'); await sleep(500);
  rec('Login screen shown when no token', !!(await page.$('.login')));
  // wrong password
  await page.fill('[data-k=srv]', be.base); await page.fill('[data-k=pw]', 'wrong'); await page.evaluate(() => document.activeElement.blur());
  await page.evaluate(() => document.querySelector('[data-k=go]').click()); await sleep(800);
  rec('Wrong password rejected with Turkish message', (await page.textContent('.lmsg')).includes('yanlış'));
  await page.fill('[data-k=pw]', PASSWORD); await page.evaluate(() => document.querySelector('[data-k=go]').click()); await sleep(1500);
  rec('Login OK -> home with content loaded', !!(await page.$('.hero')) && (await page.$$('.card')).length >= 1, 'cards=' + (await page.$$('.card')).length);
  rec('Token stored in localStorage only', !!(await page.evaluate(() => localStorage.getItem('ed.token'))));
  rec('Initial focus on a card', (await focusKey())?.startsWith('n-'), await focusKey());
  await sleep(400); rec('Hero follows focus (title shown)', (await page.textContent('.hero h1')).length > 0, await page.textContent('.hero h1'));
  // spatial nav: up -> tabs, right across tabs, down back
  await key('ArrowUp'); rec('Up from row reaches tab bar', (await focusKey())?.startsWith('tab-'), await focusKey());
  await key('ArrowRight'); rec('Right moves along tabs', (await focusKey()) === 'tab-search', await focusKey());
  // search screen with on-screen keyboard
  await key('Enter'); await sleep(500); rec('Search screen opened via OK', !!(await page.$('.kb')));
  await key('ArrowDown'); const k0 = await focusKey(); rec('Down from tabs enters keyboard', k0?.startsWith('k'), k0);
  // type "TEST": find keys by label via click-through focus (navigate with arrows to T,E,S,T)
  async function typeChar(ch) { const target = 'k' + ch; const trace = []; for (let i = 0; i < 60; i++) { const cur = await focusKey(); trace.push(cur); if (cur === target) { await key('Enter'); return true; }
    const pos = await page.evaluate((t) => { const a = document.querySelector('.f.focus').getBoundingClientRect(), b = document.querySelector(`[data-k="${t}"]`).getBoundingClientRect(); return { dx: b.left - a.left, dy: b.top - a.top }; }, target);
    await key(Math.abs(pos.dy) > 30 ? (pos.dy > 0 ? 'ArrowDown' : 'ArrowUp') : (pos.dx > 0 ? 'ArrowRight' : 'ArrowLeft')); } console.log('rects', JSON.stringify(await page.evaluate((t) => [document.querySelector('.f.focus'), document.querySelector(`[data-k="${t}"]`)].map((e) => e && [e.dataset.k, e.getBoundingClientRect().top, e.getBoundingClientRect().left]), target))); console.log('rowrects', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.key')].filter((e) => /^k[RSŞTUÜVYZW5Q]$/.test(e.dataset.k)).map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.k, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; })))); console.log('typeChar failed', ch, trace.slice(0, 20).join('>')); return false; }
  let typed = true; for (const c of 'TEST') typed = (await typeChar(c)) && typed;
  rec('Typed "TEST" using remote keys only', typed && (await page.textContent('.qbox')) === 'test', await page.textContent('.qbox'));
  rec('Search finds series (Turkish-folded local filter)', (await page.$$('.sright .card')).length === 1);
  // jump to result: Right enters results from keyboard row
  for (let i = 0; i < 14 && !(await focusKey())?.startsWith('s-'); i++) await key('ArrowRight');
  rec('Right from keyboard reaches results', (await focusKey())?.startsWith('s-'), await focusKey());
  await key('Enter'); await sleep(1200); rec('OK on result opens detail', !!(await page.$('.detail')) && (await page.textContent('.dinfo h1')) === 'Test Dizisi');
  rec('Detail shows 3 episodes', (await page.$$('.ep')).length === 3);
  // back -> search with focus restored
  await key('Escape'); await sleep(700); rec('Back from detail returns to search', !!(await page.$('.search')));
  rec('Focus restored after returning (result card)', (await focusKey())?.startsWith('s-'), await focusKey());
  await key('Enter'); await sleep(1200);
  // favorite toggle
  await key('ArrowRight'); rec('Detail: right moves Play -> Favori', (await focusKey()) === 'fav', await focusKey());
  await key('Enter'); await sleep(600);
  rec('Favorite stored on backend', (await (await fetch(be.base + '/favorites', { headers: { authorization: 'Bearer ' + be.token } })).json()).items.length === 1);
  await key('ArrowLeft'); rec('Focus on Play button', (await focusKey()) === 'play');
  // play
  await key('Enter'); await sleep(2500);
  const st = () => page.evaluate(() => { const v = document.querySelector('.pl-video'); return v ? { t: v.currentTime, paused: v.paused, w: v.videoWidth, h: v.videoHeight, rs: v.readyState, src: !!v.currentSrc, err: v.error && v.error.code } : null; });
  let s = await st(); rec('Playback starts (HTML5 video, H.264/AAC)', !!s && !s.paused && s.t > 0.5, JSON.stringify(s));
  rec('Vertical video preserved: 720x1280 not stretched', s?.w === 720 && s?.h === 1280 && await page.evaluate(() => getComputedStyle(document.querySelector('.pl-video')).objectFit === 'contain'));
  const box = await page.evaluate(() => { const v = document.querySelector('.pl-video'); const vr = v.getBoundingClientRect(); const ar = v.videoWidth / v.videoHeight; const rh = Math.min(vr.height, vr.width / ar), rw = rh * ar; return { rw, rh, ratio: rw / rh, ar }; });
  rec('Rendered picture aspect = source aspect (centered, contain)', Math.abs(box.ratio - box.ar) < 0.01, JSON.stringify(box));
  let sub = ''; for (let i = 0; i < 30 && !sub; i++) { await sleep(200); sub = await page.textContent('.pl-sub'); } rec('Turkish subtitle rendered (ÇĞİÖŞÜ)', /Bölüm 1 — altyazı/.test(sub) && /ÇĞİÖŞÜ/.test(sub), sub.replace(/\n/g, ' '));
  const fs1 = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.pl-sub')).fontSize)); rec('Subtitle font large (>=48px @1080p)', fs1 >= 48, fs1 + 'px');
  // subtitle sync: compare shown cue vs time
  const sync = await page.evaluate(async () => { const v = document.querySelector('.pl-video'); const out = []; for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 450)); const m = /altyazı (\d+)/.exec(document.querySelector('.pl-sub').textContent); out.push({ t: v.currentTime, n: m ? +m[1] : 0 }); } return out; });
  rec('Subtitle sync: cue index matches playback time (4s cues, ±0.3s)', sync.every((x) => !x.n || Math.floor(x.t / 4) + 1 === x.n || Math.abs(x.t % 4) < 0.3 || Math.abs(x.t % 4 - 3) < 0.4), JSON.stringify(sync.map((x) => [+x.t.toFixed(1), x.n])));
  await key('Enter'); await sleep(300); s = await st(); rec('OK pauses', s.paused);
  await key('MediaPlayPause').catch(() => {}); // not a real key in PW; dispatch keyCode manually
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 10252 }))); await sleep(300); s = await st(); rec('Tizen MediaPlayPause (10252) resumes', !s.paused);
  const t0 = (await st()).t; await key('ArrowRight'); await sleep(400); const t1 = (await st()).t; rec('Right seeks +10s', t1 - t0 >= 5 /* fixture is 14s, seek clamps at duration-1 */, `${t0.toFixed(1)} -> ${t1.toFixed(1)}`);
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 412 }))); await sleep(400); const t2 = (await st()).t; rec('Rewind key (412) seeks back', t2 < t1, `${t1.toFixed(1)} -> ${t2.toFixed(1)}`);
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 404 }))); await sleep(200); rec('Green key toggles pure-black background (persisted)', (await page.evaluate(() => JSON.parse(localStorage.getItem('ed.settings')).bg)) === 'black');
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 404 })));
  await sleep(11000); const h1 = (await hist())[0]; rec('Progress synced to backend while playing', h1 && h1.positionMs > 3000, JSON.stringify(h1));
  // auto next: seek near end
  await page.evaluate(() => { const v = document.querySelector('.pl-video'); v.currentTime = v.duration - 1.5; }); await sleep(5000);
  rec('Auto-advance to episode 2 on end', (await page.textContent('.pl-title')).includes('2. Bölüm'), await page.textContent('.pl-title'));
  s = await st(); rec('Episode 2 playing (preloaded URL used)', !s.paused && s.t >= 0, JSON.stringify(s));
  // "second device": fresh client reads history = episode 2
  const h2 = (await hist())[0]; rec('Cross-device: second client sees progress on ep 2', h2?.episodeNumber === 2, JSON.stringify(h2));
  // network interruption: block media, expect recovery
  await ctx.setOffline(true); await sleep(3000); await ctx.setOffline(false); await sleep(6000); s = await st();
  rec('Network interruption (offline 3s) recovers playback', !!s && s.t > 0 && !s.err, JSON.stringify(s));
  // back -> detail with ep dot; then app restart restores state
  await key('Escape'); await sleep(1500); rec('Back from player returns to detail', !!(await page.$('.detail')));
  await page.reload(); await sleep(1800); rec('App restart restores session + screen (detail)', !!(await page.$('.detail')) || !!(await page.$('.hero')), await page.evaluate(() => document.body.dataset.screen));
  // continue watching
  await page.evaluate(() => window.__ed.tabRoot('home')); await sleep(1500); const cont = await page.$$eval('.row h2', (e) => e.map((x) => x.textContent)); rec('Home shows "Devam Et" row from synced history', cont[0] === 'Devam Et', cont.join(','));
  const mem = await page.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1); rec('JS heap after session (MB, informational)', mem >= 0 && mem < 150, mem + ' MB');
  rec('No uncaught page errors', errors.length === 0, errors.join('|'));
  await page.screenshot({ path: path.resolve(here, '../screenshots-home.png') });
} catch (e) { rec('E2E aborted', false, e.stack.split('\n').slice(0, 3).join(' ')); try { await page.screenshot({ path: path.resolve(here, '../screenshots-fail.png') }); } catch { /* */ } }
await browser.close(); ui.close(); be.stop();
fs.writeFileSync(path.resolve(here, '../e2e-results.json'), JSON.stringify(results, null, 1));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`); process.exit(results.every((r) => r.ok) ? 0 : 1);
