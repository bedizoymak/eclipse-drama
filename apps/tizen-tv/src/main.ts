import { Api, normalizeServer } from './api';
import type { Drama, DramaDetail, HistoryItem, Settings } from './types';
import { h, img, toast, fold } from './dom';
import { K, registerTvKeys, exitApp } from './keys';
import { ls, loadSettings, saveSettings } from './store';
import { focusables, focused, move, setFocus } from './nav';
import { Player } from './player';
import { RemoteHost, type RemoteState } from './remote';
import { MsfTransport, ReverseTransport, tizenIp } from './transports';

const DEFAULT_SERVER = 'https://drama.eclipsemuhendislik.com';
const app = document.getElementById('app')!;
let api: Api | null = null;
let settings: Settings = loadSettings();
let player: Player | null = null;

type Route = { name: 'home' | 'search' | 'favorites' | 'settings' | 'detail' | 'login'; id?: string; focus?: string };
const stack: Route[] = [];
const TABS: [Route['name'], string][] = [['home', 'Ana Sayfa'], ['search', 'Ara'], ['favorites', 'Favoriler'], ['settings', 'Ayarlar']];
let catalogCache: Drama[] = [];

// ---------- data cache: screens re-open instantly instead of refetching everything on every navigation
const cache = new Map<string, { at: number; p: Promise<any> }>();
function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const c = cache.get(key); if (c && Date.now() - c.at < ttlMs) return c.p;
  const p = fn(); cache.set(key, { at: Date.now(), p }); p.catch(() => { if (cache.get(key)?.p === p) cache.delete(key); });
  return p;
}
const invalidate = (...keys: string[]) => keys.forEach((k) => cache.delete(k));
const MIN = 60000;
const getCatalog = () => cached('catalog', 10 * MIN, () => api!.catalog());
const getDrama = (id: string) => cached('drama:' + id, 10 * MIN, () => api!.drama(id));
const getHistory = () => cached('history', 2 * MIN, () => api!.history().catch(() => [] as HistoryItem[]));
const getFavorites = () => cached('favorites', 2 * MIN, () => api!.favorites().catch(() => [] as Drama[]));

// ---------- scaling: design at 1920x1080, scale to actual window (crisp on 4K)
function fit() { const s = Math.min(innerWidth / 1920, innerHeight / 1080); const st = document.getElementById('stage')!; st.style.transform = `scale(${s})`; }
addEventListener('resize', fit); fit();

// ---------- routing
function save() { ls.set('ed.route', JSON.stringify(stack.slice(-3).map((r) => ({ name: r.name, id: r.id })))); }
function go(r: Route, replace = false) {
  const cur = stack[stack.length - 1]; if (cur) cur.focus = focused()?.dataset.k;
  if (replace) stack.pop();
  stack.push(r); save(); render();
}
function back() {
  if (stack.length > 1 && stack[stack.length - 1].name !== 'home') { stack.pop(); save(); render(); }
  else if (stack.length && stack[stack.length - 1].name === 'home') exitApp();
  else exitApp();
}
const tabRoot = (name: Route['name']) => { stack.length = 0; stack.push({ name }); save(); render(); };

function focusInitial(r: Route) {
  const list = focusables(app);
  const el = (r.focus && list.find((e) => e.dataset.k === r.focus)) || list.find((e) => e.dataset.start !== undefined) || list.find((e) => !e.classList.contains('tab')) || list[0];
  setFocus(el || null);
}

let renderSeq = 0;
/** Builds the next screen off-DOM and swaps it in one step (no blank frame, no half-built screen). */
async function render() {
  const r = stack[stack.length - 1]; const seq = ++renderSeq;
  let view: HTMLElement;
  try {
    if (r.name === 'login') view = loginView();
    else if (r.name === 'home') view = await homeView();
    else if (r.name === 'search') view = await searchView();
    else if (r.name === 'favorites') view = await favView();
    else if (r.name === 'settings') view = settingsView();
    else view = await detailView(r.id!);
  } catch (e: any) {
    if (r.name === 'login') return;
    view = h('div', { class: 'err' }, h('h2', {}, 'Bağlantı sorunu'), h('p', {}, e?.message || 'Yüklenemedi'), h('button', { class: 'btn f', 'data-k': 'retry', onclick: () => { invalidate('catalog', 'drama:' + r.id); render(); } }, 'Tekrar dene'));
  }
  if (seq !== renderSeq) return; // a newer navigation already won
  app.replaceChildren(view); document.body.dataset.screen = r.name;
  focusInitial(r);
}

