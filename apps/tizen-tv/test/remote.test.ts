import { createHash, createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hex, hmacSha256, sha256, utf8 } from '../src/sha256';
import { CODE_TTL_MS, macFor, RemoteHost, type PlayerApi, type RemoteLink, type RemoteState } from '../src/remote';
import { CHANNEL, EVENT, MsfTransport } from '../src/transports';
// @ts-expect-error plain JS test helper
import { startFakeMsf } from './fake-msf.mjs';

(globalThis as any).window ??= globalThis;

describe('sha256 / hmac', () => {
  it('matches node:crypto', () => {
    for (const s of ['', 'abc', 'ÇĞİÖŞÜ çğıöşü', 'x'.repeat(55), 'y'.repeat(56), 'z'.repeat(64), 'q'.repeat(1000)]) {
      expect(hex(sha256(utf8(s)))).toBe(createHash('sha256').update(s, 'utf8').digest('hex'));
    }
    for (const [k, m] of [['key', 'msg'], ['k'.repeat(100), 'long key'], ['', '']]) {
      expect(hex(hmacSha256(utf8(k), utf8(m)))).toBe(createHmac('sha256', k).update(m).digest('hex'));
    }
  });
});

class Store { m = new Map<string, string>(); get = (k: string) => this.m.get(k) ?? null; set = (k: string, v: string) => void this.m.set(k, v); }

function setup() {
  let now = 1_000_000;
  const codes: string[] = []; const notices: string[] = [];
  let state: RemoteState = { screen: 'idle' };
  const played: unknown[][] = []; const cmds: string[] = [];
  const player: PlayerApi = {
    state: () => state,
    play: async (...a) => { played.push(a); state = { screen: 'player', dramaId: a[0], episodeId: a[1], positionMs: a[2], playing: true }; },
    command: (a) => { cmds.push(a); return a === 'nope' ? 'unknown_command' : null; },
  };
  const store = new Store();
  const host = new RemoteHost({ tvName: () => 'Salon TV', player, store, now: () => now,
    ui: { showCode: (_n, c) => codes.push(c), hideCode: () => {}, notice: (m) => notices.push(m) } });
  const link = (id: string, ip?: string) => {
    const inbox: any[] = []; const l: RemoteLink = { id, kind: 'msf', ip, send: (m) => inbox.push(m) };
    host.attach(l); return { l, inbox, last: () => inbox[inbox.length - 1], say: (m: object) => host.receive(id, JSON.stringify(m)) };
  };
  return { host, link, codes, notices, played, cmds, store, tick: (ms: number) => { now += ms; }, setState: (s: RemoteState) => { state = s; } };
}

async function pair(t: ReturnType<typeof setup>, p: ReturnType<ReturnType<typeof setup>['link']>, deviceId = 'phone-1') {
  p.say({ t: 'hello', deviceId, name: 'iPhone' });
  p.say({ t: 'pairRequest', deviceId, name: 'iPhone' });
  p.say({ t: 'pairConfirm', deviceId, code: t.codes[t.codes.length - 1] });
  const paired = p.inbox.find((m) => m.t === 'paired');
  p.say({ t: 'auth', deviceId, mac: macFor(paired.token, paired.nonce, deviceId) });
  return paired.token as string;
}

