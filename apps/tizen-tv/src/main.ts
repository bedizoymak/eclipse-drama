import { Api, normalizeServer } from './api';
import type { Drama, DramaDetail, HistoryItem, Settings } from './types';
import { h, img, toast, fold } from './dom';
import { K, registerTvKeys, exitApp } from './keys';
import { ls, loadSettings, saveSettings } from './store';
import { focusables, focused, move, setFocus } from './nav';
import { Player } from './player';

const DEFAULT_SERVER = 'https://drama.eclipsemuhendislik.com';
const app = document.getElementById('app')!;
let api: Api | null = null;
let settings: Settings = loadSettings();
let player: Player | null = null;

type Route = { name: 'home' | 'search' | 'favorites' | 'settings' | 'detail' | 'login'; id?: string; focus?: string };
const stack: Route[] = [];
const TABS: [Route['name'], string][] = [['home', 'Ana Sayfa'], ['search', 'Ara'], ['favorites', 'Favoriler'], ['settings', 'Ayarlar']];
let catalogCache: Drama[] = [];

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

async function render() {
  const r = stack[stack.length - 1];
  app.replaceChildren(); document.body.dataset.screen = r.name;
  try {
    if (r.name === 'login') app.append(loginView());
    else if (r.name === 'home') app.append(await homeView());
    else if (r.name === 'search') app.append(await searchView());
    else if (r.name === 'favorites') app.append(await favView());
    else if (r.name === 'settings') app.append(settingsView());
    else if (r.name === 'detail') app.append(await detailView(r.id!));
  } catch (e: any) {
    if (r.name === 'login') return;
    app.append(h('div', { class: 'err' }, h('h2', {}, 'Bağlantı sorunu'), h('p', {}, e?.message || 'Yüklenemedi'), h('button', { class: 'btn f', 'data-k': 'retry', onclick: () => render() }, 'Tekrar dene')));
  }
  focusInitial(r);
}

const tabs = (active: string) => h('nav', { class: 'tabs' }, h('img', { class: 'logo', src: './mark.png', alt: '' }), h('span', { class: 'brand' }, 'ECLIPSE ', h('b', {}, 'DRAMA')),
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
  const a = api!; const [cat, hist, favs] = await Promise.all([a.catalog(), a.history().catch(() => [] as HistoryItem[]), a.favorites().catch(() => [] as Drama[])]);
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
  let t = 0;
  page.addEventListener('tvfocus', (ev) => {
    const el = ev.target as HTMLElement; const sec = el.closest('.row') as HTMLElement | null;
    if (sec) page.style.transform = `translateY(${-Math.max(0, sec.offsetTop - 20)}px)`;
    const d = byId.get(el.dataset.drama || ''); if (!d) return; clearTimeout(t);
    t = window.setTimeout(() => {
      (hero.querySelector('h1') as HTMLElement).textContent = d.title; (hero.querySelector('p') as HTMLElement).textContent = d.summary || '';
      (hero.querySelector('.hero-meta') as HTMLElement).textContent = [`${d.readyEpisodeCount} bölüm`, ...(d.tags || []).slice(0, 3)].join('  ·  ');
      (hero.querySelector('.hero-bg') as HTMLElement).style.backgroundImage = d.posterUrl ? `url("${d.posterUrl}")` : '';
    }, 120);
  });
  return h('div', { class: 'screen' }, hero, h('div', { class: 'pagewrap' }, page), tabs('home'));
}

// ---------- favorites
async function favView() {
  const favs = await api!.favorites();
  return h('div', { class: 'screen plain' }, tabs('favorites'), h('h1', { class: 'ptitle' }, 'Favorilerim'),
    favs.length ? h('div', { class: 'grid' }, ...favs.map((d) => card(d, 'f-' + d.dramaId))) : h('div', { class: 'empty' }, 'Favori diziniz yok. Bir dizinin sayfasında “Favorilere ekle”yi seçin.'));
}

// ---------- search (on-screen Turkish keyboard: works with the remote only)
async function searchView() {
  if (!catalogCache.length) catalogCache = await api!.catalog();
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
    item('s-out', 'Oturumu kapat', '', () => logout())));
}