const tabs = (active: string) => h('nav', { class: 'tabs' }, h('img', { class: 'logo', src: './logo-wide.png', alt: 'Eclipse Drama' }),
  ...TABS.map(([n, t]) => h('button', { class: 'tab f' + (n === active ? ' active' : ''), 'data-k': 'tab-' + n, onclick: () => tabRoot(n) }, t)));

// ---------- cards
const card = (d: Drama, key: string, sub?: string, progress?: number) => h('button', { class: 'card f', 'data-k': key, 'data-drama': d.dramaId, onclick: () => go({ name: 'detail', id: d.dramaId }) },
  h('div', { class: 'poster' }, img(d.posterUrl), progress ? h('div', { class: 'prog' }, h('i', { style: `width:${progress}%` })) : null),
  h('div', { class: 'ctitle' }, d.title), sub ? h('div', { class: 'csub' }, sub) : null);

function rowScroll(track: HTMLElement) {
  track.addEventListener('tvfocus', (ev) => {
    const el = ev.target as HTMLElement; track.style.transform = `translateX(${-Math.max(0, el.offsetLeft - 96)}px)`;
  });
}

// ---------- home
async function homeView() {
  const [cat, hist, favs] = await Promise.all([getCatalog(), getHistory(), getFavorites()]);
  catalogCache = cat; const byId = new Map(cat.map((d) => [d.dramaId, d]));
  const hero = h('div', { class: 'hero' }, h('div', { class: 'hero-bg' }), h('div', { class: 'hero-shade' }), h('div', { class: 'hero-txt' }, h('h1', {}), h('p', {}), h('div', { class: 'hero-meta' })));
  const page = h('div', { class: 'page' }); const rows: [string, HTMLElement[]][] = [];
  const cont = hist.filter((x) => byId.has(x.dramaId)).map((x, i) => card(byId.get(x.dramaId)!, 'c-' + x.dramaId, `${x.episodeNumber}. Bölüm · devam et`, 100 * Math.min(1, x.positionMs / 90000) || 4));
  if (cont.length) rows.push(['Devam Et', cont]);
  rows.push(['Yeni Eklenenler', cat.slice(0, 20).map((d) => card(d, 'n-' + d.dramaId, `${d.readyEpisodeCount} bölüm`))]);
  if (favs.length) rows.push(['Favorilerim', favs.map((d) => card(d, 'f-' + d.dramaId))]);
  if (cat.length > 6) rows.push(['Tüm Diziler', [...cat].sort((x, y) => x.title.localeCompare(y.title, 'tr')).map((d) => card(d, 'a-' + d.dramaId))]);
  if (!cat.length) page.append(h('div', { class: 'empty' }, 'Henüz dizi yok. Yönetim panelinden ekleyin.'));
  for (const [title, cards] of rows) { const track = h('div', { class: 'track' }, ...cards); rowScroll(track); page.append(h('section', { class: 'row' }, h('h2', {}, title), h('div', { class: 'viewport' }, track))); }
  let t = 0, pre = 0, shown = '', lastRow: HTMLElement | null = null;
  const hTitle = hero.querySelector('h1') as HTMLElement, hSum = hero.querySelector('p') as HTMLElement, hMeta = hero.querySelector('.hero-meta') as HTMLElement, hBg = hero.querySelector('.hero-bg') as HTMLElement;
  page.addEventListener('tvfocus', (ev) => {
    const el = ev.target as HTMLElement; const sec = el.closest('.row') as HTMLElement | null;
    if (sec && sec !== lastRow) { lastRow = sec; page.style.transform = `translateY(${-Math.max(0, sec.offsetTop - 20)}px)`; }
    const d = byId.get(el.dataset.drama || ''); if (!d) return; clearTimeout(t); clearTimeout(pre);
    // Hero text/background update only once the user settles on a card (holding ◀▶ stays smooth).
    t = window.setTimeout(() => {
      if (shown === d.dramaId) return; shown = d.dramaId;
      hTitle.textContent = d.title; hSum.textContent = d.summary || '';
      hMeta.textContent = [`${d.readyEpisodeCount} bölüm`, ...(d.tags || []).slice(0, 3)].join('  ·  ');
      hBg.style.backgroundImage = d.posterUrl ? `url("${d.posterUrl}")` : '';
    }, 180);
    pre = window.setTimeout(() => { getDrama(d.dramaId).catch(() => {}); }, 600); // detail opens instantly
  });
  return h('div', { class: 'screen' }, hero, h('div', { class: 'pagewrap' }, page), tabs('home'));
}

