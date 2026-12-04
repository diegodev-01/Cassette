**TL;DR:** Cassette is a tactile, retro mixtape PWA built under tight third-party API limits, with no heavy ML model and no server-side tape storage. You build Side A by searching several music sources at once, and a content-based engine generates Side B and explains every pick. Tapes live on the device and are shared as a link, QR code, or NFC tag. This post covers the architecture, the live-first engine, the retro UI, Render with per-IP rate limiting, anonymous telemetry on DynamoDB with an opt-out toggle, and how I built it with Kiro.

The backend is FastAPI (Python 3.11 or newer). The frontend is a PWA built with React 19, Vite 8, TypeScript, and Tailwind v4.

Two honest caveats up front:

- **Nothing is deployed yet.** The repo has a Render Blueprint and code that writes anonymous usage events to DynamoDB. Neither has run against a real Render or AWS account. Unit tests and fakes cover them, and vendor-specific points are marked "verify".
- **Some numbers come from checks I ran by hand.** The layout, accessibility, and share-size figures are in the project's design notes, but the layout and accessibility scripts were throwaway and are not in the repo. Where I have no measurement, I give no figure.

## Architecture on one page

The backend has six endpoints: `GET /search` (multi-source search for Side A), `POST /tracks/resolve` (ids in, tracks with fresh playback URLs out), `POST /recommend-side-b`, `POST /recommend-side-b/replace`, `POST /telemetry`, and `GET /health`. Validation at the boundary:

- `/search`: `q` is 1 to 200 characters (not all whitespace), `limit` is 1 to 50.
- `/tracks/resolve`: 1 to 100 ids (a bad pattern returns 422), at most 5 concurrent lookups, a default 8 s deadline. The client sends ids in batches of 50.
- `/recommend-side-b`: 1 to 100 Side A tracks, `max_side_sec` from 60 to 2700, up to 300 `exclude_track_ids`.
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

**Backend.** `render.yaml` is a Render Blueprint for a free web service, `cassette-api` (`rootDir: backend`). It builds with `pip install --upgrade pip && pip install .` and starts with `uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --no-access-log` (an access log would record client IPs and queries). `backend/requirements.txt` is not used for the deploy; it is generated from `pyproject.toml` as runtime-only pins (`boto3` included), and a test fails if they drift. CORS origins come from `ALLOWED_ORIGINS`, `autoDeploy` is false, and `AWS_EC2_METADATA_DISABLED` is `"true"` so boto3 never probes the EC2 metadata endpoint outside AWS. This is configuration only: nothing in the repo shows a live deployment.

**Frontend.** No hosting config; hosting is undecided. The build reads the API address from `VITE_API_BASE_URL`. `GET /health` is a constant answer that touches no source, database, or app state.

