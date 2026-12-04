---
inclusion: always
---

# Architecture and Aggregation Rules — Mixtape Resurrection

## General Principles

- Keep an **Offline-First** approach in the PWA frontend (IndexedDB + LZ-String compression for sharing lightweight payloads when applicable).
- Use **FastAPI (Python)** for the REST API and Side B recommendation engine, and **React / Next.js (or Vite + React) + Tailwind CSS** for the retro-tactile interface.

## Multi-Source Aggregator and Graceful Degradation

- Run queries in parallel with a short *timeout* of **1.5s to 2s** per source.
- Search source priority: SoundCloud (primary), Deezer and iTunes Search API, Jamendo and Audius. Spotify is post-MVP (optional/quota; API restrictions for new apps and developer-terms limits on ML use). The MVP dataset does not use Spotify-derived data for training. The `Source` enum and `SOURCE_PRIORITY` in code keep `Spotify` and `Dataset`.
- The local dataset (CSV/JSON; S3/Parquet optional) is not a search source, because its rows have no playable URL. It has three roles: enriching `audio_features` on search results, estimating the mood of Side A and live Side B tracks, and supplying Side B catalog-fallback candidates. Each fallback candidate must then be resolved to a playable track through the external sources.
- Side B is live-first: tracks found through external catalog lookups (Deezer related artists, top tracks and charts; Audius trending; iTunes artist search with a credit check) are the primary source, marked `origin: "live"` on the Side B entry. The local dataset, when present, enriches `audio_features`, is the base for estimating the mood of live tracks, and is the catalog fallback (`origin: "catalog"`) when live tracks cover too little of the side or live fails. Without a dataset Side B is live-only. Live lookups follow the same per-source timeout and silent-skip rules, share a TTL/LRU cache with a per-request request cap, and every Side B track is playable with a `source_badge`.
- On errors (`401`, `403`, `429`) or *timeouts*, skip the source silently without showing errors to the user or blocking the flow.
- Keep only playable tracks: the aggregator discards tracks whose `playback.type` is `external_only` and tracks without a valid stream/preview URL.
- Always include `source_badge` (e.g., `via SoundCloud`, `via Deezer`, `via iTunes`) on every normalized track.

## Base Track Contract (`Track`)

- Every track must normalize to `track_id`, `source`, `source_badge`, `title`, `artist`, `album_art_url`, `duration_sec`, `playback` (`type` and `url`), `tags`, and `audio_features` (`energy`, `valence`, `tempo`).
- `audio_features` (`energy`, `valence`, `tempo`) may be `null` until the Phase 2 dataset supplies features. Phase 2 enrichment fills it from the dataset, and Side B logic must handle `null`.
- `source` uses the display values `SoundCloud`, `Spotify`, `Deezer`, `iTunes`, `Jamendo`, `Audius`, `Dataset`. `source_badge` is `"via " + source`.
- `playback.type` is serialized lowercase: `stream | preview | embed | external_only`. `external_only` exists in the model, but the aggregator discards those tracks.
- `track_id` is globally unique, in the form `<prefix>_<native_id>` (for example `sc_9847123`, `dz_3135556`, `it_1234`), so it can be resolved through `POST /tracks/resolve`. The prefix is lowercase and comes from a fixed set: `sc` SoundCloud, `sp` Spotify, `dz` Deezer, `it` iTunes, `jm` Jamendo, `au` Audius, `ds` Dataset. Parsing splits on the first `_`.
- `danceability` is a dataset-only feature and is not part of the `Track` contract.
- Side B entries wrap a `Track` and add `explainability_note` (string), as required by FR-03, `origin` (`live | catalog`), and the detected `language` (string | null). Neither `origin`, `language`, nor `explainability_note` is part of the base `Track` contract.

## Deployment

