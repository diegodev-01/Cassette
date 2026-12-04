**TL;DR:** Cassette is a tactile, retro mixtape PWA built under tight third-party API limits. It has no heavy ML model and stores no tapes on a server. You build Side A by searching several music sources at once. A content-based engine then generates Side B and explains every pick. Each source gets a 1.75 s timeout and can fail without the user noticing. Tapes live on the device, and you share them as a link, QR code, or NFC tag. This post covers the architecture, the live-first engine, the retro UI, a Render setup with per-IP rate limiting, anonymous telemetry on DynamoDB with an opt-out toggle, how I built it with Kiro using specs and steering, and what is still unresolved. It ends with a question about the share-link size budget.

You assemble **Side A** by searching several music sources at the same time. The app generates **Side B** and tells you why it picked each song. Everything runs on a tape deck you can click, flip, and rewind. Tapes are stored on the device (offline-first), and you share them by link, QR code, or NFC.

The backend is FastAPI (Python 3.11 or newer). The frontend is a PWA built with React 19, Vite 8, TypeScript, and Tailwind v4.

Two honest caveats up front:

- **Nothing is deployed yet.** The repo has a Render Blueprint for the backend and code that can write anonymous usage events to DynamoDB. Neither has run against a real Render or AWS account. Unit tests and fakes cover that code, and the vendor-specific points are marked "verify".
- **Some numbers come from checks I ran by hand.** The layout, accessibility, and share-size figures were recorded in the project's design notes, but the scripts that produced the layout and accessibility numbers were throwaway and are not in the repo. Where I have no measurement, I give no figure.

## Architecture on one page

The backend exposes six endpoints:

- `GET /search`: multi-source search for building Side A.
- `POST /tracks/resolve`: takes a set of `track_id` values and returns the tracks with fresh playback URLs.
- `POST /recommend-side-b`: generates Side B.
- `POST /recommend-side-b/replace`: replaces a single Side B track.
- `POST /telemetry`: accepts anonymous usage events from the frontend (see the telemetry section).
- `GET /health`.

Inputs are validated at the API boundary:

- `/search`: `q` is 1 to 200 characters (at least one must not be whitespace), and `limit` is 1 to 50.
- `/tracks/resolve`: 1 to 100 ids. An id that doesn't match the pattern returns 422. The endpoint runs at most 5 concurrent lookups and applies a default deadline of 8 s. The client sends ids in batches of 50.
- `/recommend-side-b`: 1 to 100 tracks in Side A, `max_side_sec` between 60 and 2700, and up to 300 `exclude_track_ids`.
- `/telemetry`: a strict body of at most 1024 bytes. Unknown fields, free text, and oversized bodies are rejected (422 and 413).

```text
PWA (React)                    FastAPI
+--------------+   /search     +--------------------------+
| Deck         |-------------->| aggregator               |
| Workbench    | /tracks/      |  asyncio.gather          |-> Deezer, iTunes, Audius
| Share/Studio |   resolve     |  1.75 s timeout / source |-> SoundCloud, Jamendo
|              |               |  dedup + priority        |    (with credentials)
| IndexedDB    | /recommend-   +--------------------------+
+--------------+   side-b      | recommender              |-> live (Deezer/Audius/iTunes)
                  (+/replace)  |  live-first + fallback   |-> local catalog (FAISS)
                               +--------------------------+
```

### Where it runs, and where it doesn't yet

**Backend.** `render.yaml` is a Render Blueprint for a free web service named `cassette-api` (`rootDir: backend`). The build is `pip install --upgrade pip && pip install .`, which reads `pyproject.toml`. The start command is `uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --no-access-log`. I turned the access log off on purpose: it would record client IPs and the search queries that travel in the URL. The health check, `GET /health`, returns a constant answer and touches no source, database, or app state, so a dependency outage can't fail it. CORS origins come from `ALLOWED_ORIGINS`, and `autoDeploy` is false, so a push can't change production by itself. This is configuration only. Nothing in the repo shows a live deployment.

**Frontend.** There is no hosting config, and hosting is undecided. The backend needs its origin in `ALLOWED_ORIGINS`, and the frontend build reads the API address from `VITE_API_BASE_URL`.

