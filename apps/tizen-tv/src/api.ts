import type { Drama, DramaDetail, HistoryItem } from './types';

export class ApiError extends Error { constructor(public status: number, public code: string, msg: string) { super(msg); } }

/** HTTPS is mandatory except for localhost / private-LAN dev servers. */
export function normalizeServer(input: string): string {
  let s = input.trim().replace(/\/+$/, '');
  if (!s) throw new Error('Sunucu adresi boş.');
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const u = new URL(s);
  const lan = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname) || u.hostname.endsWith('.local');
  if (u.protocol === 'http:' && !lan) throw new Error('Yalnızca HTTPS adresleri kabul edilir (yerel ağ hariç).');
  return u.origin;
}

export interface Storage { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void; }

export class Api {
  onUnauthorized: () => void = () => {};
  constructor(public base: string, public token: string, private f: typeof fetch = (...a) => fetch(...a)) {}

  async req<T>(method: string, path: string, body?: unknown, opt: { retries?: number; auth?: boolean } = {}): Promise<T> {
    const retries = opt.retries ?? (method === 'GET' ? 2 : 1);
    let last: unknown;
    for (let i = 0; i <= retries; i++) {
      try {
        const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 15000);
        const r = await this.f(this.base + path, { method, signal: ctl.signal,
          headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(this.token && opt.auth !== false ? { authorization: 'Bearer ' + this.token } : {}) },
          body: body !== undefined ? JSON.stringify(body) : undefined }).finally(() => clearTimeout(to));
        const j: any = await r.json().catch(() => ({}));
        if (r.status === 401 && opt.auth !== false) { this.onUnauthorized(); throw new ApiError(401, 'APP_UNAUTHORIZED', 'Oturum süresi doldu.'); }
        if (!r.ok) { const e = new ApiError(r.status, j?.error?.code || 'ERR', j?.error?.message || ('HTTP ' + r.status)); if (r.status < 500) throw e; last = e; }
        else return j as T;
      } catch (e) {
        if (e instanceof ApiError && e.status < 500) throw e;
        last = e;
      }
      await new Promise((res) => setTimeout(res, 600 * 2 ** i));
    }
    throw last instanceof Error ? last : new Error('Ağ hatası');
  }

  login(password: string) { return this.req<{ token: string }>('POST', '/auth/login', { password }, { auth: false, retries: 0 }); }
  async catalog(q = ''): Promise<Drama[]> { return (await this.req<{ items: Drama[] }>('GET', '/catalog' + (q ? '?q=' + encodeURIComponent(q) : ''))).items; }
  async drama(id: string): Promise<DramaDetail> { return (await this.req<{ drama: DramaDetail }>('GET', '/dramas/' + encodeURIComponent(id))).drama; }
  async play(dramaId: string, episodeId: string): Promise<{ url: string; kind: string }> {
    const r = await this.req<{ playback: { playerUrl: string; kind: string } }>('POST', '/play', { dramaId, episodeId });
    return { url: r.playback.playerUrl, kind: r.playback.kind };
  }
  async favorites(): Promise<Drama[]> { return (await this.req<{ items: Drama[] }>('GET', '/favorites')).items; }
  setFavorite(id: string, favorite: boolean) { return this.req('PUT', '/favorites/' + encodeURIComponent(id), { favorite }); }
  async history(): Promise<HistoryItem[]> { return (await this.req<{ items: HistoryItem[] }>('GET', '/history')).items; }
  putHistory(dramaId: string, episodeId: string, positionMs: number) { return this.req('PUT', '/history', { dramaId, episodeId, positionMs: Math.round(positionMs) }, { retries: 0 }); }
}