**Dataset (optional).** The audio-features dataset is not in git. `DATASET_PATH` names a local CSV or JSON file, read once at startup. On Render the plan is a Secret File (verify against Render's docs that Secret Files are mounted under `/etc/secrets`). If the file is missing or broken, the loader logs a warning, the API still starts, and Side B runs **live-only**. With the file it is hybrid.

**S3 is a reserved hook, not a feature.** `DATASET_S3_BUCKET` and `DATASET_S3_KEY` exist in the settings and nothing reads them. S3 loading is an optional task (2.1b), still unchecked, with no Parquet code. The code uses only DynamoDB.

### The `Track` contract

Every source is normalized into one `Track` model, written before any adapter:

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

- `track_id` is a fixed lowercase prefix per source (`sc`, `sp`, `dz`, `it`, `jm`, `au`, `ds`), `_`, and the native id; both layers validate `^(sc|sp|dz|it|jm|au|ds)_[A-Za-z0-9]{1,64}$`.
- Only `stream` and `preview` playback survive. `embed` and `external_only` exist in the model, but the aggregator drops unplayable tracks. Deezer and iTunes return previews, Audius full streams.
- `audio_features` is `null` until the dataset fills it, so Side B handles `null`. `danceability` is dataset-only, not part of `Track`.

### The multi-source aggregator

Deezer, iTunes, and Audius need no key. SoundCloud and Jamendo need credentials, and I haven't checked their request shapes against the live APIs. Sources run in parallel with `asyncio.gather`, each with a **1.75 s** timeout (`SOURCE_TIMEOUT_SEC`, limited to 1.5 to 2.0 s). A source that fails, times out, or returns an HTTP error contributes nothing, and the user sees nothing. Operators get **one INFO line** per skipped source with the reason (timeout, HTTP code, or exception type), without URLs or queries.

Duplicates are detected with a normalized (artist, title) key: NFKC, casefold, punctuation and spaces removed, suffixes such as `(feat. ...)` or `- 2011 Remaster` dropped. The higher-priority source wins: SoundCloud, Spotify (reserved, no adapter), Deezer, iTunes, Jamendo, Audius, then the local dataset.

## Tactile retro UX and a low-scroll layout

### Hardware realism with CSS only

The deck looks physical with no heavy images or runtime filters: CSS metal and grain, only `transform` and `opacity` animating, LEDs that differ by **shape**, and SVG reels whose radius grows with the **square root** of the tape. A contrast test reads the color tokens from `index.css`. Not every text reaches 4.5:1: disabled "Add" buttons sit at 3.8:1, exempt as inactive controls.

### Console layout

On **desktop (1024 px and up)** a two-column grid holds the Deck (`11fr`) and a Workbench (`9fr`) with tabs. `useLayoutMode` uses `matchMedia` at the Tailwind cutoffs (768 and 1024 px), so the 1024 px threshold lives in JS, Tailwind, and CSS. **Mobile (under 768 px)** has a bottom bar, full-height Studio and Share sheets, and a scrolling `main`. **Tablet** scrolls by design: at 768x1024 the page overflows by **651 px**, and I chose not to force a fit.

Page overflow was **0 px** at 1280x720, 1280x800, 1366x768, 1440x900, 1920x1080, 1024x768, 414x896, 390x844, 375x667, and 360x740, in headless Chromium 151 with the API, audio, and cover art mocked and the service worker blocked.

### The time bar and the unified Play/Pause

The 6 px progress bar is a `role="progressbar"` with `aria-valuetext`. Play and Pause are **one key** whose name switches between "Play" and "Pause" with no `aria-pressed`: a button should change its name **or** use `aria-pressed`, never both, or a screen reader says "Pause, pressed".

### The share bar

A 34 px divider bar (28 px on mobile) shows share status, size, and actions. The Share modal adds a QR code as an **SVG** and a **1024 px PNG**, `navigator.share`, an optional contact exportable as `.vcf`, and Web NFC. The size meter warns from 850 characters (85% of the 1000 cap), reads the size 250 ms after the last change, and with Web NFC checks the 868-byte limit of an NTAG216 tag. A shared link opens an inline "Shared tape" card that stays after Open so the `.vcf` stays downloadable.

### The share payload and an open problem

The tape travels in the URL fragment, `#s=` plus JSON compressed with LZ-String. The browser doesn't send the fragment to the server, so crawlers don't see it and a shared tape needs no server storage. The cost is size: 1000 characters for the whole URL when generating a link, 2000 characters of fragment when parsing, 20,000 characters decompressed. Decoding **never throws**; broken input returns an error result.

The open problem: the v2 tape design (more text fields) pushed the worst case from **985 to 1208** characters, over the 1000 cap. That case is a C-90 tape with 25 + 25 tracks, ASCII text at every maximum, and no contact, with a 24-character base URL. A 50-track tape with every text field empty already measures 862. Under v2, 63 tracks fit with the default design, 44 with typical text, and 27 with every text field full. Raising the cap, trimming fields, or limiting tracks is a product decision, still open, and the closing question is about it.

### The customization studio

`TapeDesign` v2 has a `shell`, a `label_template` (`classic_lined`, `minimal`, `retro_stripe`, or `typewriter_card`), and four typefaces, with a migration from v1. Limits: J-Card text 30, sticker 20, spine 24, notes for each side 24, dedication 80 characters over 4 lines. Text is sanitized one way (NFC, limits in code points, not UTF-16 units).

### Persistence in IndexedDB

`idb` holds the `mixtape-resurrection` database at v1 with two stores, `tapes` and `track_meta`. Playback URLs are **never** persisted, because they expire. Internal identifiers stay `mixtape-*` after the rename to Cassette.

### Animation

Reels have inertia (400 ms to accelerate, 600 ms to brake, 90 degrees/s base speed) through `requestAnimationFrame` and refs, not React state. The cassette flips in 3D in 650 ms. With `prefers-reduced-motion`, reels are static and the flip is instant.

### Accessibility

The `Dialog` primitive traps focus and makes siblings `inert`; tabs follow WAI-ARIA. In the headless Chromium pass, axe found no violations in the main view or the Share modal at the eleven sizes I tried, after two fixes. axe can't judge `color-contrast` over gradients, so I measured contrast separately. axe is not a project dependency, so none of this is in the test suite.

## The live-first recommendation engine

### First, the honest part: there is no trained model

There is no trained model, not from Spotify and not from anyone else. The engine is **content-based**. Each song is a 4-dimensional vector:

```text
[energy, valence, tempo_norm, danceability]
tempo_norm = clip((t - 60) / 140)
```

Search is exact, with FAISS `IndexFlatL2`. I chose L2 over cosine because cosine ignores magnitude: a calm song `[0.2, 0.2, 0.2, 0.2]` and an intense one `[0.8, 0.8, 0.8, 0.8]` have the same proportions, so cosine treats them as identical.

### The three intents

- **Same Vibe**: L2 distance to the Side A profile.
- **Deep Cut**: excludes Side A artists, including multi-artist credits split on `,`, `&`, ` x `, `feat.`, `ft.`, and `featuring`, and adds a popularity penalty of 0.15. The "lesser-heard" note needs popularity below the median of the track's own source in the pool.
- **Plot Twist**: inverts the profile's valence and requires a contrast of at least 0.3. It skips the genre quotas, but language and genre sources still shape its pool.

Artists are capped at 2 tracks, or 1 in Deep Cut.

### Transitions and explanations

A BPM smoothing step reorders the tracks greedily, treating half-time and double-time as equal, so 70 and 140 BPM are neighbors. A jump of 8 BPM or less adds "Smooth transition from X to Y BPM." to the note, plus " (estimated)" if either tempo is an estimate. Template notes are **rebuilt after the final ordering**, so none names a stale neighbor.

### The local dataset

`build_dataset.py` builds the catalog from public Deezer and Audius metadata. **Real** fields: artist, title, duration, genre, BPM, and popularity (Deezer's rank or Audius's `play_count`). **Heuristic** fields: energy, valence, and danceability, from genre priors, tempo, Deezer's loudness, and Audius's mood and key, with a deterministic jitter of plus or minus 0.03. **They are not measurements.**

In my notes from a manual dataset rebuild (`design.md`), Deezer had no BPM for about 70% of its chart tracks, so tracks without a BPM are skipped by default. That is a one-off observation, not something the code measures or tests. Audius tracks often carry a BPM, but I have no figure for how often. Cleaning adds a double-tempo correction with `GENRE_BPM_RANGE`, a 1200 s duration filter, and a `feature_source` column on every row. My deeper rebuild produced 987 rows (949 built, 38 added by hand). Spotify is out because of API restrictions for new apps and developer terms limiting ML use. The dataset is for local testing only.

### The estimation cascade

A Side A song missing from the catalog isn't discarded. A cascade estimates its vector: **exact, then artist, then genre, then default**, weighted 1.0 / 0.75 / 0.5 / 0.25. The default tier contributes nothing once a better one exists. `profile_match` reports how well data backs the profile, so Side B works with any Side A. Without a dataset the cascade loses its dataset tiers: `exact` is only a track's own `audio_features`, `artist` never matches, `genre` still works from tags, and `default` is a static prior, the mean of `GENRE_PRIORS` (energy 0.5507, valence 0.505, danceability 0.5464, tempo 108.14 BPM).

### Genre affinity and quotas

With mood alone, results drifted across genres: a Slipknot + Dua Lipa Side A came back all pop. The fix was canonical genres with relationships between them, plus **proportional quotas** per Side A genre: `MIN_GENRE_SHARE` of 0.15, allocation by largest remainder, redistribution of unfilled slots, then related genres, then others. A synthetic test covers it: a half-metal, half-pop Side A gets 4 and 4 of 8 slots, though the pop rows sit closer by mood. A thin genre can run out (metal has 71 rows in the 987-row build); its slots go to the other Side A genres, then to related and other genres.

### The evolution: from catalog to live-first

1. **Mood only.** Similarity over the local catalog. Regenerating gave many of the same tracks from the one static catalog, which I didn't measure.
2. **"Discovery picks".** Random Deezer picks, up to 30% of Side B. A patch, no longer the design.
3. **Inversion to live-first.** Tracks come first from Deezer (related artists, top tracks, charts), Audius (trending, which includes its BPM), and iTunes (artist search with a credit check), chosen by a weighted random draw with weight `exp(-score / LIVE_TEMPERATURE)`, `LIVE_TEMPERATURE = 0.15`, and an injectable RNG so tests stay deterministic.
4. **The local catalog as a fallback.** It fills in when live tracks cover less than `min_fill` (0.85) of the side's duration (`max_side_sec`), or when live hits a timeout, a rate limit, an error, or an exception caught by the guard. The response reports `fallback_reason`, `source_mix`, and each track's `origin` (`live` or `catalog`). Catalog tracks carry a "Catalog pick" pill, and since a share link carries no origin, every Side B track on a received tape shows it.

With the dataset, the user still gets a Side B if every external source goes down. Without it (live-only mode) there is no fallback: Side B returns whatever live fits, or a 200 with an empty list and a `reason` (`no_candidates` or `no_playable_matches`), and `fallback_reason` still says what live did. `dataset_unavailable` stays in the enum, reserved, and is no longer returned. Logs say `catalog=unavailable` and telemetry items carry `cat` (`1` or `0`). Quality drops: an untagged Side A gives the live pool fewer genre sources, and Plot Twist from a profile near the neutral prior can find no track 0.3 away in valence.

### The language pool

The selector offers 12 ISO codes plus "Any", the default. The dependency-free detector is heuristic: script detection, then markers and stopwords for Latin script, then priors from tags. Cyrillic counts as `ru`, kanji-only text as `zh`, and short titles can come back unknown. Tiers run requested language (in), unknown, then other language (out), and "out" enters only below `min_fill`. The response reports `language_mix` and `language_fallback`. A restricted pool adds language-oriented live sources (regional Deezer charts, Audius trending for the Latin genre, iTunes searches by `genreTerm`) within the request cap: at most 3 requests, and at most one third of the budget left after the intent sources.

I checked the detector on a **hand-made fixture** of 74 cases with a true language: right on 56 (76%), nothing on 15 (20%), wrong on 3 (4%). When it answers, it is right 95% of the time. The fixture is small and subjective: these numbers describe the rules, not real catalogs.

## Interactive Side B controls and performance

### Regenerate and Replace

**Regenerate** keeps a session exclusion history (capped at 300 ids) that it does **not** reset; it clears when Side A, the intent, or the languages change. **Replace** swaps one row: `POST /recommend-side-b/replace` computes a budget, `max_side_sec` minus the other tracks, and returns 422 if it is 0 or less or the index is out of range. It prefers candidates with a tempo near the neighbors', weighted by `exp(-gap / 15 BPM)`, uses half the request cap of a full generation, and returns `no_replacement` if nothing fits. The playing track can't be replaced, and **per-row Play** flips the deck and jumps to that track.

### The player engine

- Two audio elements: one with CORS and Web Audio, one plain fallback, so playback survives sources without CORS headers.
- Clicks, hiss, and the fast-forward whistle are generated locally; the equalizer is visual only. Holding Rewind or Fast-forward scrubs plus or minus 2 s every 100 ms.
- **The 10-minute freshness rule.** Safari only allows `play()` inside a user gesture, so an expired URL can't be re-resolved just before playing. A URL counts as fresh for 10 minutes from `resolvedAt`, a timestamp Side B results also get. A code comment puts the life of Deezer's signed preview tokens at about 15 minutes, which I have not measured. After a playback error the URL is re-resolved **only once**. Offline, playback can't start: the service worker precaches the app shell and label fonts, not audio, and the Player component (not the engine) enforces that, though the *recommendation* itself can run on the local dataset.

### Performance and API limits

Defaults, each changeable by environment variable:

- **TTL/LRU cache with single-flight**: simultaneous requests for the same thing share one network request. The TTL is 300 s (`SIDE_B_LIVE_CACHE_TTL_SEC`) because a Deezer preview link lasts about 900 s according to a config comment (unmeasured), so a link cached just before it is served still has time left. Up to 512 entries (`SIDE_B_LIVE_CACHE_MAX_ENTRIES`).
- **A cap of 20 requests** per Side B (`SIDE_B_LIVE_REQUEST_CAP`, range 8 to 40), counting only *cache misses*. Discovery concurrency is 4.
- **`LIVE_DEADLINE_SHARE` = 0.7** of the global 8 s deadline, leaving the local catalog at least 0.5 s.
- **Classified rate limits**: HTTP 429, iTunes 403, and Deezer error code 4 all count as "rate-limited", so the fallback gets the right reason.
- **Counts only in logs**, never URLs or titles. `httpx` and `httpcore` are pinned at WARNING, because their URLs carry client IDs.

## Protecting a public API on a free tier

Each expensive route has an in-memory, per-process, per-IP limit. The free Render plan runs one instance; with several, each would allow the full limit.

- **Which address is the client?** Each proxy appends the address it saw to `X-Forwarded-For`, so left entries may be client-written. With `TRUSTED_PROXY_HOPS=N` the app takes the entry at index `len(entries) - N`, the rightmost trusted one; with 0 it ignores the header, and a short header or non-IP entry falls back to the socket address. The blueprint sets `TRUSTED_PROXY_HOPS=1` for Render, and how Render builds that header is still on my list to verify.
- **No raw IPs.** A bucket key is the HMAC-SHA256 of the address with a random per-process key that is never stored or logged. IPv6 is bucketed by /64.
- **Bounded memory.** Each (group, client) pair is a token bucket refilling at `limit / 60` per second. At most 10,000 buckets live at once and the least recently used leaves first, so a flood from many addresses can reset others' counts.
- **Groups and defaults** (requests per minute and client): `search` 60, `resolve` 30, `side_b` 10, `replace` 30, `telemetry` 120, each set by a `RATE_LIMIT_*_PER_MIN` variable. `/health` is exempt.
- **429 with `Retry-After`.** The body is `{"detail": "Too many requests"}`, and allowed responses carry `X-RateLimit-Limit` and `X-RateLimit-Remaining`.

## Anonymous telemetry on DynamoDB's Always Free tier

The code touches AWS only here. Telemetry is enabled by default in the config (`telemetry_enabled` is `True`) and `render.yaml` sets `TELEMETRY_ENABLED` to `"true"`, but it stays inert until a table name, a region, and AWS credentials all exist; otherwise a no-op store takes over, so development and tests need no AWS. Users get an opt-out toggle in the UI (see Privacy).

**Why.** Groundwork for a training dataset of implicit signals: `track_played` and `tape_shared` positive, `track_replaced` negative, `side_b_generated` context. **No model is trained yet, and nothing reads the table.**

**Keys and items.** `pk` is `DATE#YYYY-MM-DD` (UTC) and `sk` is a millisecond timestamp plus a random uuid4, which links nothing. No export code exists yet. Since DynamoDB counts attribute names in the item size, events use compact allow-listed names (`i` intent, `lg` languages, `pm` profile match, `tr` tracks, `cat` catalog available) and anything else is dropped. A size guard trims optional fields at 1000 bytes or more and writes nothing if the item still doesn't fit, so each write costs one write unit.

**Capacity.** The table is provisioned at 5 RCU and 5 WCU, class STANDARD, with TTL on `expires_at` (180 days by default), no auto-scaling, not on-demand. A token bucket caps writes at 4 per second by default (`TELEMETRY_MAX_WRITES_PER_SEC`), under 5 WCU, and drops events over the rate. The Always Free allowance I designed against is 25 GB, 25 WCU, and 25 RCU, and TTL deletes don't consume write capacity. These are AWS figures that this repo doesn't check. Read the current terms on the [AWS Free Tier](https://aws.amazon.com/free/) page, because I haven't confirmed them against a live account.

**Non-blocking and fail-safe.** Writes run in `BackgroundTasks`, after the response. The boto3 client has 1 s connect and read timeouts and `max_attempts` of 2 in standard mode, and is created on the first write using boto3's standard credential chain. Failures are swallowed and counted, with at most one WARNING per minute naming the error class and AWS error code, never the message, which can carry ARNs and request ids. Without credentials the store turns itself off on first use.

**boto3 stays out of the way.** `boto3` is imported only inside the DynamoDB store. No session, client, or credential lookup happens unless telemetry is enabled and a table and a region are set, and tests check that `boto3` isn't even imported in the disabled, no-table, and no-region cases. Where the credential chain does run outside AWS, `render.yaml` sets `AWS_EC2_METADATA_DISABLED` to `"true"`. I haven't confirmed in boto3's documentation that this fully stops the metadata probe.

**Privacy.** Events hold enums, counts, rounded numbers, language codes, and `track_id`s, never an IP, user agent, title, URL, or contact data. A Library-drawer toggle ("Share anonymous usage data", on by default) says what is recorded, and the frontend throttles itself to 30 events per minute. Global Privacy Control and Do Not Track win over the toggle. On opt-out the frontend sends `X-Cassette-Telemetry: off` and the server records nothing; it also honors `Sec-GPC: 1` and `DNT: 1` on its own.

**Setup.** The README has the AWS CLI commands (`create-table` with keys `pk` and `sk`, then `update-time-to-live` on `expires_at`). The app's IAM user needs only `dynamodb:PutItem` on that table.

## Lessons learned

- **Be honest about the "ML".** Estimated features limit quality, so I say so in the UI and docs.
- **Mood similarity isn't enough.** Genre quotas fixed what four-dimensional distance couldn't see.
- **A static catalog repeats itself.** Live-first with a fallback adds variety without fragility.
- **Design for external limits from day one:** timeouts, caps, a cache, per-IP limits, and skips silent to the user but visible in logs.
- **jsdom doesn't see layout bugs.** One headless-browser pass found five problems unit tests couldn't: dialogs off-screen from a CSS cascade bug; `sr-only` text overflow that caused 94 to 317 px of page scroll at 1280x800 and above; a Workbench unreachable on mobile; a tablet header that scrolled away; controls under 44 px on touch screens. A focus trap that let Tab escape a radio group got four regression tests that fail without the fix.
- **Open items:** one flaky test (an unhandled state update in `App.share.test.tsx`, about once in five full runs), real-device testing, and the share budget.

## How Cassette was built with Kiro for Kiroween

I built Cassette for the Kiroween hackathon with Kiro, and the `.kiro/` folder holds the setup. I haven't measured how much it helped, so I describe what it contains and caught.

### Specs first: the contract before the code

`.kiro/specs/mvp-cassette/` has three files. `requirements.md` holds FR-01 to FR-05 and NFR-01 to NFR-05 with acceptance criteria: FR-02 sets the aggregator rules, and NFR-03, "Contract Consistency", ties every layer to the `Track` schema. `design.md` holds the API contracts, the tape design model, and the telemetry table. `tasks.md` has six phases with requirement IDs and a change log, and task 1.2 builds the `Track` model with a contract test and the aggregator behind `GET /search` in one step, so the contract predates every adapter.

Fixing the contract first kept both sides aligned: the frontend's `TRACK_ID_REGEX` and the backend's `TRACK_ID_PATTERN` are the same pattern, and both list the same ten share methods from `design.md`. I haven't measured how many mismatches this prevented.

### Steering: rules every session reads

`.kiro/steering/` has three files marked `inclusion: always`: `architecture.md` (aggregation, the `Track` contract, and the deployment, rate-limiting, and telemetry rules), `git-conventions.md` (concise Conventional Commits in English: `feat:`, `fix:`, `test:`, `docs:`; one commit per feature; no secrets or `.env` files), and `spec-drift-governance.md`.

### Drift checks

Before a task, agents compare `.kiro/specs/**` and `.kiro/steering/**` against `PLANNING.es.md` and the PlantUML diagrams for differences in endpoints, models such as `Track` and `source_badge`, timeouts, tape formats, Side B modes, playback rules, and the QR, NFC, and LZ-String flows. There is no automated check, only a written rule. It caught the `profile_match` shape change across contract, diagram, and UI; a containers diagram saying the app scans QR codes when it only generates them; and "no remote storage" claims that telemetry made false. It missed some, still open:

- The containers diagram still lists Next.js, Framer Motion, and ChromaDB. The code uses Vite, no Framer Motion, and FAISS.
- `requirements.md` says offline playback uses audio cached by the service worker. `design.md` and the code cache no audio.
- Task 3.4 says the dedication limit is 140 code points. The code and `design.md` say 80.

### Three agents

Three agents in `.kiro/agents/` split the work. The **orchestrator** plans, delegates, and reviews, without reading files or writing code. The **analyzer** is read-only and drafts spec proposals. The **implementer** writes code, runs builds and tests, and reports spec conflicts instead of inventing rules. Only the orchestrator updates specs and steering.

## What's next

- **Verify against the vendor docs.** Render's `X-Forwarded-For` behavior, the Secret Files path, `PYTHON_VERSION` acceptance, whether `AWS_EC2_METADATA_DISABLED` fully stops boto3's metadata probe, the DynamoDB Always Free allowances, and each CLI command.
- **The first deploy**, then a usage check under Billing, Free Tier, and the CloudWatch `ConsumedWriteCapacityUnits` metric.
- **A frontend host**, **optional S3 dataset loading** (the loader doesn't read `DATASET_S3_BUCKET` and `DATASET_S3_KEY`, and may never), and **Spotify** after the MVP.
- **A first training export**, one `Query` per day by `pk`, to see what the events look like before any model.
- **Real-device testing** (iOS Safari, NFC, the clipboard): sharing, QR, and NFC have only run in jsdom with a mocked `NDEFReader`. And **a decision on the shared-link size**.

## A question for you: link size or NFC size?

Cassette's share link has no server behind it. The price is a hard size budget, and two limits pull in different directions:

- **The link cap is 1000 characters** for the whole URL, though a link or QR code could carry much more.
- **An NTAG216 NFC tag holds 868 bytes.** A link of 869 to 1000 characters works as a link and a QR code, but the app refuses to write it to a tag.

Under tape design v2, a 50-track tape with every text field full is 1208 characters, which fits neither limit. The options I have written down:

1. Leave default design fields out of the payload. By my measurements a default-design tape goes from 63 tracks back to 77, but a tape using the v2 fields gains nothing.
2. Use shorter wire keys. Compression already absorbs most of the repetition, so the gain is small.
3. Raise the link cap and treat NFC tags as a smaller, separate case.
4. Set one budget at 868 bytes for everything, so a tag always works, and give up long tapes.

A short link to a stored tape would fix the size, but it needs server-side storage, which I want to avoid.

If you have shipped share links, QR codes, or NFC tags, which would you pick? Do you keep one budget for every channel, or let each have its own? Tell me in the comments what you chose and what it cost.