// ---------- favorites
async function favView() {
  const favs = await getFavorites();
  return h('div', { class: 'screen plain' }, tabs('favorites'), h('h1', { class: 'ptitle' }, 'Favorilerim'),
    favs.length ? h('div', { class: 'grid' }, ...favs.map((d) => card(d, 'f-' + d.dramaId))) : h('div', { class: 'empty' }, 'Favori diziniz yok. Bir dizinin sayfasında “Favorilere ekle”yi seçin.'));
}

// ---------- search (on-screen Turkish keyboard: works with the remote only)
async function searchView() {
  catalogCache = await getCatalog();
  let q = ''; const box = h('div', { class: 'qbox' }, 'Dizi adı yazın…'); const res = h('div', { class: 'grid small' });
  const draw = () => {
    box.textContent = q || 'Dizi adı yazın…'; box.classList.toggle('ph', !q); res.replaceChildren();
    const fq = fold(q); const items = fq ? catalogCache.filter((d) => fold(d.title + ' ' + (d.tags || []).join(' ')).includes(fq)) : catalogCache.slice(0, 12);
    if (!items.length) res.append(h('div', { class: 'empty' }, 'Sonuç yok'));
    for (const d of items) res.append(card(d, 's-' + d.dramaId));
  };
  const rows = ['ABCÇDEFGĞH', 'IİJKLMNOÖP', 'RSŞTUÜVYZW', 'QX1234567890'];
  const kb = h('div', { class: 'kb' });
  for (const r of rows) kb.append(h('div', { class: 'kr' }, ...[...r].map((c) => h('button', { class: 'key f', 'data-k': 'k' + c, onclick: () => { q += c.toLocaleLowerCase('tr'); draw(); } }, c))));
  kb.append(h('div', { class: 'kr' }, h('button', { class: 'key wide f', 'data-k': 'ksp', onclick: () => { q += ' '; draw(); } }, 'Boşluk'),
    h('button', { class: 'key wide f', 'data-k': 'kbs', onclick: () => { q = q.slice(0, -1); draw(); } }, 'Sil ⌫'), h('button', { class: 'key wide f', 'data-k': 'kcl', onclick: () => { q = ''; draw(); } }, 'Temizle')));
  draw();
  return h('div', { class: 'screen plain search' }, tabs('search'), h('div', { class: 'sleft' }, box, kb), h('div', { class: 'sright' }, res));
}

// ---------- settings
function settingsView() {
  const set = (p: Partial<Settings>) => { settings = { ...settings, ...p }; saveSettings(settings); render(); };
  const item = (k: string, label: string, val: string, fn: () => void) => h('button', { class: 'srow f', 'data-k': k, onclick: fn }, h('span', {}, label), h('b', {}, val));
  const sz = { m: 'Orta', l: 'Büyük', xl: 'Çok büyük' };
  return h('div', { class: 'screen plain' }, tabs('settings'), h('h1', { class: 'ptitle' }, 'Ayarlar'), h('div', { class: 'slist' },
    item('s-bg', 'Video arka planı (dikey içerik)', settings.bg === 'blur' ? 'Bulanık' : 'Saf siyah (OLED)', () => set({ bg: settings.bg === 'blur' ? 'black' : 'blur' })),
    item('s-sub', 'Altyazı', settings.subs ? 'Açık' : 'Kapalı', () => set({ subs: !settings.subs })),
    item('s-size', 'Altyazı boyutu', sz[settings.subSize], () => set({ subSize: settings.subSize === 'm' ? 'l' : settings.subSize === 'l' ? 'xl' : 'm' })),
    item('s-next', 'Otomatik sonraki bölüm', settings.autoNext ? 'Açık' : 'Kapalı', () => set({ autoNext: !settings.autoNext })),
    h('div', { class: 'srow static' }, h('span', {}, 'Sunucu'), h('b', {}, api?.base || '')),
    h('div', { class: 'srow static' }, h('span', {}, 'Telefon kumandası'), h('b', { id: 'rm-status' }, remoteStatusText())),
    h('div', { class: 'srow static' }, h('span', {}, 'Bu TV\'nin IP adresi (telefonda elle giriş için)'), h('b', { id: 'rm-ip' }, tvIp || 'bilinmiyor')),
    item('s-sweep', 'Ağda telefon ara (Smart View yoksa)', rev.detail || 'Telefonda TV ekranını açın', () => { rev.sweep(); }),
    item('s-phones', 'Eşleşmiş telefonlar', remote.devices.length ? `${remote.devices.length} · tümünü kaldır` : 'Yok', () => {
      if (!remote.devices.length) return; remote.forgetAll(); toast('Eşleşmeler kaldırıldı'); render();
    }),
    item('s-out', 'Oturumu kapat', '', () => logout())));
}

