# Eclipse Drama backend (private, single user)

Requires Node >= 22.5 (built-in `node:sqlite`) and `ffmpeg`/`ffprobe`.

    npm ci
    npm start                # first run prints where the generated ACCESS_PASSWORD is stored (data/secrets.json)
    node --test test/        # end-to-end tests (spawns the server, real ffmpeg)

* **Auth**: one password -> `POST /auth/login` -> bearer token (1 year). Media/poster URLs are short-lived HMAC-signed links.
* **Admin / library panel**: open `http://<server>:8080/admin`, log in with the same password.
* **Imports** (`POST /imports`): persistent queue (SQLite, survives restarts), statuses `queued -> fetching -> extracting -> validating -> importing -> done|failed`,
  per-episode retry with exponential backoff, manual "retry failed", duplicate detection (normalized URL, source id, title + episode count; `skip`/`merge`).
  Every episode is normalized to a streamable H.264/AAC `.mp4` (+faststart, stream-copied when already compatible) with thumbnail and duration.

## Server series queue

**Bağlantıdan dizi ekle** uses the authenticated `POST /series-imports` endpoint with
`{ "url": "...", "rightsConfirmed": true }`. It accepts series catalog pages from
Mini Dizi İzle and Shortizle for content you have rights to download and publish.
It discovers ordered episode links, uses each page’s regular player, matches the
active source in FetchV, verifies audio and duration, and publishes after all
episodes are ready. It stops on DRM or blocked playback and backs off on rate limits.

On the Windows server run `npx playwright install chromium` once and set
`SERIES_FETCHV_DIR` to the installed FetchV 4.0.4 directory. A backend running
directly on Windows can execute the browser worker in the logged-in desktop session.
For a separate backend, set a dedicated random `SERIES_WORKER_TOKEN` on both hosts,
set `ECLIPSE_SERIES_SERVER` to the HTTPS address in the Windows `.worker.env`, and
run `npm run series-worker` on Windows. The worker opens its own temporary browser
profile, pulls one leased episode at a time and transfers at most 90 MiB per file.
No inbound Windows port or admin password is required. Secrets and the FetchV
package stay outside git. The default Docker stack can still serve and import local
files; the browser runs separately on Windows.

To keep a site confirmation made by the user in the worker's Shortizle session,
set `FETCHV_SHORTIZLE_PROFILE` to a dedicated Chromium profile directory on
Windows. Open the same profile with `fetchv-episode.mjs <episode-url> --setup`
and complete the site's confirmation manually. The setup closes after playback
is observed. Run setup before enabling the profile in the scheduled worker to
avoid launching two Chromium processes on the same profile. Mini Dizi İzle
continues to use temporary profiles.

The Windows worker can optionally test browser reuse with
`SERIES_REUSE_BROWSER=1`. It keeps the browser between episodes, opens fresh
episode and task tabs, and closes the browser after two idle minutes. Leave the
flag unset to keep the default isolated-browser workflow.

## Authorization gate for the legacy imports API
Only content you are entitled to use is imported. Adapters (`lib/adapters.mjs`):

| adapter | accepts | authorization |
|---|---|---|
| `folder` | `folder:<name>` under `INBOX_DIR`/`IMPORT_ROOTS` (your NAS/disk) | local = yours |
| `archive.org` | `https://archive.org/details/<id>` | item must declare a CC/public-domain license, otherwise you must confirm rights |
| `direct` | `.mp4/.m4v/.mov/.webm/.m3u8` URLs | Blender/Wikimedia hosts auto-authorized; otherwise you must confirm rights |
| `generic-page` | pages with plain `<video>/<source>/JSON-LD` media | page must declare a license, otherwise you must confirm rights; respects `robots.txt` |

