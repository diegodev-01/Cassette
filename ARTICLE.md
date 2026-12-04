# Cassette: a two-sided mixtape with a recommendation engine that doesn't pretend to be AI

**TL;DR:** Cassette is a mixtape PWA. You build Side A by searching several music sources at once, and a content-based recommender generates Side B and explains every pick. This post covers the architecture, the live-first engine, external API limits, the retro UI, a Render deployment with per-IP rate limiting, an anonymous telemetry pipeline on DynamoDB's Always Free tier, how we built it with Kiro for the Kiroween hackathon, and what is still unresolved.

You assemble **Side A** by searching several music sources at once. The app generates **Side B** with an engine that explains why it picked each song. It all runs on a tactile, retro tape deck. Tapes are stored on the device (offline-first), and you share them by link, QR code, or NFC.

The backend is FastAPI (Python ≥ 3.11). The frontend is a PWA built with React 19, Vite 8, TypeScript, and Tailwind v4. The backend is set up for Render's free plan and can write anonymous usage events to DynamoDB. **Neither has been deployed or run against a real Render or AWS account.** Unit tests and fakes cover the code, and vendor-specific points are marked "verify".

Every measured number below is recorded in the repo, and configuration values are stated as defaults, not results. Where there is no measurement, there is no figure. The post also says what is not solved.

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
- `/telemetry`: a strict body of at most 1024 bytes. Unknown fields, free text and oversized bodies are rejected (422 and 413).

```
 PWA (React)                         FastAPI
 ┌──────────────┐   /search     ┌───────────────────────────┐
 │ Deck         │──────────────▶│ aggregator                │
 │ Workbench    │ /tracks/      │  asyncio.gather           │──▶ Deezer · iTunes · Audius
 │ Share/Studio │   resolve     │  1.75 s timeout / source  │──▶ SoundCloud · Jamendo (with credentials)
 │              │               │  dedup + priority         │
 │ IndexedDB    │ /recommend-   ├───────────────────────────┤
 └──────────────┘   side-b      │ recommender               │──▶ live (Deezer/Audius/iTunes)
                   (+/replace)  │  live-first + fallback    │──▶ local catalog (FAISS)
                                └───────────────────────────┘
```

**Deployment.** The backend is set up for Render's free web service through `render.yaml`. The build is `pip install .` (from `pyproject.toml`), and the start command is `uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --no-access-log`. There is no access log on purpose: it would record client IPs and the search queries in the URL. The health check, `GET /health`, is a constant answer that touches no source, database, or app state, so a dependency outage can't fail it. CORS origins come from `ALLOWED_ORIGINS`, and deploys are manual. The dataset is not in git. It ships as a Render Secret File that `DATASET_PATH` points to (verify that Render mounts Secret Files under `/etc/secrets`). Without it the API still starts and Side B answers `dataset_unavailable`.

### The `Track` contract

Every source is normalized into one `Track` model. Three rules matter throughout:

- `source_badge` is always derived as `"via " + source`.
- `track_id` carries a fixed prefix per source: `sc`, `sp`, `dz`, `it`, `jm`, `au`, or `ds`, followed by `_` and the native id. The prefix must match the source, and a regex validates the format at the API boundary.
- Only `stream` and `preview` playback types survive. The `embed` and `external_only` types exist in the model, but the aggregator drops anything that can't be played.

The difference is real: Deezer and iTunes return previews, while Audius returns full streams.

### The multi-source aggregator

Deezer, iTunes, and Audius need no key. SoundCloud and Jamendo take part only when credentials are configured. The query to all sources runs in parallel with `asyncio.gather`, and each source has a timeout of **1.75 s** (configurable between 1.5 and 2.0 s).

When a source fails, times out, or returns an HTTP error, the user sees nothing: that source contributes no results. Operators do get a trail. Every skipped source produces **one INFO line** with the source and the reason (timeout, HTTP code, or exception type), without URLs or queries.

Duplicates across sources are detected with a normalized (artist, title) key: NFKC, casefold, spaces and punctuation removed, and suffixes such as `(feat. …)` or `- Remastered` dropped. The higher-priority source wins: SoundCloud, Spotify, Deezer, iTunes, Jamendo, Audius, then the local dataset. Spotify is a reserved identifier in the contract, with no adapter and no integration.