**Dataset.** The audio-features dataset is not in git. The app reads a local CSV or JSON file named by `DATASET_PATH` once at startup. On Render the plan is a Secret File that `DATASET_PATH` points to (verify against Render's docs that Secret Files are mounted under `/etc/secrets`). If the file is missing or broken, the loader logs a warning and returns no rows. The API still starts, `/search` and `/tracks/resolve` work, and Side B answers `reason: dataset_unavailable`.

**S3 is a reserved hook, not a feature.** `DATASET_S3_BUCKET` and `DATASET_S3_KEY` exist in the settings, and nothing reads them. Loading the dataset from S3 is an optional task (2.1b) that is still unchecked, and there is no Parquet code. The only AWS service the code uses today is DynamoDB, for anonymous telemetry (see below).

### The `Track` contract

Every source is normalized into one `Track` model. I wrote this contract before any adapter, and every layer reads it:

```text
Track {
  track_id:       "{prefix}_{native_id}"      // sc_9847123, dz_3135556, it_1234
  source:         SoundCloud | Spotify | Deezer | iTunes | Jamendo | Audius | Dataset
  source_badge:   "via " + source             // derived, never set by hand
  title, artist:  string
  album_art_url:  url | null
  duration_sec:   int
  playback:       { type: stream | preview | embed | external_only, url }
  tags:           string[]
  audio_features: { energy, valence, tempo } | null
}

SideBEntry {                                  // wraps a Track, adds three fields
  track:                Track
  explainability_note:  string
  origin:               live | catalog
  language:             string | null         // ISO 639-1, null when unknown
}
```

Four rules matter throughout:

- `source_badge` is always `"via " + source`.
- `track_id` carries a fixed lowercase prefix per source: `sc`, `sp`, `dz`, `it`, `jm`, `au`, or `ds`, then `_` and the native id. The prefix must match the source. The backend and the frontend each validate the same pattern, `^(sc|sp|dz|it|jm|au|ds)_[A-Za-z0-9]{1,64}$`.
- Only `stream` and `preview` playback types survive. The `embed` and `external_only` types exist in the model, but the aggregator drops anything that can't be played.
- `audio_features` can be `null` until the dataset fills it in, so the Side B code has to handle `null`. `danceability` exists only in the dataset and is not part of `Track`.

Deezer and iTunes return previews, while Audius returns full streams.

### The multi-source aggregator

Deezer, iTunes, and Audius need no key. SoundCloud and Jamendo take part only when credentials are configured, and I haven't checked their request shapes against the live APIs. The query to all sources runs in parallel with `asyncio.gather`. Each source has a timeout of **1.75 s**, set by `SOURCE_TIMEOUT_SEC` and limited to the range 1.5 to 2.0 s.

When a source fails, times out, or returns an HTTP error, the user sees nothing. That source contributes no results. Operators still get a trail: every skipped source writes **one INFO line** with the source and the reason (timeout, HTTP code, or exception type), without URLs or queries. "Silent to the user" doesn't mean "invisible in the logs".

Duplicates are detected with a normalized (artist, title) key: NFKC, casefold, spaces and punctuation removed, and suffixes such as `(feat. ...)` or `- 2011 Remaster` dropped. When two sources have the same song, the higher-priority source wins. The order is SoundCloud, Spotify, Deezer, iTunes, Jamendo, Audius, and finally the local dataset. Spotify is a reserved identifier in the contract. There is no adapter and no integration.

## Tactile retro UX and a low-scroll layout

### Hardware realism with CSS only

The deck looks like a physical device without heavy images or runtime filters:

- The brushed metal and the grain are CSS, with a static data URI for the noise. Only `transform` and `opacity` are animated, and no animated element carries a filter.
- The display uses VT323, a VFD-style font hosted locally.
- LEDs tell on from off by **shape**, not only by color: a filled disc is on and a ring is off.
- The cassette is an SVG. Each tape reel's radius grows with the **square root** of the tape it holds, on top of a fixed hub radius.
- A contrast unit test reads the color tokens straight from `index.css`. One caveat: not every text reaches 4.5:1 in every state. Disabled "Add" buttons sit at 3.8:1 and are exempt because they are inactive controls.

### Console layout

The goal was a screen that doesn't force page scrolling at common sizes.

**Desktop (1024 px and up).** A two-column grid: the Deck (`11fr`) and a Workbench (`9fr`) with tabs for Side A, Side B, and Studio. Below that width the telemetry readout shrinks to one compact VFD line. The `useLayoutMode` hook picks the mode with `matchMedia` at the same cutoffs as Tailwind (768 and 1024 px), so the 1024 px threshold lives in three places: JS, Tailwind, and CSS.

**Mobile (under 768 px).** A bottom bar with Side A, Side B, Studio, Library, and Share. Studio and Share open as full-height sheets, and `main` scrolls inside itself, not the page.

**Tablet.** Page scroll is by design. At 768x1024 the page overflows by **651 px**, and I chose not to force the layout to fit.

Page overflow was **0 px** at 1280x720, 1280x800, 1366x768, 1440x900, 1920x1080, 1024x768, 414x896, 390x844, 375x667, and 360x740. I measured it in headless Chromium 151 with the API, audio, and cover art mocked and the service worker blocked. The scripts were throwaway, so you can't rerun these checks from the repo.

### The time bar and the unified Play/Pause

The 6 px progress bar is a `role="progressbar"` with `aria-valuetext`, so a screen reader announces text, not just a number.

Play and Pause are **a single key**. Its accessible name switches between "Play" and "Pause", and it has no `aria-pressed`. A button should either change its name **or** use `aria-pressed`, never both, or a screen reader says "Pause, pressed". Rewind and Fast-forward keep `aria-pressed`, because their names don't change.

### The share bar

Below the header sits a 34 px divider bar (28 px on mobile). It holds a status LED with a label ("Ready to share", "Too big to share", "Add a track to share", or "Fix the contact info"), a size indicator with a check, warning, or cross icon, the Copy link button, and the Share... button. The Share modal adds a card preview, a QR code as an **SVG** and as a **1024 px PNG**, `navigator.share` when available, quick links (Email, WhatsApp, Telegram, X) with a privacy note, an optional contact exportable as `.vcf`, and Web NFC.

The size meter warns from 850 characters (85% of the 1000 cap) and reads the size 250 ms after the last change. If the browser supports Web NFC, it also reports "fits" or "too big" against the 868-byte limit of an NTAG216 tag. Screen readers hear it only when the state changes, not on every new length.

Someone who opens a shared link sees an inline "Shared tape" card, with no modal. It shows the title, the format, and the track count of each side. After the user presses Open, the card stays so the contact's `.vcf` remains downloadable. If the link can't be read, the card says "This tape can't be opened."

### The share payload and an open problem

The tape travels in the URL fragment: `#s=` followed by the JSON compressed with LZ-String. The browser doesn't send the fragment to the server, so crawlers don't see it either. That also means a shared tape needs no server-side storage. The cost is size. The limits are:

- 1000 characters for the whole URL when generating a link.
- 2000 characters of fragment when parsing.
- 20,000 characters decompressed.
- Decoding **never throws**. Any broken input returns an error result.

Here is a real problem with no decision yet. The v2 tape design (more text fields) pushed the worst case from **985 to 1208** characters, over the 1000 cap. That worst case is a C-90 tape with 25 + 25 tracks, ASCII text at every maximum, and no contact, measured with a 24-character base URL. A 50-track tape with every text field empty already measures 862. Under v2, 63 tracks fit with the default design, 44 with typical text, and 27 with every text field full. Raising the cap, trimming fields, or limiting tracks is a product decision, and it is still open. The closing question of this post is about it.

### The customization studio

`TapeDesign` v2 defines a `shell` (the finish), a `label_template` (`classic_lined`, `minimal`, `retro_stripe`, or `typewriter_card`), and four typefaces. Text limits: J-Card text 30, sticker 20, spine 24, notes for each side 24, and a dedication of 80 characters over 4 lines. A migration from v1 exists. All text goes through the same sanitization: NFC normalization, removal of control and bidi characters, whitespace collapsing, and limits counted in code points, not UTF-16 units. The preview is live, so there is no Apply button. A "Preview side" radio group changes only the Studio preview, never playback or the design.

### Persistence in IndexedDB

The app uses `idb` with the `mixtape-resurrection` database at v1 and two stores: `tapes` and `track_meta`. Playback URLs are **never** persisted, because they expire. Parsing a saved tape doesn't throw either. Saving is explicit, with a confirmation before discarding changes.

The app was renamed Cassette, but the internal identifiers are still `mixtape-*` on purpose: renaming the database would orphan data already on users' devices. Open Graph previews are always generic, because crawlers can't see the URL fragment.

### Animation

Reels have inertia (400 ms to accelerate, 600 ms to brake, a base speed of 90 degrees/s), driven by `requestAnimationFrame` through refs, bypassing React state. The cassette flips in 3D in 650 ms. With `prefers-reduced-motion`, the reels are static and the flip is instant.

### Accessibility

The app has a `Dialog` primitive (focus trap, `inert` siblings, focus return, nested stack) and WAI-ARIA tabs with roving tabindex. In the headless Chromium pass, axe found no violations in the main view or the Share modal at the eleven sizes I tried, after two fixes (the share bar is now a landmark region, and the scrollable search results are focusable). axe can't judge `color-contrast` over gradients, so I measured text contrast separately. axe is not a project dependency, so this check isn't part of the test suite.

## The live-first recommendation engine

### First, the honest part: there is no trained model

There is no trained model, not from Spotify and not from anyone else. The engine is **content-based**. Each song is a 4-dimensional vector:

```text
[energy, valence, tempo_norm, danceability]
tempo_norm = clip((t - 60) / 140)
```

Search is exact, using FAISS `IndexFlatL2`. I chose L2 distance over cosine because cosine ignores magnitude. A calm song `[0.2, 0.2, 0.2, 0.2]` and an intense one `[0.8, 0.8, 0.8, 0.8]` have the same proportions, so cosine would treat them as identical. Under L2 they are far apart, which is what I want.

### The three intents

- **Same Vibe**: L2 distance to the Side A profile.
- **Deep Cut**: excludes the Side A artists, including multi-artist credits, which are split on `,`, `&`, ` x `, `feat.`, `ft.`, and `featuring`. It also applies a popularity penalty of 0.15. A track gets the "lesser-heard" note only when its popularity is below the median of tracks from its own source in the pool.
- **Plot Twist**: inverts the profile's valence and requires a contrast of at least 0.3. It skips the genre quotas, but the language and genre sources still shape its candidate pool.

There is a cap per artist: 2 tracks, or 1 in Deep Cut.

### Transitions and explanations

For Side B to sound like a tape and not a list sorted by distance, a BPM smoothing step reorders the tracks greedily and treats half-time and double-time as equivalent, so 70 and 140 BPM are neighbors. If the jump is 8 BPM or less, the note adds "Smooth transition from X to Y BPM.", followed by " (estimated)" if either tempo is an estimate.

The explanatory notes are built from templates and **rebuilt after the final ordering**, so a note never names a stale neighbor.

### The local dataset

`build_dataset.py` builds the catalog from public Deezer and Audius metadata. Here is what is real and what is estimated:

- **Real**: artist, title, duration, genre, BPM, and popularity (Deezer's rank or Audius's `play_count`).
- **Heuristic**: energy, valence, and danceability. They come from genre priors, tempo, Deezer's loudness, and Audius's mood and key, with a deterministic jitter of plus or minus 0.03. **They are not measurements.**

In my notes from a manual dataset rebuild (`design.md`), Deezer had no BPM for about 70% of its chart tracks, so tracks without a BPM are skipped by default. That is a one-off observation, not something the code measures or tests. Audius tracks often carry a BPM, but I have no figure for how often. Cleaning includes a double-tempo correction with `GENRE_BPM_RANGE`, a 1200 s duration filter, and a `feature_source` column on every row. My deeper rebuild produced 987 rows (949 built, 38 added by hand).

Spotify was left out because of the API restrictions for new apps and the developer terms, which limit use for ML. The dataset is for local testing only, not for redistribution.

### The estimation cascade

If a Side A song isn't in the catalog, it isn't discarded. Its vector is estimated with a cascade: **exact, then artist, then genre, then default**, with weights 1.0 / 0.75 / 0.5 / 0.25. The default tier contributes nothing once a better one exists. `profile_match` reports how well the profile is backed by data. Because of this, Side B works with any Side A.

### Genre affinity and quotas

With mood alone, results drifted across genres. A Slipknot + Dua Lipa Side A came back all pop, because one shared bucket of "same genre" let mood decide everything.

The fix was canonical genres with relationships between them, plus **proportional quotas** per Side A genre: a `MIN_GENRE_SHARE` of 0.15, allocation by largest remainder, redistribution of whatever goes unfilled, then related genres, and finally others. A mixed Side A now splits across its genres by weight. A synthetic test covers it: a half-metal, half-pop Side A gets 4 and 4 of 8 slots, even though the pop rows sit closer by mood.

The dataset is small, so a thin genre can run out. In the 987-row build, metal has 71 rows. When a genre runs out, its slots go to the other Side A genres first, and Side B continues with related and then other genres only when nothing is left.

### The evolution: from catalog to live-first

This is the central thread of the project.

1. **Mood only.** The local catalog was queried by similarity. When I generated several times, I saw many of the same tracks, because almost everything came from the same static catalog. I didn't record a measurement of this.
2. **"Discovery picks".** Random Deezer picks, up to 30% of Side B. A patch, no longer the current design.
3. **Inversion to live-first.** Tracks now come first from live sources: Deezer (related artists, top tracks, charts), Audius (trending, which includes its BPM), and iTunes (artist search with a credit check). Selection is a weighted random draw: weight `exp(-score / LIVE_TEMPERATURE)` with `LIVE_TEMPERATURE = 0.15`, and an injectable RNG so tests stay deterministic.
4. **The local catalog as a fallback.** It fills in when live tracks cover less than `min_fill` (0.85) of the side's duration (`max_side_sec`), or when live hits a timeout, a rate limit, an error, or an exception caught by the guard. The response reports `fallback_reason`, `source_mix`, and the `origin` of each track (`live` or `catalog`). In the UI, catalog tracks carry a "Catalog pick" pill. One known wrinkle: a share link carries no origin, so every Side B track on a received tape shows that pill.

If the entire external world goes down, the user still gets a Side B.

A note on offline behavior: the *recommendation* can run on the local dataset, but the *playable* output needs a network. Side B doesn't play offline. The service worker precaches the app shell and the label fonts, not audio, and the Player component (not the engine) enforces the "offline doesn't start playback" rule.

### The language pool

The selector offers 12 ISO codes plus "Any", the default. The detector is heuristic and adds no dependencies: script detection, then markers and stopwords for Latin script, then priors from tags. Known limits: Cyrillic is treated as `ru`, kanji-only text yields `zh`, and short titles can come back unknown.

The tiered policy is requested language (in), then unknown, then other language (out). The "out" tier enters only below `min_fill`. The response reports `language_mix` and `language_fallback`.

With a restricted pool, the live pool adds language-oriented sources: regional Deezer charts, Audius trending for the Latin genre, and iTunes searches by `genreTerm`. They complement the intent sources and share the request cap: at most 3 requests, and no more than one third of the budget left after the intent sources.

I checked the detector on a **hand-made fixture** of 74 cases that have a true language. It was right on 56 (76%), returned nothing on 15 (20%), and was wrong on 3 (4%). When it answers, it is right 95% of the time. The fixture is small and subjective, so read these numbers as a description of the rules, not a benchmark on real catalogs.

## Interactive Side B controls and performance

### Regenerate and Replace

**Regenerate** keeps an exclusion history for the session (capped at 300 ids) and does **not** reset it, so each new batch avoids the earlier ones. The history is cleared when Side A, the intent, or the languages change.

**Replace** swaps a single row. `POST /recommend-side-b/replace` computes a time budget: `max_side_sec` minus the sum of the other tracks. It returns 422 if the budget is 0 or less, or the index is out of range. It prefers candidates whose tempo is close to the neighbors', weighted by `exp(-gap / 15 BPM)`, and it uses half the request cap of a full generation. If nothing fits, it returns `no_replacement`. The playing track can't be replaced.

**Per-row Play** flips the deck and jumps to that track, saving the Side A position first.

### The player engine

- Two audio elements: one uses CORS with Web Audio, the other is a plain fallback with no source node. If a source doesn't return CORS headers, the audio keeps playing without the processing.
- The mechanical clicks, the hiss, and the fast-forward whistle are generated locally. The equalizer is visual only.
- Holding Rewind or Fast-forward scrubs plus or minus 2 s every 100 ms.
- **The 10-minute freshness rule.** Safari only allows `play()` inside a user gesture, so an expired URL can't be re-resolved right before playing. Instead, a URL counts as fresh for 10 minutes from `resolvedAt`, a timestamp that Side B results also get. A code comment puts the life of Deezer's signed preview tokens at about 15 minutes, which I have not measured. After a playback error, the URL is re-resolved **only once**.
- Offline, playback can't start.

### Performance and API limits

External services have limits, and the design starts from there. These are the defaults, and each can be changed with an environment variable:

- **TTL/LRU cache with single-flight**: two simultaneous requests for the same thing send one network request. The TTL is 300 s (`SIDE_B_LIVE_CACHE_TTL_SEC`) because a Deezer preview link lasts about 900 s according to a config comment (unmeasured), so a link cached just before it is served still has time left. The cache holds up to 512 entries (`SIDE_B_LIVE_CACHE_MAX_ENTRIES`).
- **A cap of 20 requests** per Side B (`SIDE_B_LIVE_REQUEST_CAP`, allowed range 8 to 40). Only *cache misses* count.
- **Discovery concurrency: 4.**
- **`LIVE_DEADLINE_SHARE` = 0.7** of the global 8 s deadline, which guarantees the local catalog at least 0.5 s.
- **Classified rate limits**: HTTP 429, iTunes 403, and Deezer error code 4 all count as "rate-limited", so the fallback triggers with the right reason.
- **Logs contain counts only**, never URLs or titles. `httpx` and `httpcore` are pinned at WARNING, because their URLs carry client IDs.

I haven't instrumented end-to-end latency yet, so this post gives no latency figures.

## Protecting a public API on a free tier

The API also has to protect itself, so each expensive route has a per-IP limit, kept in memory and per process. The free Render plan runs one instance, so that is enough. With several instances, each would allow the full limit.

- **Which address is the client?** In `X-Forwarded-For` each proxy appends the address it saw, so entries on the left may be written by the client. With `TRUSTED_PROXY_HOPS=N` the app takes the entry at index `len(entries) - N`, the rightmost trusted one. With 0 the header is ignored. If the header is too short or the entry isn't an IP, the socket address is used. The blueprint sets 1 for Render. How Render builds that header is still on my list to verify.
- **No raw IPs.** A bucket key is the HMAC-SHA256 of the address with a random per-process key that is never stored or logged. IPv6 addresses are bucketed by /64.
- **Bounded memory.** Each (group, client) pair is a token bucket refilling at `limit / 60` per second. At most 10,000 buckets live at once, and the least recently used leaves first, so a flood from many addresses can reset others' counts. That is the price of a hard memory cap.
- **Groups and defaults** (requests per minute and client): `search` 60, `resolve` 30, `side_b` 10, `replace` 30, `telemetry` 120. Each is set by a `RATE_LIMIT_*_PER_MIN` variable. `/health` is exempt.
- **429 with `Retry-After`.** The body is `{"detail": "Too many requests"}`. Allowed responses carry `X-RateLimit-Limit` and `X-RateLimit-Remaining`.

## Anonymous telemetry on DynamoDB's Always Free tier

This is the one place the code touches AWS. Telemetry is enabled by default in the config (`telemetry_enabled` is `True`) and `render.yaml` sets `TELEMETRY_ENABLED` to `"true"`, but it stays inert until a table name, a region, and AWS credentials all exist. With any of them missing, a no-op store takes over, so local development and tests need no AWS. Users get an opt-out toggle in the UI (see Privacy below).

**Why.** It is groundwork for a future training dataset of implicit signals: `track_played` and `tape_shared` as positive, `track_replaced` as negative, and `side_b_generated` as context. **No model is trained yet, and nothing reads the table.** The recommender is still the content-based engine above. Telemetry is not tape storage. Tapes and their track metadata stay on the device.

**Key design.** `pk` is `DATE#YYYY-MM-DD` (UTC) and `sk` is a millisecond timestamp plus a random uuid4, which links nothing. No export code exists yet.

**Small items.** DynamoDB counts attribute names in the item size, so events use compact allow-listed names (`i` intent, `lg` languages, `pm` profile match, `tr` tracks), and anything else is dropped. A size guard estimates each item as an upper bound. At 1000 bytes or more it trims optional fields, and if the item still doesn't fit, nothing is written. So each write costs one write unit.

**Capacity.** The table is provisioned at 5 RCU and 5 WCU, class STANDARD, with TTL on `expires_at` (180 days by default). It has no auto-scaling and isn't on-demand. A token bucket limits writes to 4 per second by default (`TELEMETRY_MAX_WRITES_PER_SEC`), so they stay under 5 WCU. An event over the rate is dropped, never queued. The Always Free allowance I designed against is 25 GB, 25 WCU, and 25 RCU, and TTL deletes don't consume write capacity. These are AWS figures that this repo doesn't check. Read the current terms on the [AWS Free Tier](https://aws.amazon.com/free/) page, because I haven't confirmed them against a live account.

**Non-blocking and fail-safe.** Writes run in `BackgroundTasks`, after the response is sent. The boto3 client has 1 s connect and read timeouts and `max_attempts` of 2 in standard mode. It is created on the first write, with credentials from boto3's standard chain. Failures are swallowed and counted. At most one WARNING per minute names the error class and AWS error code, never the message, which can carry ARNs and request ids. Without credentials, the store turns itself off on first use. Whether boto3's credential lookup then probes the EC2 instance metadata service is something I still need to verify.

**Privacy.** Events hold enums, counts, rounded numbers, language codes, and `track_id`s. Never an IP, user agent, title, URL, or contact data. A toggle in the Library drawer ("Share anonymous usage data", on by default) has a line under it that says what is recorded. The frontend also throttles itself to 30 events per minute. Global Privacy Control and Do Not Track win over the toggle. When the user opts out, the frontend sends `X-Cassette-Telemetry: off` and the server records nothing for that request. The server also honors `Sec-GPC: 1` and `DNT: 1` on its own.

**Setup.** The README has the AWS CLI commands: `create-table` with keys `pk` and `sk`, provisioned 5/5, class STANDARD, then `update-time-to-live` on `expires_at`. The app's IAM user needs only `dynamodb:PutItem` on that table. None of this has run against a real AWS account.

## Lessons learned

- **Be honest about the "ML".** Estimated features limit quality, and I say so in the interface and the documentation.
- **Mood similarity isn't enough.** Genre affinity and quotas fixed what four-dimensional distance couldn't see.
- **A static catalog repeats itself.** I saw this by regenerating, not by measuring. Live-first with a fallback gives variety without fragility.
- **Design for external limits from day one.** Timeouts, request caps, a cache, per-IP limits, and skips that are silent to the user but visible in the logs.
- **jsdom doesn't see layout bugs.** One pass in a headless browser found five problems that unit tests couldn't catch: dialogs rendered off-screen because of a CSS cascade bug; `sr-only` text that overflowed and caused between 94 and 317 px of page scroll at 1280x800 and above; a Workbench that was unreachable on mobile; a tablet header that scrolled away with the page; controls under 44 px on touch screens.
- Separately, a focus trap that let Tab escape through a radio group was fixed, with four regression tests that fail without the fix.
- **Open items:** testing on real devices, one flaky test (an unhandled state update in `App.share.test.tsx`, about once in five full runs), and deciding the share budget.

## How Cassette was built with Kiro for Kiroween

I built Cassette for the Kiroween hackathon with Kiro. The `.kiro/` folder holds the setup. I haven't measured how much it helped, so I can only describe what it contains and what it caught.

### Specs first: the contract before the code

`.kiro/specs/mvp-cassette/` has three files, and each plays a different role:

- **`requirements.md`** has FR-01 to FR-05 and NFR-01 to NFR-05 with acceptance criteria. FR-02 sets the aggregator rules: normalize to `Track`, show `source_badge`, use 1.5 to 2 s timeouts, and never treat the local dataset as a search source. NFR-03, "Contract Consistency", requires every layer to follow the `Track` schema, the steering rules, and the planning document and diagrams.
- **`design.md`** has the details that code needs: the "Track Model Rules" (`audio_features` is nullable, `danceability` is dataset-only), the API contracts for each endpoint, the tape design model, and the telemetry table.
- **`tasks.md`** orders the work in six phases. Each task cites the requirement IDs it covers. Task 1.2 asks for the `Track` model with a contract test and the aggregator behind `GET /search` in the same step, so the contract existed before any adapter did. A change log at the end records what changed and why.

Fixing the contract first kept the frontend and backend aligned. The frontend's `TRACK_ID_REGEX` and the backend's `TRACK_ID_PATTERN` are the same pattern, and both sides list the same ten share methods from the same `design.md` section. I haven't measured how many mismatches this prevented.

### Steering: rules every session reads

`.kiro/steering/` has three files marked `inclusion: always`:

- `architecture.md` holds the aggregation rules (timeouts, source priority, silent skips), the `Track` contract, the Side B entry fields that are not part of `Track`, and the deployment, rate-limiting, and telemetry rules.
- `git-conventions.md` asks for concise Conventional Commits in English (`feat:`, `fix:`, `test:`, `docs:`, optional scope), one commit per completed feature, and no secrets or `.env` files.
- `spec-drift-governance.md` is the drift rule below.

### Drift checks

Before analyzing, designing, or implementing a task, agents compare `.kiro/specs/**` and `.kiro/steering/**` against `PLANNING.es.md` and the PlantUML diagrams. They look for differences in endpoints, models such as `Track` and `source_badge`, timeouts, tape formats, Side B modes, playback rules, and the QR, NFC, and LZ-String flows. There is no automated check. It is a written rule that agents follow.

The rule caught real mismatches:

- The sequence diagram and the UI messages changed together with the `profile_match` shape in the API contract.
- The containers diagram said the app scans QR codes. The app only generates them, so the diagram was corrected.
- When telemetry arrived, "no remote storage" and "data stays on the device" no longer matched the code. The specs, steering, and diagram were reworded in one pass: tapes stay on the device, and anonymous events go to DynamoDB.

It also missed some. These contradictions are still open:

- The containers diagram still lists Next.js, Framer Motion, and ChromaDB. The code uses Vite, no Framer Motion, and FAISS.
- `requirements.md` says offline playback uses audio cached by the service worker. `design.md` and the code cache no audio.
- Task 3.4 says the dedication limit is 140 code points. The code and `design.md` say 80.

### Three agents

Three agents in `.kiro/agents/` split the work:

- The **orchestrator** plans, delegates, and reviews. It doesn't read files or write code itself.
- The **analyzer** is read-only. It finds files, reports facts, and drafts spec change proposals.
- The **implementer** writes code and runs builds and tests. If a spec contradicts the code or the diagrams, it reports that to the orchestrator and does not invent its own rule.

The governance file gives the orchestrator the authority to update specs and steering, so the trace of changes stays in one place.

## What's next

- **Verify against the vendor docs.** Render's `X-Forwarded-For` behavior and `TRUSTED_PROXY_HOPS=1`, the Secret Files path, `PYTHON_VERSION` acceptance, and the boto3 credential-chain probe. Then check the DynamoDB Always Free allowances and each CLI command on the current AWS pages.
- **The first deploy.** Nothing has run on Render or AWS yet. After it, I will check usage under Billing, Free Tier, and with the CloudWatch `ConsumedWriteCapacityUnits` metric.
- **A frontend host.** I haven't picked one. The backend only needs its origin in `ALLOWED_ORIGINS`.
- **Optional dataset loading from S3.** The loader doesn't read `DATASET_S3_BUCKET` and `DATASET_S3_KEY` yet, and may never.
- **A first training export**, one `Query` per day by `pk`, to see what the events look like before any model is considered.
- **Real-device testing.** iOS Safari, NFC, and the clipboard still need it. Until now, sharing, QR, and NFC have only run in jsdom with a mocked `NDEFReader`.
- **A decision on the shared-link size** (see the next section).
- **Spotify, after the MVP.** It isn't integrated today.

## A question for you: link size or NFC size?

Cassette's share link has no server behind it. The whole tape sits in the `#s=` fragment, and that is also why a received tape needs no account and no storage. The price is a hard size budget, and two limits pull in different directions:

- **The link cap is 1000 characters** for the whole URL. A link or QR code could carry much more.
- **An NTAG216 NFC tag holds 868 bytes.** A link of 869 to 1000 characters works as a link and a QR code, but the app refuses to write it to a tag.

Under tape design v2, a 50-track tape with every text field full is 1208 characters. It fits neither limit. The options I have written down are:

1. Leave default design fields out of the share payload. By my measurements this brings a default-design tape from 63 tracks back to 77, but a tape that uses the v2 fields gains nothing.
2. Use shorter wire keys. Compression already absorbs most of the repetition, so the gain is small.
3. Raise the link cap and let NFC tags be a smaller, separate case.
4. Set one budget at 868 bytes for everything, so a tag always works, and give up long tapes.

A short link that redirects to a stored tape would fix the size, but it needs server-side storage, which I want to avoid.

If you have shipped share links, QR codes, or NFC tags, which would you pick? Do you keep one budget for every channel, or let each channel have its own? Tell me in the comments what you chose and what it cost you.