Always refused (user confirmation cannot override): DRM / `EXT-X-KEY` encrypted HLS, signed/tokenized URLs, `blob:` players, login or anti-bot walls
(HTTP 401/403/429, Cloudflare challenge — never bypassed), `robots.txt` disallows, and hosts that re-serve content ripped from commercial
short-drama apps (e.g. dramadizilerim*.com, DramaBox, ReelShort, ShortMax, NetShort ...). The rights decision is stored per drama (`rights_level`, `rights_note`).

### Writing a new adapter
Implement `{id,name,canHandle,fetchMetadata,listEpisodes,validateAuthorization,resolveStream}` (see the header of `lib/adapters.mjs`) and add it to `ADAPTERS`
before `generic-page`. Return `{authorized:false}` for anything you cannot positively show to be authorized.

## Deployment notes
* Set `PUBLIC_BASE_URL` to the address your phone uses (LAN IP, or a Tailscale/Cloudflare-tunnel hostname). Use HTTPS when exposed beyond your LAN (iOS App Transport Security blocks plain HTTP except local-network exceptions configured in the app).
* Docker: `ACCESS_PASSWORD=... docker compose up -d`.

## AI subtitle pipeline (context-aware, series level)

`lib/subpipeline.mjs` turns the audio of a series into Turkish subtitles while treating the drama as **one continuous story**:

| stage | what happens | stored in (SQLite) |
|---|---|---|
| transcribe | faster-whisper (`stt/`): original language + Whisper's English rendering, word-tight timestamps. Every run is kept. | `sp_runs`, `sp_raw` (immutable) |
| correct | LLM fixes ASR errors line by line using the series memory, retrieved earlier dialogue (FTS5) and the previous lines. Doubtful lines are **re-decoded from the audio** (`/retranscribe`) and adjudicated. Implausible output falls back to the raw line. | `sp_corrected` (English) |
| memory | LLM emits *deltas* (characters, relations, speech style, glossary, forms of address, episode summary, rolling "story so far"); they are merged, never replacing earlier facts. A snapshot "after episode N" is stored. | `sp_memory`, `sp_fts` |
| translate | LLM English → Turkish with memory, fixed Turkish renderings and previous pairs. | `sp_translated` |
| review | second LLM pass + deterministic QC (numbers, names, length ratio, reading speed, untranslated text); a failing line gets a focused single-line repair, otherwise it is flagged. | `sp_final` |
| publish | WebVTT with the original timestamps; attached as `TR (AI)`. A manually uploaded Turkish subtitle is **not** overwritten until you press *Onayla* (the manual file is backed up). | `episodes.subtitles` |

Episodes of a drama are processed strictly in order (each starts from the previous memory snapshot). The queue is the `sp_episode` table, so a restart resumes where it stopped; every stage is idempotent. *Regenerate* (panel: "Yeniden üret") can restart one episode from any stage without touching raw Whisper data or the context of the earlier episodes; later episodes are marked "bağlam eski" (stale).

### Provider configuration (`.env` on the server; keys never go to git)

```
LLM_PROVIDER=ollama            # ollama | openai (any OpenAI-compatible endpoint) | anthropic
LLM_BASE_URL=http://eclipse-llm:11434
LLM_MODEL=gemma3:4b            # default model; per stage: LLM_MODEL_CORRECT / _TRANSLATE / _REVIEW / _MEMORY
LLM_API_KEY=                   # for openai/anthropic
WHISPER_MODEL=small            # small | medium | large-v3 ...
```
Every call is metered (`ai_usage`: tokens in/out, ms, failures, raw reply) so models can be compared. `GET /subtitle-ai/config` shows the active setup (never the key); `GET /dramas/:id/subtitle-ai` shows per-episode status and usage; the admin panel shows the same plus a side-by-side QA table (raw → corrected → draft → final).

Tests: `node --test test/` (the pipeline logic is tested with deterministic fake Whisper/LLM servers). Real-model measurements are produced with `eval/run-episodes.mjs` and `eval/report.mjs`; their outputs contain dialogue of private content and are git-ignored.