## Tactile retro UX and a low-scroll layout

### Hardware realism with CSS only

The deck looks like a physical device without heavy images or runtime filters:

- The brushed metal and the grain are CSS. The noise is a static data URI.
- Only `transform` and `opacity` are animated, and no animated element carries runtime filters.
- The display uses VT323, a VFD-style font hosted locally (OFL-1.1 license).
- LEDs tell on from off by **shape**, not only by color: a filled disc is on and a ring is off.
- The cassette is an SVG. The tape reels are drawn with a radius proportional to the **square root** of the amount of tape they hold.
- A contrast unit test reads the tokens straight from `index.css`, so a color change that falls below the threshold breaks the test. One caveat: not all text reaches 4.5:1 in every state. Disabled "Add" buttons sit at 3.8:1 and are exempt because they are inactive controls.

### Console layout

The goal was a screen that doesn't force page scrolling at common sizes.

**Desktop (≥ 1024 px).** A two-column grid: `11fr` for the Deck and `9fr` for the Workbench, which has tabs for Side A, Side B, and Studio. On desktop the telemetry readout (title, artist, A/B LEDs, "track N of M", times, status) sits next to the cassette. Below that width it shrinks to a compact VFD line. The `useLayoutMode` hook picks the mode with `matchMedia` at the same cutoffs as Tailwind (768 and 1024 px). The grid uses Tailwind `lg:` classes in `App.tsx`, and the share bar uses media queries in its own CSS, so the 1024 px threshold is repeated across JS, Tailwind, and CSS.

**Mobile (< 768 px).** A bottom bar with Side A, Side B, Studio, Library, and Share. Studio and Share open as full-height sheets, and `main` scrolls internally, not the page.

**Tablet.** Page scroll is by design here. At 768×1024, the measured overflow was **651 px**. We didn't force the layout to fit.

Measured page overflow was **0 px** at 1280×720, 1280×800, 1366×768, 1440×900, 1920×1080, 1024×768, 414×896, 390×844, 375×667, and 360×740. The measurements ran in headless Chromium with a mocked API, from temporary scripts, so the repo has no Playwright harness.

### The time bar and the unified Play/Pause

The progress bar inside the shell is 6 px tall. It is a `role="progressbar"` with `aria-valuetext`, so a screen reader announces text, not just a number.

Play and Pause are **a single key**. Its accessible name switches between "Play" and "Pause", and it has no `aria-pressed`. A button should either change its name **or** use `aria-pressed`, never both, or a screen reader would say "Pause, pressed". The visual state is exposed through `data-state`. Rewind and Fast-forward keep `aria-pressed`, because their names don't change.

### The share bar

Below the header sits a 34 px divider bar (28 px on mobile) with a status LED and label ("Ready to share", "Too big to share", "Add a track to share", or "Fix the contact info"), a size indicator with ✓, ⚠, or ✖, the Copy link button, and the Share… button. The tape capacity bar sits above the Side A and Side B tabs.

The size meter warns from 850 characters (85% of the 1000 cap) and reads the size 250 ms after the last change. If the browser supports Web NFC, it also reports "fits" or "too big" against the 868-byte limit of an NTAG216 tag. Screen readers hear it only when the state changes (ok, warning, over), not on every new length or on the first state shown.

Someone who opens a shared link sees an inline "Shared tape" card, with no modal, showing the title, the format, and the track count of each side. After Open, the card stays so the contact's `.vcf` remains downloadable. If the link can't be read, the card says "This tape can't be opened."

### The Share modal

A card preview. Copy, which confirms with "Copied!". A QR code as an **SVG** and as a **1024 px PNG** generated with a canvas. `navigator.share` when the browser offers it. Quick links (Email, WhatsApp, Telegram, X), with a privacy note. An optional contact, exportable as `.vcf`. Web NFC, with API detection and an 868-byte cap.

### The share payload and an open problem

The tape travels in the URL fragment: `#s=` followed by the JSON compressed with LZ-String. The browser doesn't send the fragment to the server, so crawlers don't see it either. The cost is size. The limits are:

- 1000 characters when generating the link.
- 2000 characters when parsing.
- 20,000 characters decompressed.
- Decoding **never throws**. Any broken input returns an error result.

