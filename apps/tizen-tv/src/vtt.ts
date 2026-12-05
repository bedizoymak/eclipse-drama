export interface Cue { start: number; end: number; text: string; }
const ts = (s: string) => { const p = s.trim().replace(',', '.').split(':').map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; };
export function parseVtt(src: string): Cue[] {
  const out: Cue[] = [];
  const blocks = src.replace(/^﻿/, '').replace(/\r/g, '').split(/\n{2,}/);
  for (const b of blocks) {
    const lines = b.split('\n'); const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const m = /^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)/.exec(lines[i]); if (!m) continue;
    const text = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
    if (text) out.push({ start: ts(m[1]), end: ts(m[2]), text });
  }
  return out.sort((a, b) => a.start - b.start);
}
/** Active cue at time t (binary search on start, then scan back a few for overlaps). */
export function cueAt(cues: Cue[], t: number): Cue | null {
  let lo = 0, hi = cues.length - 1, idx = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (cues[mid].start <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
  for (let k = idx; k >= 0 && k > idx - 4; k--) if (t < cues[k].end) return cues[k];
  return null;
}
