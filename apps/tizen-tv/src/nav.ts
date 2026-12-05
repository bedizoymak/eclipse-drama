import { pickNext, type Dir, type R } from './spatial';
const DIRS: Record<number, Dir> = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' };
export const focusables = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('.f')).filter((e) => e.offsetParent !== null);
export function setFocus(el: HTMLElement | null) {
  if (!el) return;
  document.querySelectorAll('.f.focus').forEach((e) => e.classList.remove('focus'));
  el.classList.add('focus');
  el.dispatchEvent(new CustomEvent('tvfocus', { bubbles: true }));
}
export const focused = () => document.querySelector<HTMLElement>('.f.focus');
export function move(root: HTMLElement, code: number): boolean {
  const dir = DIRS[code]; if (!dir) return false;
  const cur = focused(); const list = focusables(root);
  if (!cur || !list.includes(cur)) { setFocus(list[0]); return true; }
  const rects: R[] = list.map((e, i) => { const r = e.getBoundingClientRect(); e.dataset.i = String(i); return { id: String(i), left: r.left, top: r.top, right: r.right, bottom: r.bottom }; });
  const c = rects[list.indexOf(cur)]; const id = pickNext(c, rects, dir);
  if (id != null) setFocus(list[Number(id)]);
  return true;
}