Here is a real problem with no decision yet. The v2 tape design (more text fields) pushed the worst case (ASCII, no contact, 50 tracks) from **985 to 1208** characters, over the 1000 cap. A 50-track tape with empty text measures 862. With v2, 63 tracks fit with the default design, 44 with typical text, and 27 with every text field full. Raising the cap, trimming fields, or limiting tracks is a product decision, and it remains open.

### The customization studio

`TapeDesign` v2 defines:

- `shell` (the finish) and `label_template`: `classic_lined`, `minimal`, `retro_stripe`, or `typewriter_card`.
- J-Card text (30), sticker (20), spine (24), notes for each side (24 each), and a dedication (80 characters, 4 lines).
- Four typefaces: marker, typewriter, pencil, and printed (a system font stack).

A migration from v1 exists. All text goes through the same sanitization: NFC normalization, removal of control and bidi characters, NFC again, whitespace collapsing, and limits counted in code points (not UTF-16 units). The preview is live, so there is no Apply button. A "Preview side" radio group (A side / B side) chooses which side the Studio preview shows, and never changes playback or the design.

The fonts are hosted locally: Special Elite and Permanent Marker (Apache-2.0), plus Caveat and VT323 (OFL-1.1).

### Persistence in IndexedDB

The app uses `idb` with the `mixtape-resurrection` database at v1 and two stores: `tapes` and `track_meta`. Playback URLs are **never** persisted, because they expire. `parseMixtape` doesn't throw either. Saving is explicit, with a dirty signature and confirmations before discarding changes.

The app was renamed Cassette, but the internal identifiers are still `mixtape-*` on purpose: renaming the database would orphan data already on users' devices.

Open Graph previews are always generic, because crawlers can't see the URL fragment.

### Animation

- Reel inertia: 400 ms to accelerate, 600 ms to brake, 250 ms of catch-up, ×6 while scrubbing, and a base speed of 90°/s. The loop uses `requestAnimationFrame` and writes through refs, bypassing React state.
- The cassette's 3D flip: 650 ms, with the content swap (a click) at the 325 ms midpoint. At most one pending flip is queued.
- Keys: 70 ms and 2 px of travel. Dialogs and tabs: 200 ms.
- With `prefers-reduced-motion`: static reels, an instant flip, and minimal key travel. `will-change` is applied only while the flip runs.

### Accessibility

- A `Dialog` primitive with a portal, a focus trap, `inert` on sibling elements, focus return, a stack for nested dialogs, and Escape closing only the top dialog.
- WAI-ARIA tabs with roving tabindex. Hidden panels stay mounted.
- A single `polite` toast region, exempt from `inert`. Errors remain `role="alert"`.
- axe reported 0 violations after the fixes.

## The live-first recommendation engine

### First, the honest part: there is no trained model

There is no trained model, not from Spotify and not from anyone else. The engine is **content-based**. Each song is a 4-dimensional vector:

```
[energy, valence, tempo_norm, danceability]
tempo_norm = clip((t − 60) / 140)
```

Search is exact, using FAISS `IndexFlatL2`. We chose L2 distance over cosine because cosine ignores magnitude. A calm song `[0.2, 0.2, 0.2, 0.2]` and an intense one `[0.8, 0.8, 0.8, 0.8]` have the same proportions, so cosine would treat them as identical. Under L2 they are far apart, which is what we want.

### The three intents

- **Same Vibe**: L2 distance to the Side A profile.
- **Deep Cut**: excludes the Side A artists, including multi-artist credits, which are split on `,`, `&`, ` x `, `feat.`, `ft.`, and `featuring`. It also applies a popularity penalty (0.15). For live tracks, the note says "lesser-heard" only if the track's popularity is below the median of tracks from its own source.
- **Plot Twist**: inverts the profile's valence and requires a track-level contrast of at least 0.3. It skips the genre quotas, but the language and genre sources still shape its candidate pool.

There is a cap per artist: 2 tracks, or 1 in Deep Cut.

### Transitions and explanations