describe('RemoteHost pairing + auth', () => {
  it('pairs with the code shown on the TV, then authenticates with an HMAC of the nonce', async () => {
    const t = setup(); const p = t.link('msf:a');
    p.say({ t: 'hello', deviceId: 'phone-1', name: 'iPhone' });
    expect(p.last()).toMatchObject({ t: 'welcome', tvName: 'Salon TV', paired: false });
    p.say({ t: 'pairRequest', deviceId: 'phone-1', name: 'iPhone' });
    expect(t.codes[0]).toMatch(/^\d{6}$/);
    expect(p.last()).toEqual({ t: 'pairCode', ttlMs: CODE_TTL_MS });
    expect(JSON.stringify(p.inbox)).not.toContain(t.codes[0]); // the code is only on the TV screen
    p.say({ t: 'pairConfirm', deviceId: 'phone-1', code: t.codes[0] });
    const paired = p.last(); expect(paired.t).toBe('paired'); expect(paired.token).toMatch(/^[0-9a-f]{64}$/);
    p.say({ t: 'auth', deviceId: 'phone-1', mac: macFor(paired.token, paired.nonce, 'phone-1') });
    expect(p.inbox.map((m) => m.t)).toContain('authOk');
    expect(p.last()).toMatchObject({ t: 'state', s: { screen: 'idle' } });
    // persisted -> a new connection only needs the token
    const q = t.link('msf:b'); q.say({ t: 'hello', deviceId: 'phone-1', name: 'iPhone' });
    const w = q.last(); expect(w.paired).toBe(true);
    q.say({ t: 'auth', deviceId: 'phone-1', mac: macFor(paired.token, w.nonce, 'phone-1') });
    expect(q.inbox.some((m) => m.t === 'authOk')).toBe(true);
  });

  it('rejects wrong codes, locks after 5 tries, expires after 2 minutes', () => {
    const t = setup(); const p = t.link('msf:a');
    p.say({ t: 'hello', deviceId: 'd', name: 'x' }); p.say({ t: 'pairRequest', deviceId: 'd' });
    const wrong = t.codes[0] === '000000' ? '111111' : '000000';
    for (let i = 4; i >= 1; i--) { p.say({ t: 'pairConfirm', deviceId: 'd', code: wrong }); expect(p.last()).toEqual({ t: 'pairFail', reason: 'code', attemptsLeft: i }); }
    p.say({ t: 'pairConfirm', deviceId: 'd', code: wrong }); expect(p.last()).toMatchObject({ reason: 'locked' });
    p.say({ t: 'pairConfirm', deviceId: 'd', code: t.codes[0] }); expect(p.last()).toMatchObject({ reason: 'no_code' }); // the right code is dead now
    t.tick(5000); p.say({ t: 'pairRequest', deviceId: 'd' }); t.tick(CODE_TTL_MS + 1);
    p.say({ t: 'pairConfirm', deviceId: 'd', code: t.codes[1] }); expect(p.last()).toMatchObject({ reason: 'expired' });
    expect(t.host.devices).toHaveLength(0);
  });

  it('ignores commands and hides state from unpaired / unauthenticated links', async () => {
    const t = setup(); const good = t.link('msf:good'); await pair(t, good);
    const evil = t.link('msf:evil');
    evil.say({ t: 'cmd', a: 'play', dramaId: 'd', episodeId: 'e' });
    evil.say({ t: 'cmd', a: 'toggle' }); evil.say({ t: 'getState' });
    expect(t.played).toHaveLength(0); expect(t.cmds).toHaveLength(0);
    expect(evil.inbox.every((m) => m.t === 'error' && m.code === 'unauthorized')).toBe(true);
    // a replayed MAC from another connection is useless (different nonce)
    evil.say({ t: 'hello', deviceId: 'phone-1' });
    const goodMac = good.inbox.find((m) => m.t === 'paired'); expect(goodMac).toBeTruthy();
    evil.say({ t: 'auth', deviceId: 'phone-1', mac: macFor('f'.repeat(64), evil.last().nonce, 'phone-1') });
    expect(evil.last().t).toBe('authFail');
    t.setState({ screen: 'player', positionMs: 5 }); t.host.notify(true);
    expect(evil.inbox.some((m) => m.t === 'state')).toBe(false);
    expect(good.last()).toMatchObject({ t: 'state', s: { positionMs: 5 } });
  });

  it('runs play + transport commands for an authenticated phone and reports errors', async () => {
    const t = setup(); const p = t.link('msf:a'); await pair(t, p);
    p.say({ t: 'cmd', a: 'play', dramaId: 'dr', episodeId: 'ep3', positionMs: 12000 });
    await vi.waitFor(() => expect(t.played).toEqual([['dr', 'ep3', 12000]]));
    expect(p.last()).toMatchObject({ t: 'state', s: { screen: 'player', episodeId: 'ep3' } });
    for (const a of ['toggle', 'seekBy', 'seekTo', 'volume', 'mute', 'speed', 'episode']) p.say({ t: 'cmd', a, ms: 10000, dir: 1, rate: 1.5 });
    await vi.waitFor(() => expect(t.cmds).toEqual(['toggle', 'seekBy', 'seekTo', 'volume', 'mute', 'speed', 'episode']));
    p.say({ t: 'cmd', a: 'nope' }); await vi.waitFor(() => expect(p.last()).toMatchObject({ t: 'error', code: 'unknown_command' }));
  });

  it('a second phone asking for a code supersedes the first; detach keeps playback', async () => {
    const t = setup(); const a = t.link('msf:a'); const b = t.link('msf:b');
    a.say({ t: 'hello', deviceId: 'A' }); a.say({ t: 'pairRequest', deviceId: 'A' });
    b.say({ t: 'hello', deviceId: 'B' }); b.say({ t: 'pairRequest', deviceId: 'B' });
    expect(a.last()).toMatchObject({ t: 'pairFail', reason: 'superseded' });
    b.say({ t: 'pairConfirm', deviceId: 'B', code: t.codes[1] }); expect(b.last().t).toBe('paired');
    const pb = b.last(); b.say({ t: 'auth', deviceId: 'B', mac: macFor(pb.token, pb.nonce, 'B') }); expect(t.host.authedCount).toBe(1);
    t.host.detach('msf:b'); expect(t.notices.at(-1)).toContain("oynatma TV'de sürüyor");
  });
});

