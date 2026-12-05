import type { Api } from './api';
import type { DramaDetail, Episode, Settings } from './types';
import { h, img, toast, fmtTime } from './dom';
import { K } from './keys';
import { cueAt, parseVtt, type Cue } from './vtt';

export interface PlayerHost { api: Api; settings: () => Settings; saveSettings: (s: Settings) => void; close: (opts: { dramaId: string }) => void; }

/**
 * HTML5 <video> based player. Decision: HTML5 video (not AVPlay) because it allows custom-rendered
 * subtitles, CSS letterboxing and a poster-based blurred background; see TEST_REPORT.md.
 */
export class Player {
  root: HTMLElement; video: HTMLVideoElement; bg: HTMLElement; subEl: HTMLElement; osd: HTMLElement;
  private cues: Cue[] = []; private ep!: Episode; private resumeMs = 0; private lastSave = 0; private lastPos = 0;
  private osdTimer = 0; private subTimer = 0; private seekStreak = 0; private seekAt = 0; private pending: { epId: string; url: string } | null = null;
  private retries = 0; private stallTimer = 0; private closed = false; private bar!: HTMLElement; private cur!: HTMLElement; private dur!: HTMLElement; private title!: HTMLElement; private state!: HTMLElement;

  constructor(private host: PlayerHost, private drama: DramaDetail, epId: string, resumeMs: number) {
    this.bg = h('div', { class: 'pl-bg' });
    this.video = document.createElement('video'); this.video.className = 'pl-video'; this.video.setAttribute('playsinline', ''); this.video.preload = 'auto';
    this.subEl = h('div', { class: 'pl-sub' });
    this.title = h('div', { class: 'pl-title' }); this.state = h('div', { class: 'pl-state' });
    this.bar = h('div', { class: 'pl-barfill' }); this.cur = h('span'); this.dur = h('span');
    this.osd = h('div', { class: 'pl-osd' }, this.title, h('div', { class: 'pl-bar' }, this.bar), h('div', { class: 'pl-times' }, this.cur, this.dur),
      h('div', { class: 'pl-hint' }, '◀ ▶ ±10 sn   ▲ Önceki bölüm   ▼ Sonraki bölüm   OK Duraklat   KIRMIZI Altyazı   YEŞİL Arka plan   SARI Boyut'));
    this.root = h('div', { class: 'player' }, this.bg, this.video, this.subEl, this.state, this.osd);
    this.wire();
    this.load(epId, resumeMs);
  }

  private get settings() { return this.host.settings(); }

  private wire() {
    const v = this.video;
    v.addEventListener('loadedmetadata', () => {
      this.dur.textContent = fmtTime(v.duration);
      if (this.resumeMs > 5000 && this.resumeMs < (v.duration - 5) * 1000) v.currentTime = this.resumeMs / 1000;
      this.resumeMs = 0;
    });
    v.addEventListener('playing', () => { this.state.textContent = ''; this.retries = 0; clearTimeout(this.stallTimer); this.showOsd(2500); });
    v.addEventListener('pause', () => { if (!v.ended) { this.state.textContent = '❚❚'; this.showOsd(0); this.save(true); } });
    v.addEventListener('waiting', () => { this.state.textContent = 'Yükleniyor…'; clearTimeout(this.stallTimer); this.stallTimer = window.setTimeout(() => this.recover('takıldı'), 15000); });
    v.addEventListener('error', () => this.recover('hata'));
    v.addEventListener('ended', () => this.onEnded());
    v.addEventListener('timeupdate', () => this.tick());
    this.subTimer = window.setInterval(() => this.renderSub(), 120);
    window.addEventListener('offline', this.offline); window.addEventListener('online', this.online);
  }
  private offline = () => { this.state.textContent = 'Bağlantı yok…'; };
  private online = () => { if (this.video.paused || this.video.readyState < 3) this.recover('bağlantı geri geldi'); };