For Side B to sound like a tape and not a list sorted by distance, a BPM smoothing step reorders the tracks greedily and treats half-time and double-time as equivalent (70 and 140 BPM are neighbors). If the jump is 8 BPM or less, the note adds the phrase "Smooth transition from X to Y BPM.", followed by " (estimated)" if either tempo is an estimate.

The explanatory notes are built from templates and **rebuilt after the final ordering**, so a note never talks about a neighbor that is no longer the neighbor.

### The local dataset

`build_dataset.py` builds the catalog from public Deezer and Audius metadata. What is real and what is estimated:

- **Real**: artist, title, duration, genre, BPM, and popularity (Deezer's rank or Audius's `play_count`).
- **Heuristic**: energy, valence, and danceability. They come from genre priors, tempo, Deezer's loudness, and Audius's mood and key, with a deterministic jitter of ±0.03. **They are not measurements.**

Deezer lacks BPM on roughly 70% of its chart tracks, so those are skipped by default, while Audius has BPM on roughly 98%. Cleaning the data takes a double-tempo correction using `GENRE_BPM_RANGE`, a 1200 s duration filter, a `feature_source` column on every row, and a `merge_dataset.py` script to combine runs. According to `design.md`, the deep rebuild produced 987 rows.

Spotify was left out because of the API restrictions for new apps and the developer terms, which limit use for ML. The dataset is for local testing only, not for redistribution.

### The estimation cascade

If a Side A song isn't in the catalog, it isn't discarded. Its vector is estimated with a cascade: **exact → artist → genre → default**, with weights 1.0 / 0.75 / 0.5 / 0.25. The default contributes nothing once a better level exists. `profile_match` reports how well the profile is backed by data. Because of this, Side B works with any Side A.

### Genre affinity and quotas

With mood alone, results drifted. In manual testing (not documented in the repo), a Side A with "Psychosocial" by Slipknot, ranked by mood distance alone, let in tracks from other genres: about 7 of 27 candidates weren't metal. That song's catalog row had no tags, so its genre came from the artist level (the other Slipknot rows). According to `design.md`, a Slipknot + Dua Lipa Side A returned all pop.

The fix was canonical genres with relationships between them, plus **proportional quotas** per Side A genre: a `MIN_GENRE_SHARE` of 0.15, allocation by largest remainder, redistribution of whatever goes unfilled, then related genres, and finally others. A mixed Side A now splits across its genres by weight. `design.md` documents the Slipknot + Dua Lipa case and the fix. A test with synthetic data, a Side A that is half metal and half pop, splits 8 slots into 4 and 4 even when every pop row sits closer by mood.

### The evolution: from catalog to live-first

This is the central thread of the project.

1. **Mood only.** The local catalog was queried by similarity. In manual testing, generating several times returned many of the same tracks, because almost everything came from the same static catalog.
2. **"Discovery picks".** Random picks were mixed in, capped at 1 to 30% of Side B. A patch, no longer the current design.
3. **Inversion to live-first.** Tracks now come first from live sources: Deezer (related, top, charts), Audius (trending, which includes its BPM), and iTunes (artist search with credit verification). Selection is weighted random: weight `exp(−score / LIVE_TEMPERATURE)` with `LIVE_TEMPERATURE = 0.15`, and an injectable RNG so tests stay deterministic.
4. **The local catalog as a fallback only.** It kicks in when live tracks cover less than `min_fill` (0.85) of the time, or on a timeout, a rate limit, an error, or an exception caught by the guard. The response reports `fallback_reason`, `source_mix`, and the origin of each track (`live` or `catalog`). Only catalog tracks carry a label ("Catalog pick").

If the entire external world goes down, the user still gets a Side B.

A note on offline behavior: the *recommendation* can run on the local dataset, but the *playable* output needs a network. Side B doesn't play offline. The Player component, not the engine, enforces the "offline doesn't start playback" rule.

### The language pool

The selector offers 12 ISO codes plus "Any", the default. The detector is heuristic and adds no dependencies: script detection, then for Latin script markers and stopwords (minimum score 2, margin 1), then priors from tags. Known limits: Cyrillic is treated as `ru`, kanji-only text yields `zh` with low confidence, and short titles often end up unknown.

The tiered policy is requested language (in), then unknown, then other language (out), and "out" enters only below `min_fill`. The response reports `language_mix` and `language_fallback`.

