// Phone remote control: protocol + pairing, independent of the transport.
//
// A phone talks to this TV app over a direct local link (Samsung MSF channel
// on the TV itself, or a reverse WebSocket to the phone). Every link is
// untrusted until the phone proves it holds a token issued at pairing:
//   hello -> welcome{nonce} -> auth{mac = HMAC-SHA256(token, nonce:deviceId)}
// Pairing: pairRequest -> the TV shows a 6-digit code -> pairConfirm{code}
// -> paired{token} (sent once, only to that link).
// Commands are executed only for authenticated links; state goes only to them.

import { hex, hmacSha256, randomHex, safeEqual, utf8 } from './sha256';

export const PROTOCOL = 1;
export const CODE_TTL_MS = 120_000;
export const MAX_CODE_ATTEMPTS = 5;
const MAX_DEVICES = 8;

export interface RemoteLink { id: string; kind: 'msf' | 'reverse'; ip?: string; send(msg: object): void; close?(): void; }

export interface RemoteState {
  screen: 'login' | 'idle' | 'player';
  dramaId?: string; dramaTitle?: string; episodeId?: string; episodeNumber?: number; episodeTitle?: string;
  positionMs?: number; durationMs?: number; playing?: boolean; rate?: number; requestedRate?: number;
  volume?: number | null; muted?: boolean; volumeMode?: 'tv' | 'video';
}

export interface PlayerApi {
  state(): RemoteState;
  /** Starts an episode with the TV's own session; rejects with an Error(code). */
  play(dramaId: string, episodeId: string, positionMs: number): Promise<void>;
  /** Runs a transport command on the current player; returns an error code or null. */
  command(action: string, args: Record<string, unknown>): string | null;
}

export interface RemoteUi { showCode(name: string, code: string, expiresAt: number): void; hideCode(): void; notice(msg: string): void; }
export interface KV { get(k: string): string | null; set(k: string, v: string): void; }

export interface Device { deviceId: string; name: string; token: string; ip?: string; pairedAt: number; }
interface Session { link: RemoteLink; nonce: string; deviceId?: string; name?: string; authed: boolean; lastPairAt: number; }
interface Pending { linkId: string; deviceId: string; name: string; code: string; expires: number; attempts: number; }

export const macFor = (token: string, nonce: string, deviceId: string) => hex(hmacSha256(utf8(token), utf8(nonce + ':' + deviceId)));

const clean = (v: unknown, max = 64) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f]/g, '').slice(0, max);

export class RemoteHost {
  readonly tvId: string;
  devices: Device[];
  private sessions = new Map<string, Session>();
  private pending: Pending | null = null;
  private lastState = '';
  private now: () => number;

  constructor(private o: { tvName: () => string; player: PlayerApi; store: KV; ui: RemoteUi; now?: () => number }) {
    this.now = o.now || Date.now;
    this.tvId = o.store.get('ed.remote.tvId') || randomHex(8); o.store.set('ed.remote.tvId', this.tvId);
    try { this.devices = JSON.parse(o.store.get('ed.remote.devices') || '[]'); } catch { this.devices = []; }
  }

  private persist() { this.o.store.set('ed.remote.devices', JSON.stringify(this.devices)); }
  get authedCount() { let n = 0; for (const s of this.sessions.values()) if (s.authed) n++; return n; }
  /** Phone IPs worth dialing for the reverse transport. */
  knownPhoneIps(): string[] { return [...new Set(this.devices.map((d) => d.ip).filter((x): x is string => !!x))]; }
  hasLink(id: string) { return this.sessions.has(id); }

  attach(link: RemoteLink) { this.sessions.set(link.id, { link, nonce: randomHex(16), authed: false, lastPairAt: 0 }); }

  detach(linkId: string) {
    const s = this.sessions.get(linkId); this.sessions.delete(linkId);
    if (this.pending?.linkId === linkId) { this.pending = null; this.o.ui.hideCode(); }
    if (s?.authed) this.o.ui.notice(`${s.name || 'Telefon'} ayrıldı — oynatma TV'de sürüyor`);
  }

  forgetAll() {
    this.devices = []; this.persist();
    for (const s of this.sessions.values()) { s.authed = false; s.link.send({ t: 'unpaired' }); }
  }

  private send(s: Session, msg: object) { try { s.link.send(msg); } catch { /* link closing */ } }

