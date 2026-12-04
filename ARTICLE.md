# Cassette: a two-sided mixtape with a recommendation engine that doesn't pretend to be AI

**TL;DR:** Cassette is a mixtape PWA. You build Side A by searching several music sources at once, and a content-based recommender generates Side B and explains every pick. This post covers the architecture, the live-first recommendation engine, how the design copes with external API limits, the retro UI and its layout, what we learned, and what is still unresolved.

Cassette lets you build a mixtape. You assemble **Side A** by searching several music sources at the same time. The app generates **Side B** with a recommendation engine that explains why it picked each song. Everything runs on a tactile, retro tape deck. Data is stored on the device (offline-first), and you share the result by link, QR code, or NFC.

The backend is FastAPI (Python ≥ 3.11). The frontend is a PWA built with React 19, Vite 8, TypeScript, and Tailwind v4.

The post walks through the engineering decisions that mattered most: the interface and its layout, the recommendation engine, performance under external API limits, and the lessons we took away. It also says what is not solved. Every number below was measured and recorded in the repo. Where there is no measurement, there is no figure.

## Architecture on one page

The backend exposes five endpoints:

- `GET /search`: multi-source search for building Side A.
- `POST /tracks/resolve`: takes a set of `track_id` values and returns the tracks with fresh playback URLs.
- `POST /recommend-side-b`: generates Side B.
- `POST /recommend-side-b/replace`: replaces a single Side B track.
- `GET /health`.

Inputs are validated at the API boundary:

- `/search`: `q` is 1 to 200 characters (at least one must not be whitespace), and `limit` is 1 to 50.
- `/tracks/resolve`: 1 to 100 ids. An id that doesn't match the pattern returns 422. The endpoint runs at most 5 concurrent lookups and applies a default deadline of 8 s. The client sends ids in batches of 50.
- `/recommend-side-b`: 1 to 100 tracks in Side A, `max_side_sec` between 60 and 2700, and up to 300 `exclude_track_ids`.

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

### The `Track` contract

Every source is normalized into one `Track` model. Three rules of the contract matter throughout the system:

- `source_badge` is always derived as `"via " + source`.
- `track_id` carries a fixed prefix per source: `sc`, `sp`, `dz`, `it`, `jm`, `au`, or `ds`, followed by `_` and the native id. The prefix must match the source, and a regex validates the format at the API boundary.
- Only `stream` and `preview` playback types survive. The `embed` and `external_only` types exist in the model, but the aggregator drops anything that can't be played.

The difference between `stream` and `preview` is real. Deezer and iTunes return previews, while Audius returns full streams.

### The multi-source aggregator

Deezer, iTunes, and Audius need no key. SoundCloud and Jamendo take part only when credentials are configured. The query to all sources runs in parallel with `asyncio.gather`, and each source has a timeout of **1.75 s** (configurable between 1.5 and 2.0 s).

When a source fails, times out, or returns an HTTP error, the user sees nothing. That source simply contributes no results. Operators do get a trail: every skipped source produces **one INFO line** with the source and the reason (timeout, HTTP code, or exception type), without URLs or queries. "Silent to the user" doesn't mean "invisible in the logs".

Duplicates across sources are detected with a normalized (artist, title) key: NFKC, casefold, with spaces and punctuation removed, and without suffixes such as `(feat. …)` or `- Remastered`. When two sources have the same song, the higher-priority one wins. The order is SoundCloud, Spotify, Deezer, iTunes, Jamendo, Audius, and finally the local dataset. Spotify appears in the contract as a reserved identifier, but there is no adapter and no integration.

## Tactile retro UX and a low-scroll layout

### Hardware realism with CSS only

The deck looks like a physical device without heavy images or runtime filters:

- The brushed metal and the grain are CSS. The noise is a static data URI.
- No animated element carries runtime filters. Only `transform` and `opacity` are animated.
- The display uses VT323, a VFD-style font hosted locally (OFL-1.1 license).
- LEDs tell on from off by **shape**, not only by color: a filled disc is on and a ring is off. Color is never the only signal.
- The cassette is an SVG. The tape reels are drawn with a radius proportional to the **square root** of the amount of tape they hold.
- A contrast unit test reads the tokens straight from `index.css`, so changing a color breaks the test if it falls below the threshold. One caveat: not all text reaches 4.5:1 in every state. Disabled "Add" buttons sit at 3.8:1 and are exempt because they are inactive controls.

### Console layout

The goal was a screen that doesn't force page scrolling at common sizes.

