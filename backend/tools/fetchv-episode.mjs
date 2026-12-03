import { chromium } from 'playwright';
import { mkdtemp, mkdir, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

const [pageAddress, mode] = process.argv.slice(2);
if (!process.env.FETCHV_EXTENSION || !process.env.FETCHV_DOWNLOAD_DIR) throw new Error('FetchV çalışma dizinleri gerekli.');
const extensionPath = resolve(process.env.FETCHV_EXTENSION);
if (!pageAddress || (mode && mode !== '--inspect')) {
  console.error('Kullanım: node fetchv-episode.mjs "https://video-sayfasi" [--inspect]');
  process.exit(1);
}
const target = new URL(pageAddress);
if (target.protocol !== 'https:' || target.username || target.password || target.port || target.search ||
    !((target.hostname === 'minidiziizle.com' && /^\/bolum\/[a-z0-9-]+-\d+-bolum\/?$/.test(target.pathname)) ||
      (target.hostname === 'shortizle.com' && /^\/watch\/[a-z0-9-]+\/1\/\d+\/?$/.test(target.pathname)))) {
  throw new Error('Desteklenen sitelerden birinin bölüm adresi gerekli.');
}
const manifest = JSON.parse(await readFile(join(extensionPath, 'manifest.json'), 'utf8'));
if (manifest.version !== '4.0.4') throw new Error('Bu araç FetchV 4.0.4 bekliyor.');

const profile = await mkdtemp(join(tmpdir(), 'fetchv-'));
const downloadFolder = resolve(process.env.FETCHV_DOWNLOAD_DIR);
await mkdir(join(profile, 'Default'), { recursive: true });
await writeFile(join(profile, 'Default', 'Preferences'), JSON.stringify({
  download: { default_directory: downloadFolder, prompt_for_download: false, directory_upgrade: true },
}));
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  chromiumSandbox: true,
  headless: process.env.FETCHV_HEADLESS === '1',
  args: [
    '--disable-extensions-except=' + extensionPath,
    '--load-extension=' + extensionPath,
    '--autoplay-policy=no-user-gesture-required',
  ],
  });
  await run();
} finally {
  try { await context?.close(); } finally { await rm(profile, { recursive: true, force: true }); }
}

