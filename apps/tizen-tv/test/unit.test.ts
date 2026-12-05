import { describe, it, expect } from 'vitest';
import { pickNext, type R } from '../src/spatial';
import { parseVtt, cueAt } from '../src/vtt';
import { normalizeServer, Api, ApiError } from '../src/api';

const r = (id: string, x: number, y: number, w = 100, h = 100): R => ({ id, left: x, top: y, right: x + w, bottom: y + h });
describe('spatial nav', () => {
  // 2 rows x 3 cards + a tab bar above
  const items = [r('tab', 0, 0, 300, 50), r('a1', 0, 100), r('a2', 120, 100), r('a3', 240, 100), r('b1', 0, 260), r('b2', 120, 260), r('b3', 240, 260)];
  const by = (id: string) => items.find((i) => i.id === id)!;
  it('moves right/left within a row', () => { expect(pickNext(by('a1'), items, 'right')).toBe('a2'); expect(pickNext(by('a3'), items, 'left')).toBe('a2'); });
  it('moves down/up between rows keeping the column', () => { expect(pickNext(by('a2'), items, 'down')).toBe('b2'); expect(pickNext(by('b3'), items, 'up')).toBe('a3'); });
  it('edges return null', () => { expect(pickNext(by('a3'), items, 'right')).toBeNull(); expect(pickNext(by('b1'), items, 'down')).toBeNull(); expect(pickNext(by('b1'), items, 'left')).toBeNull(); });
  it('up from the first row reaches the tab bar', () => { expect(pickNext(by('a1'), items, 'up')).toBe('tab'); });
  it('does not pick diagonal far items over a direct one', () => { const l = [r('c', 0, 0), r('near', 120, 0), r('far', 130, 400)]; expect(pickNext(l[0], l, 'right')).toBe('near'); });
  it('left/right never jumps to an almost-aligned item of the next row (regression: keyboard U/Ü vs 5)', () => {
    const l = [r('U', 404, 426, 67, 78), r('Ü', 477, 422, 74, 87), r('five', 481, 514, 55, 79)]; expect(pickNext(l[1], l, 'left')).toBe('U'); expect(pickNext(l[1], l, 'down')).toBe('five');
  });
  it('traverses every item of a grid reachable from the first (no dead ends)', () => {
    const g: R[] = []; for (let y = 0; y < 3; y++) for (let x = 0; x < 5; x++) g.push(r(`${x},${y}`, x * 120, y * 160));
    for (const c of g) for (const d of ['left', 'right', 'up', 'down'] as const) { const n = pickNext(c, g, d); if (n) { const back = pickNext(g.find((i) => i.id === n)!, g, ({ left: 'right', right: 'left', up: 'down', down: 'up' } as const)[d]); expect(back).toBe(c.id); } }
  });
});
describe('vtt', () => {
  const v = 'WEBVTT\r\n\r\n1\r\n00:00:01.000 --> 00:00:03.500\r\nMerhaba <i>dünya</i>\r\nİkinci satır\r\n\r\n00:01:00.000 --> 00:01:02.000\r\nÇğıöşü\r\n';
  it('parses cues incl. Turkish characters and strips tags', () => { const c = parseVtt(v); expect(c).toHaveLength(2); expect(c[0].text).toBe('Merhaba dünya\nİkinci satır'); expect(c[1].start).toBe(60); expect(c[1].text).toBe('Çğıöşü'); });
  it('finds active cue by time', () => { const c = parseVtt(v); expect(cueAt(c, 0.5)).toBeNull(); expect(cueAt(c, 2)?.start).toBe(1); expect(cueAt(c, 3.5)).toBeNull(); expect(cueAt(c, 61)?.start).toBe(60); });
});
describe('server url', () => {
  it('requires https except LAN/localhost', () => {
    expect(normalizeServer('drama.eclipsemuhendislik.com/')).toBe('https://drama.eclipsemuhendislik.com');
    expect(normalizeServer('http://192.168.1.5:8080')).toBe('http://192.168.1.5:8080'); expect(normalizeServer('http://localhost:8080')).toBe('http://localhost:8080');
    expect(() => normalizeServer('http://example.com')).toThrow(); expect(() => normalizeServer('')).toThrow();
  });
});
describe('api retry / auth', () => {
  it('retries 5xx then succeeds, calls onUnauthorized on 401', async () => {
    let n = 0; const f = (async () => (++n < 2 ? new Response('{}', { status: 502 }) : new Response('{"items":[]}', { status: 200 }))) as unknown as typeof fetch;
    const a = new Api('http://x', 't', f); expect(await a.catalog()).toEqual([]); expect(n).toBe(2);
    let called = 0; const b = new Api('http://x', 't', (async () => new Response('{"error":{"code":"APP_UNAUTHORIZED"}}', { status: 401 })) as unknown as typeof fetch); b.onUnauthorized = () => called++;
    await expect(b.catalog()).rejects.toBeInstanceOf(ApiError); expect(called).toBe(1);
  }, 15000);
});
