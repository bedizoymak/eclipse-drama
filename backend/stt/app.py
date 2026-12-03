"""Speech-to-text worker (faster-whisper, fully local). No translation to Turkish happens here any more -
that is done by the context-aware LLM pipeline in the backend.

POST /transcribe   {"file": "library/<drama>/e001.mp4", "model": "small", "language": null, "prompt": null}
  -> {"language": "zh", "duration": 236.1, "model": "small", "secs": 41.2,
      "segments": [{"start": 1.2, "end": 4.0, "text": "<original language>"}],
      "english":  [{"start": 1.2, "end": 4.0, "text": "<whisper translate-to-English>"}] | null}   (null when source is English)
POST /retranscribe {"file": ..., "start": 10.0, "end": 14.5, "language": "en", "prompt": "Names: Leo, Vanja ...",
                    "beam": 8, "model": "small"}
  -> {"text": "...", "english": "..." | null, "language": "en"}   (re-decodes only that audio window)
GET  /  -> health
"""
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MEDIA = os.environ.get("MEDIA_DIR", "/media")
DEFAULT_MODEL = os.environ.get("WHISPER_MODEL", "small")
THREADS = int(os.environ.get("CPU_THREADS", "2"))
lock = threading.Lock()  # one decode at a time
_models = {}


def model(name):
    """Keeps at most one model in memory (models are downloaded on first use into the /models volume)."""
    if name not in _models:
        _models.clear()
        from faster_whisper import WhisperModel
        _models[name] = WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=THREADS)
    return _models[name]


def span(s):
    """Tight start/end from word timestamps (segment bounds can include long silences); cap at 8 s."""
    w = getattr(s, "words", None) or []
    a = w[0].start if w else s.start
    b = w[-1].end if w else s.end
    return round(a, 3), round(min(b, a + 8.0), 3)


def segs_to_list(segs):
    out = []
    for s in segs:
        text = s.text.strip()
        if not text:
            continue
        a, b = span(s)
        out.append({"start": a, "end": max(b, round(a + 0.3, 3)), "text": text})
    return out


def run(path, name, language, prompt):
    m = model(name)
    t0 = time.time()
    segs, info = m.transcribe(path, task="transcribe", language=language, initial_prompt=prompt,
                              vad_filter=True, beam_size=5, word_timestamps=True)
    lang = info.language
    original = segs_to_list(segs)
    english = None
    if lang != "en":
        esegs, _ = m.transcribe(path, task="translate", language=lang, initial_prompt=None,
                                vad_filter=True, beam_size=5, word_timestamps=True)
        english = segs_to_list(esegs)
    return {"language": lang, "duration": round(info.duration, 2), "model": name,
            "secs": round(time.time() - t0, 1), "segments": original, "english": english}


def rerun(path, name, start, end, language, prompt, beam):
    m = model(name)
    clip = [max(0.0, float(start) - 0.4), float(end) + 0.4]
    segs, info = m.transcribe(path, task="transcribe", language=language, initial_prompt=prompt,
                              vad_filter=False, beam_size=int(beam or 8), clip_timestamps=clip,
                              condition_on_previous_text=False)
    text = " ".join(s.text.strip() for s in segs).strip()
    lang = language or info.language
    english = None
    if lang != "en":
        esegs, _ = m.transcribe(path, task="translate", language=lang, vad_filter=False,
                                beam_size=int(beam or 8), clip_timestamps=clip, condition_on_previous_text=False)
        english = " ".join(s.text.strip() for s in esegs).strip()
    return {"text": text, "english": english, "language": lang}


def safe_path(rel):
    rel = os.path.normpath(rel)
    path = os.path.join(MEDIA, rel)
    if rel.startswith("..") or os.path.isabs(rel) or not os.path.isfile(path):
        return None
    return path


class H(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._send(200, {"ok": True, "model": DEFAULT_MODEL, "loaded": list(_models)})

    def do_POST(self):
        if self.path not in ("/transcribe", "/retranscribe"):
            return self._send(404, {"error": "not found"})
        try:
            req = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
            path = safe_path(req["file"])
            if not path:
                return self._send(400, {"error": "bad file"})
            name = req.get("model") or DEFAULT_MODEL
            with lock:
                if self.path == "/transcribe":
                    out = run(path, name, req.get("language"), req.get("prompt"))
                else:
                    out = rerun(path, name, req["start"], req["end"], req.get("language"), req.get("prompt"), req.get("beam"))
            self._send(200, out)
        except Exception as e:  # noqa: BLE001
            self._send(500, {"error": str(e)[:300]})

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8000), H).serve_forever()