- The backend runs on Render as a free web service, defined by `render.yaml` at the repository root (`rootDir: backend`). The blueprint deploys only the backend. Nothing has been deployed with it yet.
- Build: `pip install --upgrade pip && pip install .`, which reads `backend/pyproject.toml`. `backend/requirements.txt` is not used for deployment.
- Start: `uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --no-access-log`. There is no access log on purpose: it would record client IPs and the search queries that travel in the URL. The app's own logs contain neither.
- `GET /health` (and `HEAD /health`) answers a constant `{"status": "ok"}`. It touches no app state, source or database, and is exempt from rate limiting. It is the `healthCheckPath`.
- CORS origins come from `ALLOWED_ORIGINS`, a comma-separated or JSON list. It wins over `CORS_ORIGINS`, and a warning is logged when both are set. CORS never allows credentials.
- The audio-features dataset is not in git, and it is optional. It can ship as a Render Secret File named `dataset.csv`, read through `DATASET_PATH=/etc/secrets/dataset.csv` (verify against Render's docs that Secret Files are mounted under `/etc/secrets`). With it Side B is hybrid. Without it (or when it fails to load) the app still starts, `/search` and `/tracks/resolve` work, and Side B runs live-only: live tracks only, no catalog fallback, and an empty list with a `reason` when live finds nothing. `dataset_unavailable` is reserved and no longer returned.
- Deploys are manual (`autoDeploy: false`). `PYTHON_VERSION` is `3.11.2` (verify that Render accepts it).

## Rate limiting

- Per-IP limiting, in memory and per process, in `app/net/`. It is a FastAPI dependency (`rate_limit(group)`) on each limited route. The free Render plan runs one instance, so per-process counters are enough.
- The client IP is proxy-aware. With `TRUSTED_PROXY_HOPS=N` (0-3, default 0) the app trusts the last N proxies and takes the `X-Forwarded-For` entry at index `len(entries) - N`: the rightmost-trusted rule. Entries to its left are written by the client and are ignored. With 0 the socket address is used. Render sets 1 (verify how Render builds `X-Forwarded-For` before relying on it). IPv6 addresses are bucketed by /64.
- Buckets are keyed by `HMAC-SHA256(random per-process key, ip)` plus the group. No raw IP is stored or logged.
- Route groups and default limits, in requests per minute: `search` 60 (`GET /search`), `resolve` 30 (`POST /tracks/resolve`), `side_b` 10 (`POST /recommend-side-b`), `replace` 30 (`POST /recommend-side-b/replace`), `telemetry` 120 (`POST /telemetry`). Each is set by `RATE_LIMIT_<GROUP>_PER_MIN` (1-1000), and `RATE_LIMIT_ENABLED=false` turns it off.
- Over the limit the answer is `429 {"detail": "Too many requests"}` with `Retry-After`. Allowed requests carry `X-RateLimit-Limit` and `X-RateLimit-Remaining`.
- This limiter complements the upstream caps (per-source timeouts, the live request cap and the live cache). It protects the API, and they protect the external sources.

## Anonymous telemetry

- Anonymous usage events go to a DynamoDB table through boto3. The write runs in a FastAPI `BackgroundTasks` task after the response is sent, so it never adds latency and never changes a response. Every failure is swallowed and counted, and at most one WARNING per minute is logged with the error class only.
- Events: `side_b_generated` and `track_replaced` (recorded by the backend while it serves those endpoints), and `track_played` and `tape_shared` (reported by the frontend through `POST /telemetry`).
- Privacy: only attributes in an allow-list (`ATTRIBUTES` in `app/telemetry/items.py`) are stored. Events hold enums, counts, rounded numbers, language codes and `track_id`s. Never an IP, header, user agent, URL, title, artist name, free text, contact data or session id. The sort key holds a random UUID that links nothing.
- Opt-out: the request header `X-Cassette-Telemetry: off`, `Sec-GPC: 1` or `DNT: 1` stops the server from recording anything for that request. The frontend sends the first header when the user turns the toggle off in the Library drawer, and sends no `/telemetry` events at all. The browser's GPC or DNT setting overrides the toggle. The test build sends nothing.
- When telemetry is off (`TELEMETRY_ENABLED=false`, or no `TELEMETRY_TABLE` or `AWS_REGION`) the app uses a no-op `NullTelemetryStore`. A DynamoDB store that finds no AWS credentials on first use turns itself off too. Nothing calls AWS at startup.
- The table is designed to stay inside the DynamoDB Always Free tier: keys `pk` and `sk` (strings), provisioned capacity 5 RCU / 5 WCU, table class STANDARD, TTL on `expires_at` (180 days by default), a write guard of 4 writes per second (`TELEMETRY_MAX_WRITES_PER_SEC`), and items kept under 1 KB so each write costs one write unit. Check the current AWS Free Tier page for the allowance.
- Credentials are never read by app code and never committed. boto3 finds them in its standard chain, and the IAM user may only `dynamodb:PutItem` on the table.
- **Telemetry is not tape storage.** Tapes and their track metadata stay on the device (IndexedDB). Remote tape CRUD remains post-MVP.
