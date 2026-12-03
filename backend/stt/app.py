"""Speech-to-text + translation worker (open-source models, runs fully on this server).
POST /transcribe {"file": "library/<drama>/e001.mp4"} -> {"language": "zh", "vtt": "WEBVTT..."}
Turkish audio is transcribed as-is; English is translated en->tr; any other language is first
translated to English by Whisper, then en->tr (Argos Translate)."""
import json, os, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MEDIA = os.environ.get("MEDIA_DIR", "/media")
MODEL_NAME = os.environ.get("WHISPER_MODEL", "small")
THREADS = int(os.environ.get("CPU_THREADS", "2"))
lock = threading.Lock()  # one transcription at a time
_model = None


def model():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel
        _model = WhisperModel(MODEL_NAME, device="cpu", compute_type="int8", cpu_threads=THREADS)
    return _model


def ts(t):
    ms = int(round(t * 1000))
    return "%02d:%02d:%02d.%03d" % (ms // 3600000, ms // 60000 % 60, ms // 1000 % 60, ms % 1000)


def to_tr(text):
    import argostranslate.translate as tr
    return tr.translate(text, "en", "tr")


def span(s):
    """Tight start/end from word timestamps (segment bounds can include long silences); cap at 8 s."""
    w = getattr(s, "words", None) or []
    a = w[0].start if w else s.start
    b = w[-1].end if w else s.end
    return a, min(b, a + 8.0)


def run(path):
    m = model()
    segs, info = m.transcribe(path, task="transcribe", vad_filter=True, beam_size=3, word_timestamps=True)
    lang = info.language
    if lang == "tr":
        cues = [(*span(s), s.text.strip()) for s in segs]
    elif lang == "en":
        cues = [(*span(s), to_tr(s.text.strip())) for s in segs]
    else:
        segs, _ = m.transcribe(path, task="translate", language=lang, vad_filter=True, beam_size=3, word_timestamps=True)
        cues = [(*span(s), to_tr(s.text.strip())) for s in segs]
    out = ["WEBVTT", ""]
    for a, b, t in cues:
        if t:
            out += ["%s --> %s" % (ts(a), ts(max(b, a + 0.3))), t, ""]
    return lang, "\n".join(out), len(cues)


class H(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._send(200, {"ok": True, "model": MODEL_NAME})

    def do_POST(self):
        if self.path != "/transcribe":
            return self._send(404, {"error": "not found"})
        try:
            req = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
            rel = os.path.normpath(req["file"])
            path = os.path.join(MEDIA, rel)
            if rel.startswith("..") or os.path.isabs(rel) or not os.path.isfile(path):
                return self._send(400, {"error": "bad file"})
            with lock:
                lang, vtt, n = run(path)
            self._send(200, {"language": lang, "vtt": vtt, "cues": n})
        except Exception as e:  # noqa: BLE001
            self._send(500, {"error": str(e)[:300]})

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8000), H).serve_forever()