  receive(linkId: string, raw: unknown) {
    const s = this.sessions.get(linkId); if (!s) return;
    let m: any = raw;
    if (typeof raw === 'string') { try { m = JSON.parse(raw); } catch { return; } }
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'hello': return this.onHello(s, m);
      case 'auth': return this.onAuth(s, m);
      case 'pairRequest': return this.onPairRequest(s, m);
      case 'pairConfirm': return this.onPairConfirm(s, m);
      case 'getState': return s.authed ? this.send(s, { t: 'state', s: this.o.player.state() }) : this.send(s, { t: 'error', code: 'unauthorized' });
      case 'cmd': return void this.onCmd(s, m);
    }
  }

  private onHello(s: Session, m: any) {
    s.deviceId = clean(m.deviceId); s.name = clean(m.name, 40) || 'Telefon'; s.authed = false;
    this.send(s, { t: 'welcome', v: PROTOCOL, tvId: this.tvId, tvName: this.o.tvName(), nonce: s.nonce,
      paired: this.devices.some((d) => d.deviceId === s.deviceId), loggedIn: this.o.player.state().screen !== 'login' });
  }

  private onAuth(s: Session, m: any) {
    const d = this.devices.find((x) => x.deviceId === s.deviceId && s.deviceId === clean(m.deviceId));
    const ok = !!d && typeof m.mac === 'string' && safeEqual(macFor(d.token, s.nonce, d.deviceId), m.mac);
    s.nonce = randomHex(16); // one attempt per nonce
    if (!ok) { s.authed = false; return this.send(s, { t: 'authFail', nonce: s.nonce }); }
    s.authed = true;
    if (s.link.ip && d!.ip !== s.link.ip) { d!.ip = s.link.ip; this.persist(); }
    this.send(s, { t: 'authOk' });
    this.send(s, { t: 'state', s: this.o.player.state() });
    this.o.ui.notice(`${s.name} bağlandı`);
  }

  private onPairRequest(s: Session, m: any) {
    if (!s.deviceId) return this.send(s, { t: 'error', code: 'hello_first' });
    const t = this.now();
    if (t - s.lastPairAt < 3000) return this.send(s, { t: 'pairFail', reason: 'slow_down' });
    s.lastPairAt = t;
    if (this.pending && this.pending.linkId !== s.link.id) {
      const other = this.sessions.get(this.pending.linkId); if (other) this.send(other, { t: 'pairFail', reason: 'superseded' });
    }
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
    this.pending = { linkId: s.link.id, deviceId: s.deviceId, name: clean(m.name, 40) || s.name || 'Telefon', code, expires: t + CODE_TTL_MS, attempts: 0 };
    this.o.ui.showCode(this.pending.name, code, this.pending.expires);
    this.send(s, { t: 'pairCode', ttlMs: CODE_TTL_MS });
  }

  private onPairConfirm(s: Session, m: any) {
    const p = this.pending;
    if (!p || p.linkId !== s.link.id || p.deviceId !== s.deviceId) return this.send(s, { t: 'pairFail', reason: 'no_code' });
    if (this.now() > p.expires) { this.pending = null; this.o.ui.hideCode(); return this.send(s, { t: 'pairFail', reason: 'expired' }); }
    if (!safeEqual(String(m.code || '').replace(/\D/g, '').padStart(6, ' '), p.code)) {
      p.attempts++;
      if (p.attempts >= MAX_CODE_ATTEMPTS) { this.pending = null; this.o.ui.hideCode(); return this.send(s, { t: 'pairFail', reason: 'locked', attemptsLeft: 0 }); }
      return this.send(s, { t: 'pairFail', reason: 'code', attemptsLeft: MAX_CODE_ATTEMPTS - p.attempts });
    }
    this.pending = null; this.o.ui.hideCode();
    const token = randomHex(32);
    this.devices = [{ deviceId: p.deviceId, name: p.name, token, ip: s.link.ip, pairedAt: this.now() }, ...this.devices.filter((d) => d.deviceId !== p.deviceId)].slice(0, MAX_DEVICES);
    this.persist();
    this.send(s, { t: 'paired', token, tvId: this.tvId, tvName: this.o.tvName(), nonce: s.nonce });
    this.o.ui.notice(`${p.name} eşleşti`);
  }

  private async onCmd(s: Session, m: any) {
    if (!s.authed) return this.send(s, { t: 'error', code: 'unauthorized' });
    const a = clean(m.a, 16);
    try {
      if (a === 'play') {
        const dramaId = clean(m.dramaId, 200), episodeId = clean(m.episodeId, 200);
        if (!dramaId || !episodeId) return this.send(s, { t: 'error', code: 'bad_request' });
        await this.o.player.play(dramaId, episodeId, Math.max(0, Number(m.positionMs) || 0));
      } else {
        const err = this.o.player.command(a, m);
        if (err) return this.send(s, { t: 'error', code: err, a });
      }
    } catch (e: any) { return this.send(s, { t: 'error', code: e?.message || 'failed', a }); }
    this.notify(true);
  }

  /** Pushes the current state to authenticated phones (deduplicated unless forced). */
  notify(force = false) {
    if (!this.authedCount) return;
    const st = this.o.player.state(); const key = JSON.stringify(st);
    if (!force && key === this.lastState) return;
    this.lastState = key;
    for (const s of this.sessions.values()) if (s.authed) this.send(s, { t: 'state', s: st });
  }
}
