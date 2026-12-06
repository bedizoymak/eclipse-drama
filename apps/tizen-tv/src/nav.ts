import { pickNext, type Dir, type R } from './spatial';
const DIRS: Record<number, Dir> = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' };
export const focusables = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('.f')).filter((e) => e.offsetParent !== null);
let cur: HTMLElement | null = null;
export function setFocus(el: HTMLElement | null) {
  if (!el) return;
  if (cur && cur !== el) cur.classList.remove('focus');
  document.querySelectorAll('.f.focus').forEach((e) => { if (e !== el) e.classList.remove('focus'); });
  cur = el; el.classList.add('focus');
  el.dispatchEvent(new CustomEvent('tvfocus', { bubbles: true }));
}
export const focused = () => (cur && cur.isConnected && cur.classList.contains('focus') ? cur : document.querySelector<HTMLElement>('.f.focus'));

/** Nearest focusable sibling inside the same horizontal track (no layout reads). */
function trackStep(el: HTMLElement, dir: Dir): HTMLElement | null | undefined {
  const track = el.parentElement; if (!track || !track.classList.contains('track')) return undefined;
  let n: Element | null = el;
  do { n = dir === 'right' ? n.nextElementSibling : n.previousElementSibling; } while (n && !(n as HTMLElement).classList.contains('f'));
  return n as HTMLElement | null;
}

export function move(root: HTMLElement, code: number): boolean {
  const dir = DIRS[code]; if (!dir) return false;
  const c0 = focused();
  // Fast path: left/right inside a carousel row is pure DOM order, no geometry needed.
  if (c0 && (dir === 'left' || dir === 'right')) { const n = trackStep(c0, dir); if (n) { setFocus(n); return true; } if (n === null) return true; }
  const list = focusables(root);
  if (!c0 || !list.includes(c0)) { setFocus(list[0]); return true; }
  // Read every rect in one pass (no DOM writes in between → a single layout).
  const rects: R[] = list.map((e, i) => { const r = e.getBoundingClientRect(); return { id: String(i), left: r.left, top: r.top, right: r.right, bottom: r.bottom }; });
  const id = pickNext(rects[list.indexOf(c0)], rects, dir);
  if (id != null) setFocus(list[Number(id)]);
  return true;
}
