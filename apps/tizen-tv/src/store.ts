import type { Settings } from './types';
const DEF: Settings = { bg: 'blur', subs: true, subSize: 'l', autoNext: true };
export const ls = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* quota */ } }, del: (k: string) => { try { localStorage.removeItem(k); } catch { /* */ } } };
export function loadSettings(): Settings { try { return { ...DEF, ...JSON.parse(ls.get('ed.settings') || '{}') }; } catch { return { ...DEF }; } }
export function saveSettings(s: Settings) { ls.set('ed.settings', JSON.stringify(s)); }