// ---------- detail
async function detailView(id: string) {
  const a = api!; const [d, hist, favs] = await Promise.all([getDrama(id), getHistory(), getFavorites()]);
  const hi = hist.find((x) => x.dramaId === id); let isFav = favs.some((x) => x.dramaId === id);
  const ready = d.episodes.filter((e) => e.ready); const resumeEp = (hi && ready.find((e) => e.episodeId === hi.episodeId)) || ready[0];
  const favBtn = h('button', { class: 'btn ghost f', 'data-k': 'fav', onclick: async () => { isFav = !isFav; favBtn.textContent = isFav ? '★ Favorilerde' : '☆ Favorilere ekle'; try { await a.setFavorite(id, isFav); invalidate('favorites'); } catch { toast('Kaydedilemedi'); } } }, isFav ? '★ Favorilerde' : '☆ Favorilere ekle');
  // Episodes scroll like a home row (the focused one is always on screen).
  const epTrack = h('div', { class: 'track' }, ...d.episodes.map((e) => h('button', { class: 'ep f' + (e.ready ? '' : ' off'), 'data-k': 'e' + e.episodeNumber, onclick: () => e.ready ? play(d, e.episodeId, hi?.episodeId === e.episodeId ? hi.positionMs : 0) : toast('Bu bölüm henüz hazır değil') },
    h('div', { class: 'ethumb' }, img(e.thumbnailUrl || d.posterUrl), h('span', { class: 'enum' }, String(e.episodeNumber)), hi?.episodeId === e.episodeId ? h('i', { class: 'edot' }) : null),
    h('div', { class: 'etitle' }, e.title || `${e.episodeNumber}. Bölüm`))));
  rowScroll(epTrack);
  const eps = h('div', { class: 'eps' }, epTrack);
  const playBtn = h('button', { class: 'btn f', 'data-k': 'play', 'data-start': '', onclick: () => resumeEp ? play(d, resumeEp.episodeId, hi?.episodeId === resumeEp.episodeId ? hi.positionMs : 0) : toast('Hazır bölüm yok') },
    resumeEp ? (hi && hi.episodeId === resumeEp.episodeId ? `▶ ${resumeEp.episodeNumber}. Bölümden devam et` : '▶ İzle') : 'Hazır bölüm yok');
  return h('div', { class: 'screen detail' }, h('div', { class: 'hero-bg dim', style: d.posterUrl ? `background-image:url("${d.posterUrl}")` : '' }), h('div', { class: 'hero-shade' }),
    h('div', { class: 'dwrap' }, h('div', { class: 'dposter' }, img(d.posterUrl)), h('div', { class: 'dinfo' }, h('h1', {}, d.title),
      h('div', { class: 'hero-meta' }, [`${d.episodes.length} bölüm`, ...(d.tags || []).slice(0, 4)].join('  ·  ')), h('p', {}, d.summary || ''), h('div', { class: 'btns' }, playBtn, favBtn))), eps);
}

// ---------- playback
function play(d: DramaDetail, epId: string, positionMs: number) {
  const cur = stack[stack.length - 1]; cur.focus = focused()?.dataset.k;
  const p: Player = new Player({ api: api!, settings: () => settings, saveSettings: (s) => { settings = s; saveSettings(s); },
    close: () => { if (player === p) player = null; invalidate('history'); render(); remote.notify(true); } }, d, epId, positionMs);
  player = p; p.onChange = () => remote.notify(true);
  document.body.dataset.screen = 'player'; document.getElementById('stage')!.append(p.root);
}

// ---------- phone remote (direct local network; see remote.ts / transports.ts)
const tvAudio = (): any => { try { return (window as any).tizen?.tvaudiocontrol || null; } catch { return null; } };