With a restricted pool, the live pool adds language-oriented sources: regional Deezer charts (for example Latino, Reggaetón, Música Brasileña, and Música Asiática), Audius trending by genre, and iTunes searches by `genreTerm`. They complement the intent sources, never replace them, and share the request cap: at most 3, and no more than one third of the budget left after the intent sources.

On a **hand-made fixture** (not a public benchmark), the detector was right 76% of the time, detected nothing 20%, and was wrong 4%. It is a small, subjective sample, reported to set expectations, not as an accuracy guarantee.

## Interactive Side B controls and performance

### Regenerate and Replace

**Regenerate** keeps an exclusion history for the session (capped at 300 ids) and does **not** reset it, so each new batch avoids the earlier ones. The history is cleared when Side A, the intent, or the languages change.

**Replace** swaps a single row. `POST /recommend-side-b/replace` computes a time budget: `max_side_sec` minus the sum of the other tracks, and returns 422 if the budget is ≤ 0 or the index is out of range. It prefers candidates whose tempo is close to the neighbors', weighted by `exp(−gap / 15 BPM)`, and uses half of the request cap of a full generation. If nothing fits, it returns `no_replacement`. In the UI, the track that is playing can't be replaced.

**Per-row Play** flips the deck and jumps to that track, first saving the Side A position so it can return.

### The player engine

- Two audio elements: one uses CORS with Web Audio, the other is a plain fallback with no source node. If a source doesn't return CORS headers, the audio keeps playing without the processing.
- The mechanical clicks, the hiss, and the FF whistle are generated, and the EQ is decorative.
- Holding Rewind or FF scrubs ±2 s every 100 ms.
- **The 10-minute freshness rule.** Safari only allows `play()` inside a user gesture, so an expired URL can't be re-resolved right before playing. Instead a URL is fresh for 10 minutes from `resolvedAt`, a timestamp also set on Side B results. Deezer tokens last about 15 minutes. After a playback error the URL is re-resolved **only once**.
- Offline, playback can't start, and audio is not served from the cache.

### Performance and API limits

External services have limits, and the design starts from there:

- **TTL/LRU cache with single-flight**: two simultaneous requests for the same thing send one network request. The TTL is 300 s because Deezer preview links last about 900 s, so even a link cached just before it is served reaches the client with margin to spare.
- **A cap of 20 requests** per Side B. Only *cache misses* count.
- **Discovery concurrency: 4.**
- **`LIVE_DEADLINE_SHARE` = 0.7** of the global 8 s deadline, guaranteeing the local catalog at least 0.5 s.
- **Classified rate limits**: HTTP 429, iTunes 403, and Deezer error code 4 all count as "rate-limited", so the fallback triggers with the right reason.
- **Logs contain counts only**, never URLs or titles. `httpx` and `httpcore` are pinned at WARNING, because the URLs carry client IDs.

We don't cite latency figures, because the project documentation has none recorded.

## Protecting a public API on a free tier

The caps above protect the external sources. The API also has to protect itself, so each expensive route has a per-IP limit, in memory and per process. The free Render plan runs one instance, so that is enough. With several, each would allow the full limit.

- **Which address is the client?** Behind a proxy the socket address is the proxy's. In `X-Forwarded-For` each proxy appends the address it saw, so the entries on the left may be written by the client. With `TRUSTED_PROXY_HOPS=N` the app takes the entry at index `len(entries) - N`, the rightmost trusted one. The leftmost entry would let anyone pick their own bucket with a header. With 0 the header is ignored. If it is too short or the entry isn't an IP, the socket address is used, so those requests share one bucket. The blueprint sets 1 for Render, and how Render builds the header is a point to verify.
- **No raw IPs.** A bucket key is the HMAC-SHA256 of the address with a random per-process key that is never stored or logged. The only log line is an aggregate count of 429s per route group, at most once a minute.
- **IPv6 /64 buckets.** One user usually owns a whole /64 and can rotate inside it. IPv4-mapped addresses count as IPv4.
- **Bounded memory.** Each (group, client) is a token bucket with `limit` tokens, refilling at `limit / 60` per second. At most 10,000 buckets live at once, least recently used first out. An evicted client starts again with a full bucket, so a flood from many addresses can reset others' counts. That is the price of a hard memory cap.
- **Groups and defaults** (requests per minute and client): `search` 60, `resolve` 30, `side_b` 10, `replace` 30, `telemetry` 120, each set by a `RATE_LIMIT_*_PER_MIN` variable. `/health` is exempt.
- **429 with `Retry-After`.** The body is `{"detail": "Too many requests"}`, and `Retry-After` is the time until one token is back, in whole seconds. Allowed responses carry `X-RateLimit-Limit` and `X-RateLimit-Remaining`. CORS exposes all three headers.