  async load(epId: string, resumeMs: number, fresh?: { url: string }) {
    const ep = this.drama.episodes.find((e) => e.episodeId === epId); if (!ep) return;
    this.ep = ep; this.resumeMs = resumeMs; this.cues = []; this.subEl.textContent = '';
    this.title.textContent = `${this.drama.title} · ${ep.episodeNumber}. Bölüm`;
    this.bg.replaceChildren(); this.applyBg(); if (ep.thumbnailUrl || this.drama.posterUrl) this.bg.append(img(ep.thumbnailUrl || this.drama.posterUrl));
    this.state.textContent = 'Yükleniyor…';
    try {
      let url = fresh?.url;
      if (!url) { if (this.pending?.epId === epId) url = this.pending.url; else url = (await this.host.api.play(this.drama.dramaId, epId)).url; }
      this.pending = null;
      this.video.src = url; this.video.play().catch(() => {});
      this.loadSubs(ep);
      this.host.api.putHistory(this.drama.dramaId, epId, resumeMs).catch(() => {});
    } catch (e: any) { this.state.textContent = ''; toast('Oynatılamadı: ' + (e?.message || 'hata')); setTimeout(() => this.exit(), 1200); }
  }

  private async loadSubs(ep: Episode) {
    const t = ep.subtitles.find((s) => s.lang === 'tr') || ep.subtitles[0]; if (!t) return;
    try { const r = await fetch(t.url); if (r.ok && this.ep === ep) this.cues = parseVtt(await r.text()); } catch { /* subtitles are optional */ }
  }
  private renderSub() {
    const s = this.settings; const c = s.subs && this.cues.length ? cueAt(this.cues, this.video.currentTime) : null;
    const txt = c ? c.text : ''; if (this.subEl.textContent !== txt) this.subEl.textContent = txt;
    this.subEl.className = 'pl-sub sz-' + s.subSize;
  }
  private applyBg() { this.root.classList.toggle('black', this.settings.bg === 'black'); }

  private tick() {
    const v = this.video; if (!v.duration) return;
    this.lastPos = v.currentTime; this.bar.style.width = (v.currentTime / v.duration * 100) + '%'; this.cur.textContent = fmtTime(v.currentTime);
    if (Date.now() - this.lastSave > 10000) this.save();
    if (!this.pending && v.currentTime > Math.min(20, v.duration * 0.3)) this.preloadNext();
  }
  private save(force = false) {
    if (!this.ep || (!force && this.video.paused)) return; this.lastSave = Date.now();
    this.host.api.putHistory(this.drama.dramaId, this.ep.episodeId, this.lastPos * 1000).catch(() => {});
  }
  private nextEp(dir: 1 | -1): Episode | null {
    const eps = this.drama.episodes.filter((e) => e.ready); const i = eps.findIndex((e) => e.episodeId === this.ep.episodeId);
    return eps[i + dir] || null;
  }
  private async preloadNext() {
    const n = this.nextEp(1); if (!n) return; this.pending = { epId: n.episodeId, url: '' };
    try {
      const { url } = await this.host.api.play(this.drama.dramaId, n.episodeId); this.pending = { epId: n.episodeId, url };
      fetch(url, { headers: { range: 'bytes=0-1048575' } }).then((r) => r.arrayBuffer()).catch(() => {}); // warm cache (faststart moov)
    } catch { this.pending = null; }
  }
  private async onEnded() {
    const n = this.settings.autoNext ? this.nextEp(1) : null;
    if (!n) { this.lastPos = 0; this.host.api.putHistory(this.drama.dramaId, this.ep.episodeId, 0).catch(() => {}); toast('Bölüm bitti'); return this.exit(); }
    await this.host.api.putHistory(this.drama.dramaId, n.episodeId, 0).catch(() => {});
    toast(`Sonraki bölüm: ${n.episodeNumber}`, 2000);
    if (this.pending && this.pending.epId === n.episodeId && !this.pending.url) this.pending = null;
    this.load(n.episodeId, 0);
  }
  private async recover(why: string) {
    if (this.closed) return;
    if (this.retries++ >= 4) { this.state.textContent = ''; toast('Oynatma sürdürülemedi (' + why + ')'); return; }
    this.state.textContent = 'Bağlantı yeniden deneniyor…'; clearTimeout(this.stallTimer);
    await new Promise((r) => setTimeout(r, 1000 * this.retries));
    try { const { url } = await this.host.api.play(this.drama.dramaId, this.ep.episodeId); this.resumeMs = this.lastPos * 1000; this.video.src = url; this.video.play().catch(() => {}); }
    catch { this.recover(why); }
  }