function remoteState(): RemoteState {
  if (!api) return { screen: 'login' };
  let volume: number | null = null, muted = false, volumeMode: 'tv' | 'video' = 'video';
  const a = tvAudio();
  if (a) { try { volume = a.getVolume(); muted = a.isMute(); volumeMode = 'tv'; } catch { /* not permitted on this model */ } }
  if (!player) return { screen: 'idle', volume, muted, volumeMode };
  if (volumeMode === 'video') { volume = Math.round(player.video.volume * 100); muted = player.video.muted; }
  return { screen: 'player', ...player.snapshot(), volume, muted, volumeMode };
}

/** Starts an episode the phone picked, with the TV's own session and stream. */
async function playRemote(dramaId: string, episodeId: string, positionMs: number) {
  if (!api) throw new Error('tv_login');
  const d = await getDrama(dramaId); invalidate('history');
  const ep = d.episodes.find((e) => e.episodeId === episodeId);
  if (!ep) throw new Error('not_found'); if (!ep.ready) throw new Error('episode_not_ready');
  if (player) { const old = player; player = null; old.stopForSwitch(); }
  const top = stack[stack.length - 1];
  if (!(top && top.name === 'detail' && top.id === dramaId)) { stack.push({ name: 'detail', id: dramaId }); save(); }
  play(d, episodeId, positionMs);
  toast(`Telefondan: ${d.title} · ${ep.episodeNumber}. Bölüm`, 2500);
}

function remoteCommand(a: string, m: Record<string, unknown>): string | null {
  const p = player; const dir = Number(m.dir) > 0 ? 1 : -1;
  if (a === 'volume' || a === 'mute') {
    const au = tvAudio();
    if (au) { try { if (a === 'mute') au.setMute(!au.isMute()); else if (dir > 0) au.setVolumeUp(); else au.setVolumeDown(); return null; } catch { /* fall back to the player */ } }
    if (!p) return 'no_player';
    if (a === 'mute') p.video.muted = !p.video.muted; else p.video.volume = Math.max(0, Math.min(1, Math.round((p.video.volume + dir * 0.1) * 10) / 10));
    return null;
  }
  if (!p) return 'no_player';
  switch (a) {
    case 'toggle': p.togglePlay(); break;
    case 'pause': p.pause(); break;
    case 'resume': p.play(); break;
    case 'seekBy': p.seekByMs(Number(m.ms) || 0); break;
    case 'seekTo': p.seekToMs(Number(m.ms) || 0); break;
    case 'speed': p.setRate(Number(m.rate) || 1); break;
    case 'episode': p.step(dir); break;
    case 'stop': p.exit(); break;
    default: return 'unknown_command';
  }
  return null;
}

const codeBox = h('div', { class: 'pair-code', id: 'pair-code' }); let codeTimer = 0;
document.getElementById('stage')!.append(codeBox);
function showCode(name: string, code: string, expiresAt: number) {
  codeBox.replaceChildren(h('div', { class: 'pc-t' }, 'Telefon eşleştirme'), h('div', { class: 'pc-n' }, `${name} bağlanmak istiyor`),
    h('div', { class: 'pc-c', 'data-code': code }, `${code.slice(0, 3)} ${code.slice(3)}`), h('div', { class: 'pc-h' }, 'Bu kodu telefonda girin · 2 dakika geçerli'));
  codeBox.classList.add('show'); clearTimeout(codeTimer); codeTimer = window.setTimeout(hideCode, Math.max(0, expiresAt - Date.now()));
}
function hideCode() { codeBox.classList.remove('show'); clearTimeout(codeTimer); }

let tvIp: string | undefined;
const remote: RemoteHost = new RemoteHost({
  tvName: (): string => msf.tvName || 'Samsung TV', store: { get: ls.get, set: ls.set },
  ui: { showCode, hideCode, notice: (m) => toast(m, 2500) },
  player: { state: remoteState, play: playRemote, command: remoteCommand },
});
function remoteStatusText() {
  const n = remote.authedCount; const conn = n ? ` · ${n} telefon bağlı` : '';
  if (msf.status === 'ready') return `Hazır (Smart View ${msf.detail})${conn}`;
  if (msf.status === 'failed') return `Smart View yok · ters bağlantı ${rev.connected ? 'açık' : 'bekliyor'}${conn}`;
  return 'Başlatılıyor…' + conn;
}
function onRemoteStatus() {
  const s = document.getElementById('rm-status'); if (s) s.textContent = remoteStatusText();
  const ip = document.getElementById('rm-ip'); if (ip) ip.textContent = tvIp || 'bilinmiyor';
  const sw = document.querySelector('[data-k="s-sweep"] b'); if (sw) sw.textContent = rev.detail || '';
}
const msf: MsfTransport = new MsfTransport(remote, onRemoteStatus);
const rev = new ReverseTransport(remote, onRemoteStatus, {
  selfIp: () => tvIp, extra: () => (ls.get('ed.remote.extraPhones') || '').split(',').map((s) => s.trim()).filter(Boolean) });