The timeouts, request cap, and cache limit what one request asks of the sources. The rate limit caps how many requests one client makes.

## An anonymous telemetry pipeline on DynamoDB's Always Free tier

**Why.** Groundwork for a future training dataset of implicit signals: `track_played` and `tape_shared` as positive, `track_replaced` as negative, and `side_b_generated` as context. **No model is trained yet, and nothing reads the table.** The recommender is still the content-based engine above.

**Key design.** `pk` is `DATE#YYYY-MM-DD` (UTC) and `sk` is a millisecond timestamp, `#`, and a random uuid4 (`2026-12-04T14:38:19.123Z#<uuid>`), which links nothing. An export runs one `Query` per day and never a `Scan`.

**Small items.** DynamoDB counts attribute names in the item size, so events use compact allow-listed names (`i` intent, `lg` languages, `pm` profile match, `tr` tracks), and anything else is dropped. A size guard estimates each item as an upper bound. At 1000 bytes or more it trims in this order: `tr` to 20 entries, then 10, then 5; `tr` dropped; then `f`, `g`, `pm`, `lm`, `sm`, and `lg`. If it still doesn't fit, nothing is written. So each write is one write unit.

**Capacity.** The table is provisioned at 5 RCU and 5 WCU, class STANDARD, with TTL on `expires_at` (180 days by default). It has no auto-scaling and is not switched to on-demand. A token bucket of one token limits writes to 4 per second by default, so they stay under 5 WCU, and an event over the rate is dropped, never queued. As of the AWS Always Free tier (check the current AWS Free Tier page): 25 GB, 25 WCU, 25 RCU, and TTL deletes don't consume write capacity.

**Non-blocking and fail-safe.** Writes run in `BackgroundTasks`, after the response. The boto3 client has 1 s connect and read timeouts and `max_attempts` of 2 in standard mode (one try plus up to two retries), and is created on the first write with credentials from boto3's standard chain. Failures are swallowed and counted. At most one WARNING per minute names the error class and AWS error code, never the message, which can carry ARNs and request ids. Without credentials the store turns itself off on first use (whether boto3's credential lookup then probes the EC2 instance metadata service is something to verify). With telemetry disabled, or no table or region set, a no-op store takes over, so local development and tests need no AWS.

**Privacy.** Events hold enums, counts, rounded numbers, language codes, and `track_id`s. Never an IP, user agent, title, URL, or contact data. A toggle in the Library drawer ("Share anonymous usage data", on by default) has a line under it that says what is recorded. Global Privacy Control and Do Not Track win over the toggle. When the user opts out, the frontend sends `X-Cassette-Telemetry: off` and the server records nothing for that request. The server also honors `Sec-GPC: 1` and `DNT: 1` itself.

**Setup.** The core of the AWS CLI setup (the README has the full version, with the region and the wait step):

```bash
aws dynamodb create-table --table-name cassette-telemetry \
  --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S \
  --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE \
  --billing-mode PROVISIONED \
  --provisioned-throughput ReadCapacityUnits=5,WriteCapacityUnits=5 \
  --table-class STANDARD

aws dynamodb update-time-to-live --table-name cassette-telemetry \
  --time-to-live-specification "Enabled=true,AttributeName=expires_at"
```

The app's IAM user needs only `dynamodb:PutItem` on that table. None of this has run against a real AWS account.

## Lessons learned

