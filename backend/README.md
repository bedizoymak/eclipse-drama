# Eclipse Drama backend (private, single user)

Zero npm dependencies. Requires Node >= 22.5 (built-in `node:sqlite`) and `ffmpeg`/`ffprobe`.

    node server.mjs          # first run prints where the generated ACCESS_PASSWORD is stored (data/secrets.json)
    node --test test/        # end-to-end tests (spawns the server, real ffmpeg)

* **Auth**: one password -> `POST /auth/login` -> bearer token (1 year). Media/poster URLs are short-lived HMAC-signed links.
* **Admin / library panel**: open `http://<server>:8080/admin`, log in with the same password.
* **Imports** (`POST /imports`): persistent queue (SQLite, survives restarts), statuses `queued -> fetching -> extracting -> validating -> importing -> done|failed`,
  per-episode retry with exponential backoff, manual "retry failed", duplicate detection (normalized URL, source id, title + episode count; `skip`/`merge`).
  Every episode is normalized to a streamable H.264/AAC `.mp4` (+faststart, stream-copied when already compatible) with thumbnail and duration.

## Authorization gate (not optional)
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