describe('MsfTransport against a Samsung-style MSF relay', () => {
  let msf: any; let tr: MsfTransport | null = null;
  afterEach(async () => { tr?.stop(); await msf?.close(); });

  it('joins the channel as host and exchanges frames with a phone client', async () => {
    msf = await startFakeMsf();
    const t = setup(); tr = new MsfTransport(t.host, () => {}, { port: msf.port, securePort: 1, retryMs: 100000 });
    await tr.start();
    await vi.waitFor(() => expect(tr!.status).toBe('ready'));
    expect(tr.tvIp).toBe('127.0.0.1');
    // phone side: plain WebSocket speaking msf frames
    const ws = new WebSocket(`ws://127.0.0.1:${msf.port}/api/v2/channels/${CHANNEL}?name=iPhone`);
    const inbox: any[] = []; let me = '';
    ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.event === 'ms.channel.connect') me = m.data.id; if (m.event === EVENT) inbox.push({ from: m.from, ...JSON.parse(m.data) }); };
    await vi.waitFor(() => expect(me).not.toBe(''));
    const say = (o: object, to = 'broadcast') => ws.send(JSON.stringify({ method: 'ms.channel.emit', params: { event: EVENT, data: JSON.stringify(o), to } }));
    say({ t: 'hello', deviceId: 'p', name: 'iPhone' });
    await vi.waitFor(() => expect(inbox.at(-1)?.t).toBe('welcome'));
    const tvId = inbox.at(-1).from; say({ t: 'pairRequest', deviceId: 'p' }, tvId);
    await vi.waitFor(() => expect(t.codes).toHaveLength(1));
    say({ t: 'pairConfirm', deviceId: 'p', code: t.codes[0] }, tvId);
    await vi.waitFor(() => expect(inbox.at(-1)?.t).toBe('paired'));
    const { token, nonce } = inbox.at(-1); say({ t: 'auth', deviceId: 'p', mac: macFor(token, nonce, 'p') }, tvId);
    await vi.waitFor(() => expect(inbox.some((m) => m.t === 'authOk')).toBe(true));
    say({ t: 'cmd', a: 'play', dramaId: 'd1', episodeId: 'e1' }, tvId);
    await vi.waitFor(() => expect(t.played).toHaveLength(1));
    // every TV frame was addressed to this phone only, never broadcast
    const tvFrames = msf.log.filter((x: any) => x.from === tvId);
    expect(tvFrames.length).toBeGreaterThan(3); expect(tvFrames.every((x: any) => x.to === me)).toBe(true);
    ws.close();
    await vi.waitFor(() => expect(t.host.authedCount).toBe(0));
  });

  it('falls back and reports failure when no MSF service answers', async () => {
    msf = { close: async () => {} };
    const t = setup(); tr = new MsfTransport(t.host, () => {}, { port: 1, securePort: 2, retryMs: 100000 });
    await tr.start();
    await vi.waitFor(() => expect(tr!.status).toBe('failed'), { timeout: 8000 });
  });
});
