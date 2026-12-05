export const K = { ENTER: 13, LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, BACK: 10009, ESC: 27, BACKSPACE: 8, PLAY: 415, PAUSE: 19, PLAYPAUSE: 10252, FF: 417, RW: 412, STOP: 413, RED: 403, GREEN: 404, YELLOW: 405, BLUE: 406 };
const TV_KEYS = ['MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaFastForward', 'MediaRewind', 'MediaStop', 'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue', 'Info'];
/** Registers media/color keys with the Tizen runtime (no-op in a normal browser). */
export function registerTvKeys() {
  try { const tv = (window as any).tizen?.tvinputdevice; if (tv) for (const k of TV_KEYS) { try { tv.registerKey(k); } catch { /* unsupported on this model */ } } } catch { /* */ }
}
export function exitApp() { try { (window as any).tizen?.application.getCurrentApplication().exit(); } catch { /* browser */ } }
