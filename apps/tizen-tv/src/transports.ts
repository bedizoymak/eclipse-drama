// Direct local links between the phone and this TV app. No server relay:
//
// 1. MSF (Samsung Multiscreen / Smart View) channel served by the TV itself.
//    The TV app joins ws://127.0.0.1:8001/api/v2/channels/<CHANNEL>; the phone
//    joins the same channel on the TV's LAN IP. Frames follow Samsung's msf.js:
//    send {method:'ms.channel.emit', params:{event, data, to}}, receive
//    {event:'ms.channel.connect'|'ms.channel.clientConnect'|..., data} or
//    user events {event, data, from}.
// 2. Reverse WebSocket: if MSF is blocked, the TV dials the phone app, which
//    listens on PHONE_PORT while its "TV" screen is open.

import type { RemoteHost } from './remote';

export const CHANNEL = 'com.eclipsemuhendislik.drama.remote';
export const EVENT = 'ed';
export const PHONE_PORT = 47811;
export const PHONE_PROBE = '/eclipse-drama-remote';

export type TStatus = 'off' | 'connecting' | 'ready' | 'failed';

type WsCtor = new (url: string) => WebSocket;

/** GET + JSON with a hard timeout; null on any failure. XHR first (what Samsung's msf.js uses on the TV). */
function fetchJson(url: string, timeoutMs: number): Promise<any> {
  if (typeof XMLHttpRequest === 'undefined') {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
    return fetch(url, { signal: ctl.signal }).then((r) => (r.ok ? r.json() : null)).catch(() => null).finally(() => clearTimeout(t));
  }
  return new Promise((resolve) => {
    const x = new XMLHttpRequest(); let done = false;
    const end = (v: any) => { if (!done) { done = true; resolve(v); } };
    try {
      x.open('GET', url, true); x.timeout = timeoutMs;
      x.onload = () => { try { end(x.status === 200 ? JSON.parse(x.responseText) : null); } catch { end(null); } };
      x.onerror = x.ontimeout = x.onabort = () => end(null);
      x.send();
    } catch { end(null); }
    setTimeout(() => { try { x.abort(); } catch { /* */ } end(null); }, timeoutMs + 200);
  });
}

export class MsfTransport {
  status: TStatus = 'off'; detail = ''; tvIp: string | undefined; tvName: string | undefined;
  private ws: WebSocket | null = null; private myId = ''; private retry = 0; private stopped = false; private attempt = 0;

  constructor(private host: RemoteHost, private onStatus: () => void,
    private o: { base?: string; port?: number; securePort?: number; Ws?: WsCtor; retryMs?: number } = {}) {}

  private get base() { return this.o.base || '127.0.0.1'; }

  async start() {
    this.stopped = false; this.set('connecting', 'Samsung Smart View servisi aranıyor');
    const info = await fetchJson(`http://${this.base}:${this.o.port ?? 8001}/api/v2/`, 4000);
    if (info) { this.tvIp = info.device?.ip || info.ip || this.tvIp; this.tvName = info.device?.name || info.name || this.tvName; }
    this.connect(0);
  }

  stop() { this.stopped = true; clearTimeout(this.retry); try { this.ws?.close(); } catch { /* */ } this.set('off', ''); }