(async () => { await msf.start(); tvIp = msf.tvIp || await tizenIp(); rev.start(); onRemoteStatus(); })();
setInterval(() => remote.notify(), 1000);

// ---------- login
function loginView() {
  const srv = h('input', { class: 'inp f', 'data-k': 'srv', type: 'url', value: ls.get('ed.server') || DEFAULT_SERVER, autocomplete: 'off' }) as HTMLInputElement;
  const pw = h('input', { class: 'inp f', 'data-k': 'pw', type: 'password', placeholder: 'Parola', autocomplete: 'off' }) as HTMLInputElement;
  const msg = h('div', { class: 'lmsg' });
  const submit = async () => {
    msg.textContent = 'Bağlanıyor…';
    try {
      const base = normalizeServer(srv.value); const tmp = new Api(base, '');
      const { token } = await tmp.login(pw.value);
      ls.set('ed.server', base); ls.set('ed.token', token); cache.clear(); api = new Api(base, token); wireApi(); pw.value = '';
      stack.length = 0; stack.push({ name: 'home' }); save(); render();
    } catch (e: any) { msg.textContent = e?.status === 401 ? 'Parola yanlış.' : e?.status === 429 ? 'Çok fazla deneme. Biraz bekleyin.' : (e?.message || 'Bağlanılamadı.'); }
  };
  return h('div', { class: 'screen login' }, h('div', { class: 'lbox' }, h('img', { class: 'lmark', src: './logo-wide.png', alt: 'Eclipse Drama' }),
    h('label', {}, 'Sunucu adresi'), srv, h('label', {}, 'Parola'), pw, h('button', { class: 'btn f', 'data-k': 'go', onclick: submit }, 'Giriş yap'), msg,
    h('div', { class: 'lhint' }, 'Bir alana OK ile girip ekran klavyesiyle yazın; yazmayı bitirince OK veya ▼ tuşuna basın.')));
}
function wireApi() { if (api) api.onUnauthorized = () => logout(true); }
function logout(expired = false) { ls.del('ed.token'); api = null; cache.clear(); stack.length = 0; stack.push({ name: 'login' }); render(); if (expired) toast('Oturum süresi doldu, yeniden giriş yapın'); }

// ---------- keys
addEventListener('keydown', (e) => {
  const code = e.keyCode;
  if (player) { if (player.key(code)) e.preventDefault(); return; }
  const ae = document.activeElement as HTMLInputElement | null; const typing = ae && ae.tagName === 'INPUT';
  if (typing) {
    if (code === K.ENTER || code === K.DOWN || code === K.UP) { ae!.blur(); if (code === K.ENTER) { e.preventDefault(); return; } } else if (code === K.BACK || code === K.ESC) { ae!.blur(); e.preventDefault(); return; } else return;
  }
  if (code === K.ENTER) { const f = focused(); if (f instanceof HTMLInputElement) { f.focus(); } else f?.click(); e.preventDefault(); return; }
  if (code === K.BACK || code === K.ESC || code === K.BACKSPACE) { back(); e.preventDefault(); return; }
  if (move(app, code)) e.preventDefault();
});
document.addEventListener('visibilitychange', () => { if (document.hidden && player) player.video.pause(); });

// ---------- boot (restore state)
registerTvKeys();
(async () => {
  const base = ls.get('ed.server'), token = ls.get('ed.token');
  if (base && token) {
    api = new Api(base, token); wireApi();
    try { const saved = JSON.parse(ls.get('ed.route') || '[]') as Route[]; stack.push(...(saved.length ? saved : [{ name: 'home' as const }])); } catch { stack.push({ name: 'home' }); }
    if (stack[0].name !== 'home' && !['search', 'favorites', 'settings'].includes(stack[0].name)) stack.unshift({ name: 'home' });
  } else stack.push({ name: 'login' });
  render();
})();
(window as any).__ed = { stack, go, tabRoot, get player() { return player; }, remote, msf, rev };