  showOsd(autoHideMs = 4000) { this.osd.classList.add('show'); clearTimeout(this.osdTimer); if (autoHideMs) this.osdTimer = window.setTimeout(() => this.osd.classList.remove('show'), autoHideMs); }
  seek(delta: number) {
    const now = Date.now(); this.seekStreak = now - this.seekAt < 700 ? Math.min(this.seekStreak + 1, 6) : 0; this.seekAt = now;
    const step = Math.abs(delta) * (1 + this.seekStreak);
    const t = Math.max(0, Math.min((this.video.duration || 1e9) - 1, this.video.currentTime + Math.sign(delta) * step));
    this.video.currentTime = t; this.showOsd(); this.state.textContent = (delta > 0 ? '▶▶ ' : '◀◀ ') + fmtTime(t);
    clearTimeout((this as any)._st); (this as any)._st = setTimeout(() => { if (!this.video.paused) this.state.textContent = ''; }, 900);
  }
  togglePlay() { if (this.video.paused) this.video.play().catch(() => {}); else this.video.pause(); }
  go(dir: 1 | -1) { const n = this.nextEp(dir); if (!n) return toast(dir > 0 ? 'Son bölüm' : 'İlk bölüm'); this.save(true); this.pending = null; this.load(n.episodeId, 0); }

  /** returns true when the key was handled */
  key(code: number): boolean {
    switch (code) {
      case K.ENTER: case K.PLAYPAUSE: this.togglePlay(); return true;
      case K.PLAY: if (this.video.paused) this.video.play().catch(() => {}); return true;
      case K.PAUSE: this.video.pause(); return true;
      case K.LEFT: this.seek(-10); return true; case K.RIGHT: this.seek(10); return true;
      case K.RW: this.seek(-30); return true; case K.FF: this.seek(30); return true;
      case K.UP: this.go(-1); return true; case K.DOWN: this.go(1); return true;
      case K.RED: { const s = { ...this.settings, subs: !this.settings.subs }; this.host.saveSettings(s); toast('Altyazı: ' + (s.subs ? 'Açık' : 'Kapalı'), 1500); return true; }
      case K.GREEN: { const s = { ...this.settings, bg: this.settings.bg === 'blur' ? 'black' as const : 'blur' as const }; this.host.saveSettings(s); this.applyBg(); toast('Arka plan: ' + (s.bg === 'blur' ? 'Bulanık' : 'Siyah'), 1500); return true; }
      case K.YELLOW: { const o = ['m', 'l', 'xl'] as const; const s = { ...this.settings, subSize: o[(o.indexOf(this.settings.subSize) + 1) % 3] }; this.host.saveSettings(s); return true; }
      case K.BACK: case K.ESC: case K.STOP: case K.BACKSPACE: this.exit(); return true;
    }
    return false;
  }
  exit() {
    if (this.closed) return; this.closed = true; this.lastPos = this.video.currentTime || this.lastPos;
    this.host.api.putHistory(this.drama.dramaId, this.ep.episodeId, this.lastPos * 1000).catch(() => {});
    this.destroy(); this.host.close({ dramaId: this.drama.dramaId });
  }
  destroy() {
    this.closed = true; clearInterval(this.subTimer); clearTimeout(this.osdTimer); clearTimeout(this.stallTimer);
    window.removeEventListener('offline', this.offline); window.removeEventListener('online', this.online);
    this.video.pause(); this.video.removeAttribute('src'); this.video.load(); this.root.remove();
  }
}