**Desktop (≥ 1024 px).** A two-column grid: `11fr` for the Deck and `9fr` for the Workbench. The Workbench has tabs: Side A, Side B, and Studio. On desktop, the telemetry (title, artist, A/B LEDs, "track N of M", times, and status) sits next to the cassette. Below that width it shrinks to a compact VFD line. JavaScript decides which telemetry mode to use (panel or compact line) with the `useLayoutMode` hook, which calls `matchMedia` with the same cutoffs as Tailwind (768 and 1024 px). The two-column grid, by contrast, uses Tailwind `lg:` classes in `App.tsx`, and the share bar uses media queries in its own CSS. The 1024 px threshold doesn't live in one place. It is repeated across JS, Tailwind, and CSS.

**Mobile (< 768 px).** A bottom bar with Side A, Side B, Studio, Library, and Share. Studio and Share open as full-height sheets, and `main` scrolls internally, not the page.

**Tablet.** Page scroll is by design here. At 768×1024, the measured overflow was **651 px**. We didn't force the layout to fit.

Measured page overflow was **0 px** at 1280×720, 1280×800, 1366×768, 1440×900, 1920×1080, 1024×768, 414×896, 390×844, 375×667, and 360×740. The measurements ran in headless Chromium with a mocked API. They came from temporary scripts, so the repo has no Playwright harness.

### The time bar and the unified Play/Pause

The progress bar inside the shell is 6 px tall. It is a `role="progressbar"` with `aria-valuetext`, so a screen reader announces text and not just a number.

Play and Pause are **a single key**. Its accessible name switches between "Play" and "Pause", and it has no `aria-pressed`. The ARIA rule is that a button either changes its name **or** uses `aria-pressed`, never both. Otherwise a screen reader would say "Pause, pressed", which is ambiguous. The visual state is exposed through `data-state`. Rewind and Fast-forward do keep `aria-pressed`, because their names don't change.

### The share bar

Below the header sits a 34 px divider bar (28 px on mobile). It contains:

- a status LED with a label ("Ready to share", "Too big to share", "Add a track to share", or "Fix the contact info");
- a size indicator with ✓, ⚠, or ✖;
- the Copy link button;
- the Share… button.

The tape capacity bar sits above the Side A and Side B tabs.

The size meter warns from 850 characters (85% of the 1000 cap) and reads the size 250 ms after the last change. If the browser supports Web NFC, it also reports "fits" or "too big" against the 868-byte limit of an NTAG216 tag. For screen readers, it announces only when the state changes (ok, warning, over). It doesn't announce on every new length or on the first state shown.

Someone who opens a shared link sees an inline "Shared tape" card, with no modal. The card shows the title, the format, and the number of tracks on each side. After the user presses Open, the card stays visible so the contact's `.vcf` remains downloadable. If the link can't be read, the card shows "This tape can't be opened."

### The Share modal

- A card preview.
- Copy, which confirms with "Copied!".
- A QR code as an **SVG** and also as a **1024 px PNG** generated with a canvas.
- `navigator.share` when the browser offers it.
- Quick links (Email, WhatsApp, Telegram, X), with a privacy note.
- An optional contact, exportable as `.vcf`.
- Web NFC, with API detection and an 868-byte cap.

### The share payload and an open problem

The tape travels in the URL fragment: `#s=` followed by the JSON compressed with LZ-String. The browser doesn't send the fragment to the server, so crawlers don't see it either. The cost is size. The limits are:

- 1000 characters when generating the link.
- 2000 characters when parsing.
- 20,000 characters decompressed.
- Decoding **never throws**. Any broken input returns an error result.

Here is a real problem that still has no decision. The v2 tape design (more text fields) pushed the worst case (ASCII, no contact, 50 tracks) from **985 to 1208** characters, over the 1000 cap. A 50-track tape with empty text already measures 862. With v2, 63 tracks fit with the default design, 44 with typical text, and 27 with every text field full. Raising the cap, trimming fields, or limiting tracks is a product decision, and it remains open.

### The customization studio

`TapeDesign` v2 defines:

- `shell` (the finish) and `label_template`: `classic_lined`, `minimal`, `retro_stripe`, or `typewriter_card`.
- J-Card text (30), sticker (20), spine (24), notes for each side (24 each), and a dedication (80 characters, 4 lines).
- Four typefaces: marker, typewriter, pencil, and printed (a system font stack).

A migration from v1 exists. All text goes through the same sanitization: NFC normalization, removal of control and bidi characters, NFC again, whitespace collapsing, and limits counted in code points (not UTF-16 units). The preview is live, so there is no Apply button. A "Preview side" radio group (A side / B side) chooses which side the Studio preview shows. It changes only that preview, never playback or the design.

The fonts are hosted locally: Special Elite and Permanent Marker (Apache-2.0), plus Caveat and VT323 (OFL-1.1).

### Persistence in IndexedDB