// ---------- detail
async function detailView(id: string) {
  const a = api!; const [d, hist, favs] = await Promise.all([a.drama(id), a.history().catch(() => [] as HistoryItem[]), a.favorites().catch(() => [] as Drama[])]);
  const hi = hist.find((x) => x.dramaId === id); let isFav = favs.some((x) => x.dramaId === id);
  const ready = d.episodes.filter((e) => e.ready); const resumeEp = (hi && ready.find((e) => e.episodeId === hi.episodeId)) || ready[0];
  const favBtn = h('button', { class: 'btn ghost f', 'data-k': 'fav', onclick: async () => { isFav = !isFav; favBtn.textContent = isFav ? '★ Favorilerde' : '☆ Favorilere ekle'; try { await a.setFavorite(id, isFav); } catch { toast('Kaydedilemedi'); } } }, isFav ? '★ Favorilerde' : '☆ Favorilere ekle');
  const eps = h('div', { class: 'eps' }, ...d.episodes.map((e) => h('button', { class: 'ep f' + (e.ready ? '' : ' off'), 'data-k': 'e' + e.episodeNumber, onclick: () => e.ready ? play(d, e.episodeId, hi?.episodeId === e.episodeId ? hi.positionMs : 0) : toast('Bu bölüm henüz hazır değil') },
    h('div', { class: 'ethumb' }, img(e.thumbnailUrl || d.posterUrl), h('span', { class: 'enum' }, String(e.episodeNumber)), hi?.episodeId === e.episodeId ? h('i', { class: 'edot' }) : null),
    h('div', { class: 'etitle' }, e.title || `${e.episodeNumber}. Bölüm`))));
  const playBtn = h('button', { class: 'btn f', 'data-k': 'play', 'data-start': '', onclick: () => resumeEp ? play(d, resumeEp.episodeId, hi?.episodeId === resumeEp.episodeId ? hi.positionMs : 0) : toast('Hazır bölüm yok') },
    resumeEp ? (hi && hi.episodeId === resumeEp.episodeId ? `▶ ${resumeEp.episodeNumber}. Bölümden devam et` : '▶ İzle') : 'Hazır bölüm yok');
  return h('div', { class: 'screen detail' }, h('div', { class: 'hero-bg dim', style: d.posterUrl ? `background-image:url("${d.posterUrl}")` : '' }), h('div', { class: 'hero-shade' }),
    h('div', { class: 'dwrap' }, h('div', { class: 'dposter' }, img(d.posterUrl)), h('div', { class: 'dinfo' }, h('h1', {}, d.title),
      h('div', { class: 'hero-meta' }, [`${d.episodes.length} bölüm`, ...(d.tags || []).slice(0, 4)].join('  ·  ')), h('p', {}, d.summary || ''), h('div', { class: 'btns' }, playBtn, favBtn))), eps);
}

// ---------- playback
function play(d: DramaDetail, epId: string, positionMs: number) {
  const cur = stack[stack.length - 1]; cur.focus = focused()?.dataset.k;
  player = new Player({ api: api!, settings: () => settings, saveSettings: (s) => { settings = s; saveSettings(s); },
    close: () => { player = null; render(); } }, d, epId, positionMs);
  document.body.dataset.screen = 'player'; document.getElementById('stage')!.append(player.root);
}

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
      ls.set('ed.server', base); ls.set('ed.token', token); api = new Api(base, token); wireApi(); pw.value = '';
      stack.length = 0; stack.push({ name: 'home' }); save(); render();
    } catch (e: any) { msg.textContent = e?.status === 401 ? 'Parola yanlış.' : e?.status === 429 ? 'Çok fazla deneme. Biraz bekleyin.' : (e?.message || 'Bağlanılamadı.'); }
  };
  return h('div', { class: 'screen login' }, h('div', { class: 'lbox' }, h('img', { class: 'lmark', src: './mark.png', alt: '' }), h('h1', {}, 'ECLIPSE ', h('b', {}, 'DRAMA')),
    h('label', {}, 'Sunucu adresi'), srv, h('label', {}, 'Parola'), pw, h('button', { class: 'btn f', 'data-k': 'go', onclick: submit }, 'Giriş yap'), msg,
    h('div', { class: 'lhint' }, 'Bir alana OK ile girip ekran klavyesiyle yazın; yazmayı bitirince OK veya ▼ tuşuna basın.')));
}
function wireApi() { if (api) api.onUnauthorized = () => logout(true); }
function logout(expired = false) { ls.del('ed.token'); api = null; stack.length = 0; stack.push({ name: 'login' }); render(); if (expired) toast('Oturum süresi doldu, yeniden giriş yapın'); }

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
(window as any).__ed = { stack, go, tabRoot, get player() { return player; } };