async function run() {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionOrigin = 'chrome-extension://' + new URL(worker.url()).host;
  const control = context.pages()[0] ?? await context.newPage();
  const source = await context.newPage();
  await source.addInitScript(() => {
    window.addEventListener('encrypted', () => { window.eclipseEncryptedMedia = true; }, true);
  });
  let playbackStatus;
  const observedPlaylists = new Set();
  source.on('response', response => {
    const url = new URL(response.url());
    if (url.pathname === '/api/playback' || url.pathname.includes('/pool-playback/')) playbackStatus = response.status();
    if (response.ok() && /\.m3u8$/i.test(url.pathname)) observedPlaylists.add(url.href);
  });
  if (mode === '--inspect') {
    source.on('pageerror', error => console.error('Sayfa:', error.message));
    source.on('response', response => {
      const url = new URL(response.url());
      if (url.pathname === '/api/playback') console.error(response.status(), url.pathname);
      if (target.hostname === 'shortizle.com' && response.status() >= 400) {
        console.error(response.status(), url.hostname, response.request().resourceType());
      }
    });
  }
  const browserSession = await context.newCDPSession(source);
  await browserSession.send('Browser.setDownloadBehavior', { behavior: 'default' });
  const response = await source.goto(target.href, { waitUntil: 'domcontentloaded' });
  if (!response?.ok()) throw new Error('Sayfa HTTP hatası: ' + response?.status());
  if (new URL(source.url()).origin !== target.origin) throw new Error('Kaynak sayfa başka bir siteye yönlendirildi.');
  if (await source.getByText(/verify you are human|erişim engellendi/i).first().isVisible()) {
    throw new Error('Sayfa HTTP hatası: 403');
  }
  const lazyPlay = source.locator('button[data-mdz-oynat]').first();
  if (await lazyPlay.count()) {
    await source.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
    for (let attempt = 0; attempt < 4; attempt++) {
      if (await source.locator('video').count()) break;
      if (await source.getByText(/çok fazla istek gönderildi/i).first().isVisible()) {
        throw new Error('Site istek sınırı: birkaç dakika sonra tekrar deneyin.');
      }
      for (const selector of ['.mdz-tg__kapat', '.mdz-pwa__kapat', 'button[data-mr-kapat]']) {
        const close = source.locator(selector).first();
        if (await close.isVisible()) await close.click({ timeout: 1500 }).catch(() => {});
      }
      if (await lazyPlay.isVisible()) await lazyPlay.click({ timeout: 2500 }).catch(error => {
        if (process.env.FETCHV_DEBUG) console.error(error.message);
      });
      await delay(1100);
    }
  } else {
    const playButton = source.getByRole('button', { name: /^(oynat|play|lecture|reproducir|izle)$/i }).first();
    if (await playButton.isVisible()) await playButton.click({ timeout: 5000 }).catch(() => {});
  }
  await source.locator('video').first().waitFor({ state: 'attached', timeout: 12000 }).catch(async error => {
    if (await source.getByText(/çok fazla istek gönderildi/i).first().isVisible()) {
      throw new Error('Site istek sınırı: birkaç dakika sonra tekrar deneyin.');
    }
    if (mode === '--inspect') console.error(await source.locator('body').evaluate(body => ({
      title: document.title,
      matchingLines: body.innerText.split('\n').filter(line => /oynat|yüklen|hata|bekle|erişim|geçici|premium|reklam|kilit/i.test(line)).slice(0, 16),
      buttons: [...body.querySelectorAll('button')].filter(button => button.getClientRects().length)
        .slice(0, 14).map(button => button.getAttribute('aria-label') || button.textContent.trim()),
    })));
    if (process.env.FETCHV_DEBUG) console.error(await source.locator('.mdz-oynatici').first().innerText({ timeout: 1500 }).catch(() => ''));
    throw error;
  });
  await source.waitForFunction(() => {
    const video = document.querySelector('video');
    if (video?.paused) {
      video.muted = true;
      void video.play().catch(() => {});
    }
    return window.eclipseEncryptedMedia || (video?.currentSrc && Number.isFinite(video.duration) && video.duration > 0);
  }, null, { timeout: 25000 }).catch(async () => {
    const status = await source.locator('video').first().evaluate(video => ({
      source: Boolean(video.currentSrc), ready: video.readyState,
      error: video.error?.message, code: video.error?.code,
      buttons: Array.from(video.parentElement.parentElement.querySelectorAll('button'),
        button => button.getAttribute('aria-label') || button.title || button.textContent.trim()).slice(0, 18),
    }));
    throw new Error('Oynatıcı hazırlanamadı' + (playbackStatus ? ' (oynatma isteği HTTP ' + playbackStatus + ')' : '') + ': ' + JSON.stringify(status));
  });
  const player = await source.locator('video').first().evaluate(video => ({
    url: video.currentSrc, duration: video.duration, label: video.getAttribute('aria-label'),
    encrypted: Boolean(window.eclipseEncryptedMedia) || Boolean(video.mediaKeys),
  }));
  if (player.encrypted) throw new Error('DRM korumalı oynatma.');
  const loaded = new URL(source.url());
  if (loaded.origin !== target.origin || loaded.pathname.replace(/\/$/, '') !== target.pathname.replace(/\/$/, '')) {
    throw new Error('Oynatıcı aynı bölümün sayfasında kalmadı.');
  }
  const expectedEpisode = process.env.FETCHV_EXPECT_EPISODE;
  const episodePattern = expectedEpisode && new RegExp('(?:^|[\\s(])' + expectedEpisode + '\\. bölüm(?:\\b|\\s|$)', 'iu');
  const pageTitle = await source.title();
  if (episodePattern && ![player.label, pageTitle].some(label => label && episodePattern.test(label))) {
    throw new Error('Oynatıcı beklenen bölümü açmadı: ' + (player.label ?? 'etiket yok'));
  }
  const tab = await worker.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url === url), source.url());
  if (!tab?.id) throw new Error('FetchV için kaynak sekme bulunamadı.');

  await control.goto(extensionOrigin + '/panel.html');
  await control.evaluate(async () => {
    await chrome.runtime.sendMessage({ cmd: 'setup-offscreen' });
    const port = chrome.runtime.connect({ name: 'panel' });
    let nextId = 0;
    globalThis.fetchvRequest = (cmd, params) => new Promise((resolve, reject) => {
      const id = ++nextId;
      const onMessage = message => {
        if (message.type !== 'response' || message.id !== id) return;
        clearTimeout(timer);
        port.onMessage.removeListener(onMessage);
        resolve(message.result);
      };
      const timer = setTimeout(() => {
        port.onMessage.removeListener(onMessage);
        reject(new Error('FetchV yanıt vermedi: ' + cmd));
      }, 10000);
      port.onMessage.addListener(onMessage);
      port.postMessage({ type: 'request', cmd, params, id });
    });
  });

  let selected;
  let matchingMethod;
  let inspected = false;
  for (let attempt = 0; attempt < 20 && !selected; attempt++) {
    const media = await control.evaluate(tabId => globalThis.fetchvRequest('media-load', { tabId }), tab.id);
    if (mode === '--inspect' && media?.length) {
      console.log(JSON.stringify({ player: { ...player, url: undefined }, sourceMatches: media.map(item => ({
        keys: Object.keys(item),
        duration: item.duration,
        type: item.type,
        levels: item.levels?.map(level => ({ resolution: level.resolution, height: level.height })),
        audioTracks: item.audios?.map(({ id, language, lang, name }) => ({ id, language, lang, name })),
        subtitleTracks: item.subtitles?.map(({ id, language, lang, name }) => ({ id, language, lang, name })),
        matches: JSON.stringify(item).includes(player.url),
        observedPlaylist: observedPlaylists.has(item.url),
      })) }, null, 2));
      inspected = true;
      break;
    }
    const exact = media?.filter(item => item.url === player.url) ?? [];
    const sameDuration = media?.filter(item => item.duration > 0 && Math.abs(item.duration - player.duration) < 1) ?? [];
    const matchedPlaylist = sameDuration.filter(item => observedPlaylists.has(item.url) &&
      Math.abs(item.duration - player.duration) < 0.015);
    const uniquePlaylist = new Set(matchedPlaylist.map(item => item.url)).size === 1 ? matchedPlaylist[0] : undefined;
    selected = exact[0] || uniquePlaylist ||
      (process.env.FETCHV_REQUIRE_SOURCE !== '1' && sameDuration.length === 1 ? sameDuration[0] : undefined);
    matchingMethod = exact.length ? 'player-url' : uniquePlaylist ? 'playlist-url-and-duration' : 'duration';
    if (!selected) await delay(500);
  }
  if (mode === '--inspect' && !inspected) throw new Error('FetchV video kaydı döndürmedi.');
  if (mode !== '--inspect') {
    if (!selected) throw new Error('Aktif videoyla güvenli biçimde eşleşen bir FetchV kaydı bulunamadı.');
    const level = selected.levels?.find(item => item.id === selected.activeLevel) ?? selected.levels?.[0];
    const audio = selected.audios?.find(item => item.id === selected.activeAudio) ?? selected.audios?.[0];
    const subtitle = process.env.FETCHV_SUBTITLES === '1' ? (
      selected.subtitles?.find(item => item.id === selected.activeSubtitle) ??
      selected.subtitles?.find(item => /^(tr|tur)(?:-|$)|türkçe/i.test(item.language || item.lang || item.name || '')) ??
      selected.subtitles?.[0]
    ) : undefined;
    const accepted = await control.evaluate(params => globalThis.fetchvRequest('set-download-params', params), {
      tabId: tab.id, mediaId: selected.id, levelId: level?.id,
      audioId: audio?.id, subtitleId: subtitle?.id, toAudio: false, type: 'download',
    });
    if (!accepted) throw new Error('FetchV indirme görevini kabul etmedi.');

    const previousIds = await control.evaluate(async () => (await chrome.downloads.search({})).map(item => item.id));
    const task = await context.newPage();
    if (process.env.FETCHV_DEBUG) {
      task.on('console', message => {
        if (message.type() === 'error') console.error('Görev:', message.text().slice(0, 180));
      });
    }
    await task.goto('https://fetchv.net/task/download', { waitUntil: 'domcontentloaded' });
    if (process.env.FETCHV_DEBUG) {
      await delay(2000);
      console.error(await task.evaluate(() => ({
        url: location.href, app: Boolean(document.getElementById('app')),
        status: document.querySelector('fv-extension-ui')?.shadowRoot?.textContent?.trim().slice(-650),
      })));
    }
    const deadline = Date.now() + (process.env.FETCHV_REQUIRE_SOURCE === '1' ? 65000 : 120000);
    let item;
    let caption;
    let captionDeadline;
    let lastSaveClick = 0;
    let saveAttempts = 0;
    while (Date.now() < deadline) {
      if (new URL(task.url()).hostname !== 'fetchv.net') {
        throw new Error('FetchV görev sekmesi başka bir siteye yönlendirildi.');
      }
      const recent = await control.evaluate(async ids => {
        const items = await chrome.downloads.search({ orderBy: ['-startTime'] });
        return items.filter(entry => !ids.includes(entry.id));
      }, previousIds);
      item = recent.find(entry => /\.mp4$/i.test(entry.filename || ''));
      caption = recent.find(entry => /\.vtt$/i.test(entry.filename || ''));
      if (item?.state === 'interrupted') throw new Error('İndirme kesildi: ' + item.error);
      if (item?.state === 'complete') {
        captionDeadline ??= Date.now() + 18000;
        if (!subtitle || caption?.state === 'complete' || Date.now() >= captionDeadline) break;
      }
      const save = task.getByRole('button', { name: /^(save file|dosyayı kaydet)$/i }).first();
      if (!item && saveAttempts < 3 && Date.now() - lastSaveClick >= 6000 &&
          await save.isVisible() && await save.isEnabled()) {
        await save.click();
        lastSaveClick = Date.now();
        saveAttempts++;
      }
      await delay(500);
    }
    if (item?.state !== 'complete') throw new Error('İndirme belirtilen sürede tamamlanmadı. Görev: ' + await task.title());
    const file = await stat(item.filename);
    if (!file.size) throw new Error('İndirilen dosya boş.');
    console.log(JSON.stringify({
      video: player.label || target.href, file: item.filename, bytes: file.size, duration: player.duration,
      subtitle: caption?.state === 'complete' ? caption.filename : undefined,
      subtitleLanguage: subtitle?.language,
      matchingMethod,
    }, null, 2));
  }
}