The app uses `idb` with the `mixtape-resurrection` database at v1 and two stores: `tapes` and `track_meta`. Playback URLs are **never** persisted, because they expire. `parseMixtape` doesn't throw either. Saving is explicit, with a dirty signature and confirmations before discarding changes.

The app was renamed Cassette, but the internal identifiers are still `mixtape-*`. That was deliberate: renaming the database would orphan the data already on users' devices.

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

`build_dataset.py` builds the catalog from public Deezer and Audius metadata. It helps to separate what is real from what is estimated:

- **Real**: artist, title, duration, genre, BPM, and popularity (Deezer's rank or Audius's `play_count`).
- **Heuristic**: energy, valence, and danceability. They come from genre priors, tempo, Deezer's loudness, and Audius's mood and key, with a deterministic jitter of ±0.03. **They are not measurements.**

Two facts shaped the design. Deezer lacks BPM on roughly 70% of the tracks in its charts, so those tracks are skipped by default. Audius has BPM on roughly 98%. To clean the data, there is a double-tempo correction using `GENRE_BPM_RANGE`, a 1200 s duration filter, a `feature_source` column on every row, and a `merge_dataset.py` script to combine runs. According to `design.md`, the deep rebuild produced 987 rows.

Spotify was left out because of the API restrictions for new apps and the developer terms, which limit use for ML. The dataset is for local testing only, not for redistribution.

### The estimation cascade

If a Side A song isn't in the catalog, it isn't discarded. Its vector is estimated with a cascade: **exact → artist → genre → default**, with weights 1.0 / 0.75 / 0.5 / 0.25. The default contributes nothing once a better level exists. `profile_match` reports how well the profile is backed by data. Because of this, Side B works with any Side A.

### Genre affinity and quotas

With mood alone, results drifted. In manual testing (not documented in the repo), a Side A with "Psychosocial" by Slipknot, ranked by mood distance alone, let in tracks from other genres: about 7 of 27 candidates weren't metal. That song's catalog row had no tags, so its genre came from the artist level (the other Slipknot rows in the dataset). The mixed case is documented: according to `design.md`, a Slipknot + Dua Lipa Side A returned all pop.

The fix was canonical genres with relationships between them, plus **proportional quotas** per Side A genre: a `MIN_GENRE_SHARE` of 0.15, allocation by largest remainder, redistribution of whatever goes unfilled, then related genres, and finally others. With this, a mixed Side A splits across its genres according to the weight of each. `design.md` documents the Slipknot + Dua Lipa case (all pop) and the quota fix. A test with synthetic data, using a Side A that is half metal and half pop, splits 8 slots into 4 and 4 even when every pop row sits closer by mood.

### The evolution: from catalog to live-first

This is the central thread of the project.

1. **Mood only.** The local catalog was queried by similarity. It worked, but in manual testing, generating several times returned many of the same tracks, because almost everything came from the same static catalog.
2. **"Discovery picks".** Random picks were mixed in, capped at 1 to 30% of Side B. This was a patch, and that ratio is no longer the current design.
3. **Inversion to live-first.** Tracks now come first from live sources: Deezer (related, top, charts), Audius (trending, which includes its BPM), and iTunes (artist search with credit verification). Everything is sampled with weighted random selection: weight `exp(−score / LIVE_TEMPERATURE)` with `LIVE_TEMPERATURE = 0.15`, and an injectable RNG so tests stay deterministic.
4. **The local catalog as a fallback only.** It kicks in when live tracks cover less than `min_fill` (0.85) of the time, or on a timeout, a rate limit, an error, or an exception caught by the guard. The response reports `fallback_reason`, `source_mix`, and the origin of each track (`live` or `catalog`). Only catalog tracks carry a label ("Catalog pick").

The result is variety without fragility. If the entire external world goes down, the user still gets a Side B.

A note on offline behavior: the *recommendation* can run on the local dataset, but the *playable* output needs a network. Side B doesn't play offline. The Player component, not the engine, enforces the "offline doesn't start playback" rule.

### The language pool

The selector offers 12 ISO codes plus "Any", which is the default. The detector is heuristic and adds no dependencies:

1. Script detection.
2. For Latin script: markers and stopwords (minimum score 2, margin 1).
3. Priors from tags.

Known limits: Cyrillic is treated as `ru`, kanji-only text yields `zh` with low confidence, and short titles often end up as unknown.

The tiered policy is requested language (in) → unknown → other language (out), and "out" enters only below `min_fill`. The response reports `language_mix` and `language_fallback`.

When the language pool is restricted, the live pool adds language-oriented sources: regional Deezer charts (for example Latino, Reggaetón, Música Brasileña, and Música Asiática), Audius trending by genre, and iTunes searches by `genreTerm`. These complement the intent sources and never replace them. They share the same request cap: at most 3, and no more than one third of what remains of the budget after the intent sources.

