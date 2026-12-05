export type Dir = 'left' | 'right' | 'up' | 'down';
export interface R { id: string; left: number; top: number; right: number; bottom: number; }
const cx = (r: R) => (r.left + r.right) / 2, cy = (r: R) => (r.top + r.bottom) / 2;
/** Pure spatial navigation: returns id of best neighbour of `cur` in direction `dir`, or null. */
export function pickNext(cur: R, all: R[], dir: Dir): string | null {
  let best: string | null = null, bestScore = Infinity;
  const horiz = dir === 'left' || dir === 'right';
  for (const c of all) {
    if (c.id === cur.id) continue;
    const d = horiz ? cx(c) - cx(cur) : cy(c) - cy(cur);
    if (dir === 'left' || dir === 'up' ? d >= -1 : d <= 1) continue;
    // candidate must lie beyond the current element's near edge (±50% overlap tolerance), so near-aligned items of other rows/cols are not "sideways" targets
    const w = cur.right - cur.left, ht = cur.bottom - cur.top;
    if (dir === 'left' && c.right > cur.left + w * 0.5) continue; if (dir === 'right' && c.left < cur.right - w * 0.5) continue;
    if (dir === 'up' && c.bottom > cur.top + ht * 0.5) continue; if (dir === 'down' && c.top < cur.bottom - ht * 0.5) continue;
    const primary = Math.abs(d);
    // cross-axis gap: 0 when intervals overlap
    const [a0, a1, b0, b1] = horiz ? [cur.top, cur.bottom, c.top, c.bottom] : [cur.left, cur.right, c.left, c.right];
    const gap = Math.max(0, Math.max(a0, b0) - Math.min(a1, b1));
    const off = Math.abs((horiz ? cy(c) - cy(cur) : cx(c) - cx(cur)));
    const score = primary + gap * 4 + off * 0.5;
    if (score < bestScore) { bestScore = score; best = c.id; }
  }
  return best;
}