  /** Tries ws://:8001 first, then wss://:8002 (newer TVs), then retries later. */
  private connect(step: number): void {
    if (this.stopped) return;
    const urls = [`ws://${this.base}:${this.o.port ?? 8001}/api/v2/channels/${CHANNEL}?name=TV`, `wss://${this.base}:${this.o.securePort ?? 8002}/api/v2/channels/${CHANNEL}?name=TV`];
    if (step >= urls.length) {
      this.set('failed', 'Smart View kanalı açılamadı (8001/8002). Telefon bağlantısı için ters bağlantı kullanılacak.');
      this.retry = window.setTimeout(() => this.connect(0), this.o.retryMs ?? 30000); return;
    }
    const Ws = this.o.Ws || WebSocket; const my = ++this.attempt; let opened = false;
    let ws: WebSocket;
    try { ws = new Ws(urls[step]); } catch { return this.connect(step + 1); }
    this.ws = ws;
    const giveUp = window.setTimeout(() => { if (!opened && my === this.attempt) { try { ws.close(); } catch { /* */ } } }, 6000);
    ws.onmessage = (e) => {
      let m: any; try { m = JSON.parse(typeof e.data === 'string' ? e.data : ''); } catch { return; }
      if (!m || typeof m.event !== 'string') return;
      switch (m.event) {
        case 'ms.channel.connect':
          opened = true; clearTimeout(giveUp); this.myId = m.data?.id || '';
          for (const c of m.data?.clients || []) if (c.id !== this.myId) this.attachClient(c.id);
          this.set('ready', step === 0 ? 'ws:8001' : 'wss:8002'); return;
        case 'ms.channel.clientConnect': if (m.data?.id && m.data.id !== this.myId) this.attachClient(m.data.id); return;
        case 'ms.channel.clientDisconnect': if (m.data?.id) this.host.detach('msf:' + m.data.id); return;
        case 'ms.channel.unauthorized': case 'ms.error': return;
        case EVENT: {
          const from = String(m.from || ''); if (!from || from === this.myId) return;
          if (!this.host.hasLink('msf:' + from)) this.attachClient(from);
          this.host.receive('msf:' + from, m.data); return;
        }
      }
    };
    ws.onclose = () => {
      clearTimeout(giveUp); if (my !== this.attempt) return;
      for (const id of this.clients) this.host.detach('msf:' + id); this.clients.clear();
      if (this.stopped) return;
      if (!opened) return this.connect(step + 1); // try the next endpoint
      this.set('connecting', 'Smart View bağlantısı yenileniyor');
      this.retry = window.setTimeout(() => this.connect(0), 3000);
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  private clients = new Set<string>();
  private attachClient(id: string) {
    if (this.clients.has(id)) return; this.clients.add(id);
    this.host.attach({ id: 'msf:' + id, kind: 'msf', send: (msg) => this.emit(id, msg) });
  }

  private emit(to: string, msg: object) {
    if (this.ws?.readyState !== 1) return;
    this.ws.send(JSON.stringify({ method: 'ms.channel.emit', params: { event: EVENT, data: JSON.stringify(msg), to } }));
  }

  private set(s: TStatus, d: string) { this.status = s; this.detail = d; this.onStatus(); }
}

export class ReverseTransport {
  status: TStatus = 'off'; detail = ''; sweeping = false; found = new Set<string>();
  private links = new Map<string, WebSocket>(); private timer = 0; private dialing = new Set<string>();

  constructor(private host: RemoteHost, private onStatus: () => void,
    private o: { selfIp: () => string | undefined; extra?: () => string[]; Ws?: WsCtor; pollMs?: number }) {}

  get connected() { return this.links.size; }

  start() {
    this.status = 'ready'; this.detail = 'Telefonu bekliyor';
    clearInterval(this.timer); this.timer = window.setInterval(() => this.poll(), this.o.pollMs ?? 4000); this.poll(); this.onStatus();
  }
  stop() { clearInterval(this.timer); for (const ws of this.links.values()) { try { ws.close(); } catch { /* */ } } this.status = 'off'; this.onStatus(); }

  /** Dials phones we already know (paired before, found by a sweep or entered). */
  poll() {
    for (const ip of new Set([...this.host.knownPhoneIps(), ...this.found, ...(this.o.extra?.() || [])])) this.dial(ip);
  }

  /** Looks for an Eclipse Drama phone on the TV's /24 subnet. */
  async sweep(): Promise<number> {
    const ip = this.o.selfIp(); if (!ip || this.sweeping) return 0;
    const m = /^(\d+\.\d+\.\d+)\.(\d+)$/.exec(ip); if (!m) return 0;
    this.sweeping = true; this.detail = 'Ağda telefon aranıyor…'; this.onStatus(); let hits = 0;
    const hosts: string[] = []; for (let i = 1; i < 255; i++) if (String(i) !== m[2]) hosts.push(`${m[1]}.${i}`);
    for (let k = 0; k < hosts.length; k += 32) {
      const r = await Promise.all(hosts.slice(k, k + 32).map(async (h) => ((await fetchJson(`http://${h}:${PHONE_PORT}${PHONE_PROBE}`, 1500))?.app === 'eclipse-drama-remote' ? h : null)));
      for (const h of r) if (h) { hits++; this.found.add(h); this.dial(h); }
    }
    this.sweeping = false; this.detail = hits ? `${hits} telefon bulundu` : 'Telefon bulunamadı (telefonda TV ekranı açık olmalı)'; this.onStatus();
    return hits;
  }

  private async dial(ip: string) {
    if (this.links.has(ip) || this.dialing.has(ip)) return;
    this.dialing.add(ip);
    try {
      const probe = await fetchJson(`http://${ip}:${PHONE_PORT}${PHONE_PROBE}`, 1500);
      if (probe?.app !== 'eclipse-drama-remote') return;
      const Ws = this.o.Ws || WebSocket; const ws = new Ws(`ws://${ip}:${PHONE_PORT}/ws`); const id = 'rev:' + ip;
      this.links.set(ip, ws);
      ws.onopen = () => { this.host.attach({ id, kind: 'reverse', ip, send: (msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }, close: () => ws.close() }); this.onStatus(); };
      ws.onmessage = (e) => this.host.receive(id, typeof e.data === 'string' ? e.data : '');
      ws.onclose = () => { this.links.delete(ip); this.host.detach(id); this.onStatus(); };
      ws.onerror = () => { /* onclose follows */ };
    } finally { this.dialing.delete(ip); }
  }
}

/** The TV's own LAN address (MSF device info, else Tizen system info). */
export function tizenIp(): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      const si = (window as any).tizen?.systeminfo; if (!si) return resolve(undefined);
      const eth = () => si.getPropertyValue('ETHERNET_NETWORK', (e: any) => resolve(e?.ipAddress || undefined), () => resolve(undefined));
      si.getPropertyValue('WIFI_NETWORK', (w: any) => (w?.ipAddress && w.status !== 'OFF' ? resolve(w.ipAddress) : eth()), eth);
    } catch { resolve(undefined); }
  });
}