- **Be honest about the "ML".** Estimated features limit quality, and we say so in the interface and the documentation. Calling a heuristic over metadata a "model" would mislead.
- **Mood similarity isn't enough.** Genre affinity and quotas fixed what four-dimensional distance couldn't see.
- **A static catalog repeats itself.** We saw this in manual testing, not in a recorded measurement. Live-first with a fallback gives variety without fragility.
- **Design for external limits from day one.** Timeouts, request caps, a cache, per-IP limits, and skips that are silent to the user but observable in the logs.
- **jsdom doesn't see layout bugs.** One pass in a headless browser found five problems that unit tests couldn't catch:
  - dialogs rendered off-screen because of a CSS cascade bug;
  - `sr-only` text that overflowed and caused between 94 and 317 px of page scroll;
  - a Workbench that was unreachable on mobile;
  - a tablet header that scrolled away with the page;
  - controls under 44 px.

  Separately, a focus trap that escaped through radio groups was fixed with regression tests.
- **Some limits are product decisions, not bugs.** The share-link size budget has no technical fix that doesn't cost someone something.
- **Open items:** testing on real devices, a flaky test, and deciding the share budget.

## How Cassette was built with Kiro for Kiroween

Cassette was built for the Kiroween hackathon with Kiro. This section describes only what is in the repo's `.kiro/` folder. It shows the setup, not how much it helped, which we haven't measured.

- **Spec-driven development.** `.kiro/specs/mvp-cassette/` holds `requirements.md` (FR-01 to FR-05, NFR-01 to NFR-05, acceptance criteria), `design.md`, and `tasks.md`. Tasks are grouped in phases (six now), cite the requirement IDs they cover, and are followed by a change log of what was adjusted and why.
- **Steering as always-on rules.** `.kiro/steering/` has three files marked `inclusion: always`: `architecture.md` (aggregation rules, the `Track` contract, now also deployment, rate limiting, and telemetry), `git-conventions.md`, and `spec-drift-governance.md`.
- **Drift governance.** Before analyzing, designing, or implementing a task, agents compare the specs and steering against `PLANNING.es.md` and the PlantUML diagrams, looking for differences in endpoints, models, timeouts, tape formats, Side B modes, playback rules, and the QR, NFC, and LZ-String flows. There is no automated check, only a written rule.
- **Three agents** in `.kiro/agents/`. The **orchestrator** plans, delegates, and reviews, and doesn't read files or write code itself. The **analyzer** is read-only: it finds files, reports facts, and drafts spec change proposals. The **implementer** writes code, runs builds and tests, and reports a spec that contradicts the code or diagrams to the orchestrator instead of inventing its own rule. The governance file lets the orchestrator update specs and steering.
- **Conventional Commits.** `git-conventions.md` asks for concise Conventional Commits in English (`feat:`, `fix:`, `test:`, `docs:`, optional scope), one commit per completed feature, and no secrets or `.env` files. The deployment and telemetry work followed it: three `feat(backend)` commits, two `feat(frontend)` commits, a `test(frontend)` fix, and `docs:` commits.

The effect shows in the change log. When the `profile_match` shape changed, the log records the API contract, the sequence-diagram label, and the UI messages updated together. When sharing was aligned with the code, the containers diagram was corrected to say the app generates the QR and has no scanner. When telemetry arrived, "no remote storage" and "data stays on the device" no longer matched the code, so specs, steering, and diagram were reworded in one pass: tapes stay on the device, and anonymous events go to DynamoDB. The frontend `ShareMethod` type and the backend model list the same ten share methods.

## What's next

- **Verify against the vendor docs.** Render's `X-Forwarded-For` behaviour and `TRUSTED_PROXY_HOPS=1`, the Secret Files path, `PYTHON_VERSION` acceptance, and the boto3 credential-chain probe. Then check the DynamoDB Always Free allowances and each CLI command on the current AWS pages.
- **The first deploy.** Nothing has run on Render or AWS yet. After it, check usage under Billing, Free Tier, and with the CloudWatch `ConsumedWriteCapacityUnits` metric.
- **A first training export**, one `Query` per day by `pk`, to see what the events look like before any model is considered.
- **Not verified on real devices.** iOS Safari, NFC, and clipboard still need testing. The layout and accessibility measurements ran in headless Chromium with a mocked API.
- **A pending decision on the shared-link size** (see above).
- **Optional dataset loading from S3.** The configuration already reserves the fields, but the loading isn't implemented yet and will come in a later task.
- **Spotify, after the MVP.** It isn't integrated today.