On a **hand-made fixture** (not a public benchmark), the detector was right 76% of the time, detected nothing 20% of the time, and was wrong 4% of the time. It is a small, subjective sample. We report it to set expectations, not as an accuracy guarantee.

## Interactive Side B controls and performance

### Regenerate and Replace

**Regenerate** keeps an exclusion history for the session (capped at 300 ids). Regenerating does **not** reset it, so each new batch avoids the earlier ones. The history is cleared when Side A, the intent, or the languages change.

**Replace** swaps a single row. `POST /recommend-side-b/replace` computes a time budget: `max_side_sec` minus the sum of the other tracks. It returns 422 if the budget is ≤ 0 or the index is out of range. It prefers candidates whose tempo is close to that of the neighbors, weighted by `exp(−gap / 15 BPM)`. It uses half of the request cap of a full generation. If nothing fits, it returns `no_replacement`. In the UI, replacing is blocked for the track that is currently playing.

**Per-row Play** flips the deck and jumps to that track, first saving the Side A position so it can return.

### The player engine

- Two audio elements. One uses CORS with Web Audio. The other is a plain fallback element with no source node. So if a source doesn't return CORS headers, the audio keeps playing even though the processing is lost.
- The mechanical clicks, the hiss, and the FF whistle are generated, and the EQ is decorative.
- Holding Rewind or FF scrubs ±2 s every 100 ms.
- **The 10-minute freshness rule.** Safari only allows `play()` inside a user gesture, so you can't re-resolve an expired URL right before playing. Instead, a URL is treated as fresh for 10 minutes from `resolvedAt`, a timestamp that is also set on Side B results. Deezer tokens last about 15 minutes. If a playback error occurs, the URL is re-resolved **only once**.
- Offline, playback can't start. Audio is not served from the cache.

### Performance and API limits

External services have limits, and the design starts from there:

- **TTL/LRU cache with single-flight**: if two requests ask for the same thing at once, only one goes out to the network. The TTL is 300 s, chosen because Deezer preview links last about 900 s. With 300 s, even a link cached just before it is served reaches the client with margin to spare.
- **A cap of 20 requests** per Side B. Only *cache misses* count.
- **Discovery concurrency: 4.**
- **`LIVE_DEADLINE_SHARE` = 0.7** of the global 8 s deadline, guaranteeing the local catalog at least 0.5 s.
- **Classified rate limits**: HTTP 429, iTunes 403, and Deezer error code 4 are all treated as "rate-limited", so the fallback triggers with the right reason.
- **Logs contain counts only**, never URLs or titles. `httpx` and `httpcore` are pinned at WARNING, because the URLs carry client IDs.

We don't cite latency figures, because the project documentation has none recorded.

## Lessons learned

- **Be honest about the "ML".** Estimated features limit quality, and we say so in the interface and the documentation. Calling a heuristic over metadata a "model" would mislead the user and ourselves.
- **Mood similarity isn't enough.** Genre affinity and quotas fixed what four-dimensional distance couldn't see.
- **A static catalog repeats itself.** We saw this in manual testing, not in a measurement in the repo. Live-first with a fallback gives variety without making the system fragile.
- **Design for external limits from day one.** Timeouts, request caps, a cache, and skips that are silent to the user but observable in the logs.
- **jsdom doesn't see layout bugs.** One pass in a headless browser found five problems that unit tests couldn't catch:
  - dialogs rendered off-screen because of a CSS cascade bug;
  - `sr-only` text that overflowed and caused between 94 and 317 px of page scroll;
  - a Workbench that was unreachable on mobile;
  - a tablet header that scrolled away with the page;
  - controls under 44 px.

  Separately, a focus trap that escaped through radio groups was fixed with regression tests.
- **Specs and steering against drift.** The project follows spec-driven development, with specs and steering files kept in `.kiro/specs` and `.kiro/steering`. Defining the contract first kept the frontend and backend aligned. There is no automated drift check. Instead, a steering rule (`.kiro/steering/spec-drift-governance.md`) asks agents to compare specs, steering, PLANNING, and diagrams before each task, and to either update the specs or report the differences.
- **Some limits are product decisions, not bugs.** The share-link size budget has no technical fix that doesn't cost someone something.
- **Open items:** testing on real devices, a flaky test, and deciding the share budget.

## What's next

- **Not verified on real devices.** iOS Safari, NFC, and clipboard still need testing. The layout and accessibility measurements ran in headless Chromium with a mocked API.
- **A pending decision on the shared-link size** (see above).
- **Optional dataset loading from S3.** The configuration already reserves the fields, but the loading isn't implemented yet and will come in a later task.
- **Spotify, after the MVP.** It isn't integrated today.
