# Technical Design — MVP Cassette

**Branding.** The product is called **Cassette**. It was "Mixtape Resurrection" before, and that name is kept only where it is an internal identifier, because renaming those would orphan data already on users' devices: the IndexedDB database `mixtape-resurrection`, the `localStorage` keys `mixtape:sideBLanguages` and `mixtape:hiss`, and the `Mixtape` type and record. The UI, the page title, the manifest and the API title (`Cassette API`) use the new name.

## Objective

Define the technical architecture for creating digital tapes with a hand-curated **Side A** and an optional ML-generated **Side B**, customizing cassette aesthetics, playing them with tactile effects, and sharing them via QR, compressed URL, or Web NFC.

## Components and Responsibilities

1. **PWA Frontend:**
   - Song search (Deezer/iTunes and aggregator), per-side capacity bar by tape format (C-60 = 30 min/side; C-90 = 45 min/side), and *Drag & Drop* reordering on Side A.
   - Optional Side B: intent selector (*Same Vibe*, *Deep Cut Discovery*, *Plot Twist*), per-track explainability display, regeneration, single-track replacement, and playing a Side B track straight from the list (see "Side B Regeneration" and "Player and Sharing"). A tape may contain only Side A.
   - The **Studio**: a customizer for the shell, the label template, the labels (*J-Card*, center sticker, spine), a short note for each side, and the back-case dedication, with a live preview (see "Console and UI" and "Tape Design Model").
   - Player built with Web Audio API (mechanical clicks, optional *hiss*, visual equalizer), A/B flip and spinning reel animations, and QR / LZ-String / Web NFC support.
2. **FastAPI Backend:**
   - `GET /search`, `POST /tracks/resolve`, `POST /recommend-side-b`, `POST /recommend-side-b/replace`, `POST /telemetry` (anonymous events, see "Telemetry (DynamoDB)"), and `GET /health` (liveness, also answers `HEAD`). The routes that call external sources or take a body are rate limited per client IP (see "Rate limiting").
   - Parallel aggregator with a 1.5s–2s *timeout*, silent failure hiding, and mapping to the `Track` model. It queries SoundCloud, Deezer, iTunes, Jamendo, and Audius. Spotify is post-MVP, and the local dataset is not a search source (its rows have no playable URL). It keeps only playable tracks: it discards `external_only` tracks and tracks without a valid stream/preview URL.
3. **ML Engine and Persistence:**
   - Side A profile extraction (exact dataset features, or estimates from artist and genre when a track is not in the dataset), in-process FAISS vector search, live-first Side B sourcing from external catalogs with the dataset as fallback (live-only when there is no dataset), and BPM transition ordering (see "Side B Engine").
   - The MVP stores tapes in IndexedDB and shares them through LZ-String payloads, plus `POST /tracks/resolve`. Remote tape CRUD backed by PostgreSQL / Supabase is optional and post-MVP.
   - Tapes and track metadata stay on the device. The only data the backend keeps is anonymous telemetry events (no PII), written to DynamoDB when telemetry is enabled and the user has not opted out (see "Telemetry (DynamoDB)"). They are not tape storage.

## Key Data Flow

1. The user builds **Side A** within the minute limit of the selected tape format.
2. Optionally, when **Side B** is requested, FastAPI extracts acoustic features and tags from Side A and builds a mood profile. It then asks external catalogs (Deezer, Audius, iTunes) for playable tracks around Side A, estimates their mood with the same profile cascade, samples them at random with a bias toward good scores, and fits them to the side. The local dataset tops up what live tracks cannot fill: similarity/KNN candidates are resolved through the external sources until a playable version with `source_badge` is obtained. Tracks are ordered by BPM (see "Side B Engine").
3. The tape is saved to IndexedDB (remote tape storage on the backend is post-MVP; anonymous telemetry events are not tapes, see "Telemetry (DynamoDB)"), and a share link/QR (with optional LZ-String payload) or Web NFC exchange is generated. The LZ-String payload holds compact track references (`track_id` values) plus the visual config (design (`TapeDesign`, see design.md "Tape Design Model")), not full track data. When the tape has `.vcf` contact data, it travels in the QR payload (FR-05).
4. On load, the recipient's client resolves the `track_id` values from local IndexedDB first. If that fails, it calls `POST /tracks/resolve`. Side B is loaded and playable only when the tape has one. When a shared tape is loaded or played, the client always resolves fresh `playback` URLs through `POST /tracks/resolve` while online. IndexedDB caches metadata only, and the MVP caches no audio (see "Player and Sharing").

## Track Model Rules

- `audio_features` (`energy`, `valence`, `tempo`) is nullable until the Phase 2 dataset exists. Phase 2 enrichment fills it from the dataset, and Side B logic must handle `null`. `danceability` is a dataset-only feature and is not part of the `Track` contract.
- `source` uses the display values `SoundCloud`, `Spotify`, `Deezer`, `iTunes`, `Jamendo`, `Audius`, `Dataset`. `source_badge` is `"via " + source`. The class diagram's `SourceName` constants map to these strings when serialized.
- `playback.type` is serialized lowercase: `stream | preview | embed | external_only`. The aggregator discards `external_only` tracks and tracks without a valid stream/preview URL, so only playable tracks reach the frontend or the recommender.
- `track_id` is globally unique, in the form `<prefix>_<native_id>` (for example `sc_9847123`, `dz_3135556`), so it can be resolved through `POST /tracks/resolve`. The prefix is lowercase and comes from a fixed set: `sc` SoundCloud, `sp` Spotify, `dz` Deezer, `it` iTunes, `jm` Jamendo, `au` Audius, `ds` Dataset. Parsing splits on the first `_`.
- Side B entries wrap a `Track` and add `explainability_note`. It is not part of `Track`.
- `audio_features` is enriched after merge from the dataset index by normalized (artist, title); ambiguous keys stay null.

## Side A Rules

- A track is rejected from a side when it would exceed the side's remaining capacity, or when its `track_id` is already on that side. A track that fills the remaining capacity exactly is allowed.
- Cross-source duplicates are handled upstream: `GET /search` deduplicates on the normalized (artist, title) key. Side A does not re-normalize, so it only compares `track_id`.

## Tape Design Model

Covers FR-04. The frontend owns this model. It adds no backend change.

**Term.** "Design" is the versioned `TapeDesign` object. The "visual config" (also written "theme or design" in other sections) in the share payload is this object. There is no separate "theme" concept.

**Versions.** The current version is **2**. Version 1 (shell, J-Card, center sticker and dedication only) is still read and is never written. See "Version 1 migration" below.

**Fields (version 2).** Enum values are lowercase snake_case.

| Field | Type | Rule |
| --- | --- | --- |
| `schema_version` | `2` | Literal. `1` is read and migrated. Any other value is rejected on parse. |
| `shell` | enum | `clear_90s \| matte_black \| bone_white \| neon \| gold`. Default `clear_90s`. |
| `label_template` | enum | `classic_lined \| minimal \| retro_stripe \| typewriter_card`. Default `classic_lined`. |
| `j_card` | `{title, typography, ink}` | `title` is at most 30 code points. |
| `center_sticker` | `{text, typography, ink}` | `text` is at most 20 code points and a single line. |
| `spine` | `{text, typography, ink}` | `text` is at most 24 code points and a single line. Printed on the case. Default typography `printed`. |
| `side_notes` | `{a, b}` | Each at most 24 code points and a single line. `""` means no note. Printed on the cassette face of that side. |
| `dedication` | string | At most 80 code points and at most 4 lines. `""` means none. |
| `typography` | enum | `marker \| typewriter \| pencil \| printed`. |
| `ink` | enum | Fixed palette: `black \| blue \| red \| green`. |

**Where each field is drawn.** The cassette (SVG) draws the shell, the template (paper and printed decoration), the center sticker, and the note of the side that is showing: the A note on the A face, the B note on the B face, which is the back face during a flip and the front once the deck is on B. The Case preview (J-Card) draws the template, the J-Card title and the spine, and the back-case preview draws the dedication. The spine is not drawn on the cassette: it belongs to the case. The note is written in the sticker's typography and ink, and has no style of its own.

**Label templates.** Each template is a paper colour per surface (sticker, J-Card, spine) and a printed decoration. The decoration never sits under text: the cassette keeps it above or below the sticker row and the note row.

| Template | Look |
| --- | --- |
| `classic_lined` | Cream paper with ruled lines (the version 1 look). |
| `minimal` | Plain white with a hairline border. |
| `retro_stripe` | Warm paper with three printed stripes (red, amber, teal) along the bottom. |
| `typewriter_card` | Aged index card with a red heading rule and a dashed line. |

**Typography.** `printed` is a clean, condensed sans from the **system font stack** (`"Arial Narrow", "Helvetica Neue", Helvetica, Arial, "Liberation Sans Narrow", "Liberation Sans", sans-serif`). It adds no font file and works offline. The face differs a little between platforms, which suits a printed label. The UI labels the marker typography "Marker", not "Sharpie".

**Sanitization.** Applied in this order: NFC normalization, strip control and bidi-override characters, collapse runs of spaces and tabs, trim, then cap by code points (not UTF-16 units, so an emoji counts as 1). Newlines are allowed only in `dedication`: CRLF becomes LF, and at most 4 lines are kept. Every other text (title, sticker, spine, notes) is one line. Sanitization runs on serialize and on parse. While the user types, the editors enforce only the length and line caps, so typing a space or a trailing newline still works.

**Parsing.** `parseTapeDesign(unknown) -> TapeDesign | null` never throws and always returns version 2. It returns `null` for an unknown `schema_version`, an invalid enum value (including an unknown template), or a wrong type. A version 2 design must carry `label_template`, `spine` and `side_notes`, with the same rules as the version 1 fields. Missing optional text becomes `""`. Text that parses is sanitized. Unknown extra fields are dropped. `serializeTapeDesign` always writes version 2.

**Version 1 migration.** A version 1 design (saved tape, shared link) is read as version 2 with defaults: `label_template: "classic_lined"`, `spine: {text: "", typography: "printed", ink: "black"}` and `side_notes: {a: "", b: ""}`. Version 2 fields found inside a version 1 object are ignored. The result is a fresh object, so a migrated design never shares state with the defaults. The migration happens in `parseTapeDesign`, so it covers every reader: `parseMixtape` (saved tapes, on read), `decodeSharePayload` (links) and the designReducer `load` action. The stored record is not rewritten when it is only read, and is written as version 2 the next time the tape is saved.

- **Storage versions do not change.** `Mixtape.schema_version` stays 1 and the IndexedDB version stays 1. The design is a field inside the tape record, and IndexedDB versions only gate changes to stores and indexes, so no upgrade step is needed. This is the same approach `side_b_languages` and `origin` used.
- **The share payload envelope stays `v: 1`.** Its shape (`{v, format, a, b?, d, c?}`) did not change. The design inside it carries its own version, so a link made by this version has `d.schema_version: 2` and a link made earlier has `1`. Decoding accepts both. An older client that meets a version 2 link rejects it ("This tape can't be opened."), because it does not know the version.

**Older data is capped, not rejected.** The limits were 40 / 24 / 140 code points (J-Card title, sticker, dedication) before they were tightened to 30 / 20 / 80 so that more tapes fit in a share link. A saved or shared design with longer text still parses, and sanitization on parse cuts each field to the current limit (the start of the text is kept, and the dedication also keeps at most 4 lines). A saved tape shows the shorter text from then on, and a tape opened from an old link carries the cut text if it is saved or shared again. A unit test covers a version 1 design with 40 / 24 / 140 code points of text.

**Rendering.** User text renders only as React text nodes, or as SVG `<text>` nodes. Never use `innerHTML`, and never put user text in `style`, `className`, or URLs.

**Fonts.** Self-hosted through `@fontsource` packages and precached by the Service Worker, so they work offline (see "Hardware design system"). `printed` uses the system stack and needs no file.

**Accessibility.** Every ink-on-paper pair meets WCAG 4.5:1, enforced by unit tests: the four inks on every paper of every template (4 templates x 4 inks x 3 papers = 48 pairs, `src/themes/template.test.ts`) and on the original papers (`src/themes/ink.test.ts`). The shell and template pickers are native radios in a `fieldset` with a `legend`, and each radio is named and described through `aria-labelledby` and `aria-describedby`. Text fields have labels, a visible counter linked with `aria-describedby`, and a polite message that is spoken only while the limit is reached.

**Scope.** Design state lives in a separate `designReducer`, with an action for every field: `setShell`, `setLabelTemplate`, `setLabelTypography`, `setLabelInk` and `setLabelText` (for `j_card`, `center_sticker` and `spine`), `setSideNote` and `setDedication`, plus `load`. `no_track_skipping` and `tape_wear_level` are post-MVP and are not part of the schema.

## API Contracts

- `GET /search?q=<query>&limit=<n>` returns `{tracks: Track[]}` from the aggregator. Results are deduplicated by normalized (artist, title), keeping the result from the higher-priority source. Priority: SoundCloud > Spotify > Deezer > iTunes > Jamendo > Audius > Dataset. Spotify is post-MVP and the dataset is not a search source, but both stay in `SOURCE_PRIORITY` and the `Source` enum.
- `POST /tracks/resolve` takes `{track_ids: string[]}` and returns `{tracks: Track[]}`.
  - `track_ids` holds 1–100 items, each matching `^(sc|sp|dz|it|jm|au|ds)_[A-Za-z0-9]{1,64}$`. Anything else returns 422. Any valid request returns 200.
  - Duplicates are removed, keeping the first occurrence. The response keeps request order.
  - `sp_` and `ds_` IDs, IDs not found, unplayable tracks, and lookups that time out are omitted silently.
  - Each ID is looked up by its native ID in its own source, under the per-source timeout, with at most 5 lookups at once and an overall deadline of 8s (`TRACKS_RESOLVE_DEADLINE_SEC`, 2–15s). Pending lookups are cancelled at the deadline. Only counts are logged.
  - A lookup whose returned `track_id` differs from the requested one is rejected. Returned tracks get dataset `audio_features` enrichment like search results.
  - The client chunks requests at 50 IDs.
  - The client calls it for IDs from a shared payload that cannot be resolved from local IndexedDB, and for fresh `playback` URLs (see "Player and Sharing").
- `POST /tracks/resolve` re-fetches fresh `playback` URLs from the sources. Preview URLs from some sources (Deezer, for example) are signed and short-lived, so shared payloads must never rely on stored URLs. The client resolves fresh `playback` URLs when a tape loads while online, and again at Play when a URL is older than 10 minutes (see "Player and Sharing"). IndexedDB caches metadata only, and the MVP caches no audio (see "Player and Sharing").
- `POST /recommend-side-b` generates Side B.
  - Request: `{side_a_tracks: Track[] (1–100), intent: "SAME_VIBE" | "DEEP_CUT_DISCOVERY" | "PLOT_TWIST", max_side_sec: int 60–2700, exclude_track_ids?: string[] (0–300), languages?: string[] (0–12)}`. `max_side_sec` is the full Side B capacity.
  - `languages` is the language pool Side B may use (see "Side B Engine > Language pool"). Each item is one of `en, es, pt, fr, it, de, ja, ko, zh, ru, ar, hi` (lowercase ISO 639-1), with no repeats. An empty or omitted list means "Any language" and leaves the pipeline as it was. An unsupported code, a repeated code, more than 12 items or a non-list returns 422, on both endpoints.
  - `exclude_track_ids` lists tracks that must not appear in the result ("Regenerate Side B" sends the current Side B and the session history, see "Side B Regeneration"). Each ID matches the `POST /tracks/resolve` pattern, and anything else, or more than 300, returns 422. It defaults to `[]`. The exclusion applies to live tracks and to dataset tracks alike.
  - Response 200: `{side_b_tracks: [{track: Track, explainability_note: string, origin: "live" | "catalog", language: string | null}], reason: string | null, profile_match: {exact: int, estimated: int, ignored: int, estimated_by: {artist: int, genre: int, default: int}}, source_mix: {live: int, catalog: int}, fallback_reason: string, language_mix: {in_pool: int, unknown: int, out_of_pool: int}, language_fallback: bool}`.
  - `language` is the language the detector found for the track (an ISO 639-1 code from the list above), or `null` when it could not tell. It is always present, with or without a pool, and it is not part of `Track`.
  - `language_mix` is always present and `in_pool + unknown + out_of_pool == len(side_b_tracks)` (the model rejects anything else). With a pool, each entry is counted by its language tier (see "Language pool"). Without one, `in_pool` counts the entries with a detected language, `unknown` the rest, and `out_of_pool` is 0. `language_fallback` is true when any entry is `out` of a restricted pool, and always false for "Any language". The client derives both from the entries and the request when they are missing or do not add up.
  - `origin` is always present. `live` is a track found through an external catalog lookup for this request, and `catalog` is a dataset candidate resolved to a playable track (see "Side B Engine > Live-first sourcing"). The client reads a missing or unknown `origin` as `catalog`, and the legacy value `discovery` as `live`.
  - `source_mix` is always present, and `live + catalog == len(side_b_tracks)` (the model rejects anything else). It counts entries by `origin`, so an empty result is `{live: 0, catalog: 0}`. The client derives it from the entries when it is missing or does not add up.
  - `fallback_reason` is always present and says why the dataset filled in, or `none`: `none`, `too_few_live`, `live_timeout`, `live_rate_limited`, `live_error` or `live_disabled` (see the table in "Live-first sourcing"). It is a hint for the UI and never an error. With an empty `reason` such as `insufficient_audio_features`, nothing was attempted, so it is `none` (or `live_disabled` when live is off). Without a dataset (live-only) nothing fills in after live, so the value only says what live did: `live_timeout`, `live_rate_limited`, `live_error`, `too_few_live` (live gave less than `SIDE_B_LIVE_MIN_FILL`, or nothing, with no failure) or `none`. The client reads an unknown value as `none`.
  - `reason` is set only when `side_b_tracks` is empty. Values:
    - `insufficient_audio_features`: no Side A track can be used at all, so no profile can be built. Side B works for any usable Side A, with estimated features when a track is not in the dataset (see "Side B Engine"), so this is rare: it needs a Side A that is empty or made only of tracks with no artist, no title, no tags and no features. The value stays in the enum for compatibility.
    - `dataset_unavailable`: reserved. The backend no longer returns it, because Side B runs live-only when there is no dataset. The value stays in the enum, the client types and the telemetry vocabulary for compatibility.
    - `no_candidates`: no live track fit and the engine returned no dataset candidates for this intent (for example, Plot Twist when no row meets the 0.3 valence contrast). In live-only mode: the live pool was empty without any failure (or live is off), for example Plot Twist when no estimated live track is 0.3 away from the profile.
    - `no_playable_matches`: no live track fit, and dataset candidates existed but none resolved to a playable track that fits the side. In live-only mode: live ran and failed (`live_timeout`, `live_rate_limited` or `live_error`), or its picks did not fit the side.
  - `profile_match` is always present, for every `reason` and for a non-empty result. It says where the Side A mood profile came from:
    - `exact`: tracks whose features came from the request (`audio_features`) or from the dataset lookup by normalized (artist, title).
    - `estimated`: tracks whose features were estimated. `estimated_by` splits them by the tier that supplied the features: `artist` (mean of the dataset rows by that artist), `genre` (built from the track's genre and mood tags), `default` (the dataset centroid).
    - `ignored`: tracks that cannot be used at all (see "Side B Engine"). Under the current `Track` validation only a track with a blank artist and title, no matching tag and no features is ignored.
    - Invariants: `exact + estimated + ignored == len(side_a_tracks)`, and `estimated_by.artist + estimated_by.genre + estimated_by.default == estimated`.
    - Without a dataset the cascade runs without its dataset tiers: `exact` counts only the tracks that sent their own `audio_features`, `artist` is always 0, `genre` counts tagged tracks, and every other usable track is `default` (the static prior). The invariants hold.
    - The previous shape, `{matched, ignored}`, is gone. The client still reads it (`matched` as `exact`) and reads a missing or malformed `profile_match` as everything exact.
  - Invalid input returns 422. Any valid request returns 200, even when every source fails.
- `POST /recommend-side-b/replace` swaps one track of an existing Side B.
  - Request: `{side_a_tracks: Track[] (1–100), intent, max_side_sec: int 60–2700, side_b_tracks: Track[] (1–60), replace_index: int >= 0, exclude_track_ids?: string[] (0–300), languages?: string[] (0–12)}`. `side_b_tracks` is the current Side B in tape order, and the track at `replace_index` is the one to replace. `languages` works as in `/recommend-side-b`, and the replacement prefers the pool (see "Language pool").
  - Budget rule: the replacement must fit in `max_side_sec` minus the durations of the other `side_b_tracks` (the replaced one is not counted). Nothing longer is returned.
  - 422 when: `replace_index` is not smaller than `len(side_b_tracks)`; the budget is zero or negative (no time is left in `max_side_sec`); or any field fails the same validation as `/recommend-side-b` (an invalid or more than 300 `exclude_track_ids`, an unsupported or repeated `languages` code or more than 12 of them, `side_b_tracks` empty or over 60, `side_a_tracks` empty or over 100, `max_side_sec` out of range, an unknown `intent`).
  - Response 200: `{entry: {track, explainability_note, origin, language} | null, reason: "no_replacement" | null, profile_match, fallback_reason}`. `reason` is set exactly when `entry` is null (the model rejects anything else). `no_replacement` is a normal result: nothing else fits, so the client keeps the track. `profile_match` and `fallback_reason` have the meaning they have in `/recommend-side-b`. There is no `source_mix`, since there is one entry.
  - Never returned: any track of the current `side_b_tracks` (the replaced one included), any Side A track, and any `exclude_track_ids`, by `track_id` or `dedup_key`. The per-artist cap (2, or 1 for Deep Cut) counts the other Side B tracks. Genre quotas do not apply to a single slot.
  - It runs the same live-first pipeline for one slot. The live pool is built, scored and sampled with the intent's rules, up to 20 picks sampled, and the first that is allowed and fits the budget wins. When live finds nothing, up to 20 dataset candidates are weighed the same way, the first 10 are resolved to playable tracks, and the first one that is allowed and fits wins.
  - Neighbour-tempo preference: the sampling weight of each pick (live or dataset) is multiplied by `exp(-gap / 15)`, where `gap` is the mean BPM distance to the neighbours on the tape, half and double tempo counting as equal (`tempo_gap`). The neighbours are the previous and the next track, or the Side A's last tempo for the first slot. A gap of 8 BPM keeps about 59% of the weight and 30 BPM about 14%, so the preference is soft. Tempos of the neighbours come from the Side A cascade.
  - The note is built for the slot: its transition suffix refers to the previous track of the list (none for the first slot).
  - The request cap is half the full one (`max(1, SIDE_B_LIVE_REQUEST_CAP // 2)`, 10 by default), and the cache is the shared one. A failure in the live path falls back to the dataset the same way, with a WARNING (`side b replace: live failed, using the catalog only live_error=<Class>`; without a dataset the text is `no catalog to fall back on`). Without a dataset the replacement is live-only (see "Side B Engine > Live-only mode"), and `no_replacement` is returned when nothing fits the budget. One INFO line per request logs `side b replace: intent=<I> index=<n> budget=<s> <origin|none> fallback=<reason> cache_hits=<n> live_requests=<n> catalog=<available|unavailable> languages=<codes|any> lang_in=<n> lang_unknown=<n> lang_out=<n>`.

- `POST /telemetry` records one anonymous event the frontend reports (see "Telemetry (DynamoDB)"). It is rate limited (group `telemetry`).
  - Body, at most 1024 bytes, strict (unknown fields are rejected), discriminated by `event`:
    - `track_played`: `{event, track_id, side: "A" | "B", origin?: "live" | "catalog" | null, intent?: "SAME_VIBE" | "DEEP_CUT_DISCOVERY" | "PLOT_TWIST" | null, language?: <language code> | null, preview: bool}`. `track_id` matches the `POST /tracks/resolve` pattern, and `preview` must be a real boolean.
    - `tape_shared`: `{event, method, format: "C-60" | "C-90", side_a_count: int 0–100, side_b_count: int 0–100, languages?: string[]}`. `method` is one of `copy_bar`, `copy_modal`, `qr_svg`, `qr_png`, `native_share`, `email`, `whatsapp`, `telegram`, `x`, `nfc`. `languages` follows the `/recommend-side-b` rules (supported codes, no repeats, at most 12).
  - `202 {accepted: bool}`. The event is recorded after the response. `accepted` is `false` when the request carried an opt-out signal (`X-Cassette-Telemetry: off`, `Sec-GPC: 1` or `DNT: 1`), and nothing was recorded. It is `true` otherwise, even when telemetry is off on the server or the write later fails, because the write is best effort and the answer never depends on it. Nothing about the event is echoed.
  - `413 {"detail": "Payload too large"}` when `Content-Length` is over 1024, or the body read so far goes over 1024 bytes (reading stops there). `400 {"detail": "Bad request"}` when `Content-Length` is not a number. `422 {"detail": "Invalid event"}` for any body that fails validation, with a fixed message that never echoes the input. `429` when rate limited.
- `429` on rate limited routes. Over the limit, `GET /search`, `POST /tracks/resolve`, `POST /recommend-side-b`, `POST /recommend-side-b/replace` and `POST /telemetry` answer `429 {"detail": "Too many requests"}` with `Retry-After` (whole seconds, at least 1). Their other responses carry `X-RateLimit-Limit` and `X-RateLimit-Remaining`. See "Rate limiting".
- `GET /health` returns `200 {"status": "ok"}`, and `HEAD /health` is allowed for probes that use it. It is constant: it reads no app state, calls no source and no database, and has no rate limit.

## Dataset

- Canonical columns: `track_id` (dataset row id), `artist`, `title`, `tags`, `energy`, `valence`, `tempo`, `danceability`, with optional `duration_sec` and `popularity` (0–100). The loader keeps the internal field name `dataset_id` and accepts both `track_id` and `dataset_id` as the column name.
- The default is a local `DATASET_PATH` (CSV/JSON). S3 loading is optional (task 2.1b).
- The dataset is used for `audio_features` enrichment, as the base that estimates the mood of Side A tracks and of live Side B tracks, and as the Side B catalog fallback (see "Side B Engine > Live-first sourcing"). It is optional: without it Side B runs live-only (see "Side B Engine > Live-only mode"). It is not a search source.
- Vector index: FAISS, in-process.
- The MVP dataset does not use Spotify-derived data for training.
- `scripts/build_dataset.py` builds the local dataset from public Deezer and Audius metadata. It writes to `backend/local/dataset.csv`, which is gitignored and for local testing only, not for redistribution.
- `tempo` is the BPM measured by the source, with a genre-range half/double correction for double-time values.
- `energy`, `valence`, and `danceability` are deterministic estimates from metadata: genre priors, tempo, Deezer loudness, and Audius mood and key. They are not audio measurements.
- The heuristic tables and estimators (`GENRE_PRIORS`, `GENRE_BPM_RANGE`, the mood and mode deltas, the weights, `GENRE_ALIASES`, tempo correction and the `base_*` and `estimate_*` functions) live in `app/dataset/heuristics.py`. The builder and the Side B engine share them, so a Side A track estimated at request time and a dataset row built offline use the same rules. The builder adds a deterministic jitter to the `base_*` values (`estimate_*`). The engine does not. `scripts/build_dataset.py` imports them and its output is unchanged.
- `GENRE_ALIASES` maps lowercase source tags to one or more `GENRE_PRIORS` keys (iTunes `primaryGenreName`, Audius `genre`, SoundCloud and Jamendo genres). A tag that is already a prior key needs no entry, a tag with several keys averages them, and an unknown tag maps to nothing. Moods use the existing `MOOD_*_DELTA` tables.
- `feature_source` records the origin of each feature per row, for example `tempo:deezer_bpm_halved;energy:heuristic`. The loader ignores it.
- Tracks over 1200 s and tracks without BPM are skipped by default.
- Per-genre limits. By default each genre accepts a cap derived from `--target` (28 per Deezer genre and 10 per Audius genre for `--target 400`). `--per-genre-deezer N` and `--per-genre-audius N` set the cap directly, for a deeper dataset. `--max` accepts up to 1500 (default 500). Defaults are unchanged.
- Recommended deeper rebuild, run from `backend/` (several minutes, rate limited; a Deezer BPM is missing for about 70 percent of chart tracks, so expect about 3 requests per accepted row): `.venv/bin/python -m scripts.build_dataset --target 1000 --max 1200 --per-genre-deezer 75 --per-genre-audius 20`, then `.venv/bin/python -m scripts.merge_dataset --base local/dataset.csv --extra local/dataset.manual.csv --out local/dataset.csv`. Copy the current `dataset.csv` aside first, because the build overwrites it. The merge keeps an existing `dataset.generated.csv` as is, so that backup is the generated file of an earlier run. A rebuild of this size gave 987 rows (949 built, 38 manual added): metal went from 28 to 71, rock from 38 to 95 and alternative from 46 to 103. Genres whose charts have few tracks with a BPM (folk, jazz, latin, electronic) stay below their caps.
- Side B quality is limited by these estimates.
- `scripts/merge_dataset.py` puts a hand-made CSV back into the generated one: `.venv/bin/python -m scripts.merge_dataset --base local/dataset.csv --extra local/dataset.manual.csv --out local/dataset.csv`, run from `backend/`. It reuses the builder's `DatasetRow` validation, atomic write and loader check.
  - Rows match by `dedup_key(artist, title)`. When a key is in both files, the base (generated) row wins and the conflict is printed.
  - A key that would be ambiguous in the result is dropped with all its rows (two rows in the base, or two in the extra with no base row), as are rows with an empty key part.
  - A `track_id` that is already taken gets a deterministic new id (`<id>_x2`, `<id>_x3`, ...). Base rows keep their ids, and each rename is printed. Ids must stay unique because Side B keys candidates by `dataset_id`.
  - The output has the base file's columns. Extra rows with no `feature_source` get `tempo:manual;energy:manual;valence:manual;danceability:manual;popularity:manual`.
  - The summary prints the rows in base, rows in extra, rows added, conflicts kept from base, ambiguous keys dropped, and the final total. If the loader check fails (every row valid, every key unambiguous), `--out` is left unchanged.
- Backups in `backend/local/`, never overwritten once they exist: `dataset.manual.csv` is the builder's copy of a hand-made file it replaces, and `dataset.generated.csv` is the merge script's copy of the base when `--out` is the base file. `--out` may not be the extra file.
- After a merge, restart the backend to load the new file.

## Side B Engine

The engine is a pure module (`app/recommender/`) that works on the loaded dataset rows. It does not call external sources. It builds the Side A profile and ranks the dataset candidates, which are the catalog fallback of "Resolution and fitting". Live-first sourcing, the primary Side B source, is assembled around it (see "Live-first sourcing"), and `POST /recommend-side-b` and `POST /recommend-side-b/replace` are the endpoints (see "API Contracts").

**Vector.** `[energy, valence, tempo_norm, danceability]`, with `tempo_norm = clip((tempo - 60) / 140, 0, 1)`. A missing `danceability` is imputed with the dataset mean, or 0.5 when no row has it. Distance is L2 over float32 vectors (`faiss.IndexFlatL2`). Ties break by `dataset_id`, so results are deterministic.

**Side A features (four-tier cascade).** Every Side A track gets features, so Side B works whatever songs are on Side A. The first tier that succeeds wins (`app/recommender/estimate.py`):

1. `exact`: the track's own `audio_features`, or the dataset row found by normalized (artist, title) (`dedup_key`). `danceability` comes from the row, or is the imputed dataset mean.
2. `artist`: the dataset has rows by the same normalized artist, and the features are the mean of those rows (`VectorIndex` precomputes the artist keys, counts and means). The full normalized artist is tried first. Then the first artist of a multi-artist string, split on `,`, `&`, ` x `, `feat.`, `ft.` and `featuring`. The split is used for this fallback only: `dedup_key` is never changed, so exclusion of Side A rows and the exact lookup behave as before.
3. `genre`: one or more tags map through `GENRE_ALIASES` (genres) or the mood map. The features come from the shared heuristics (`app/dataset/heuristics.py`): the matched genre priors are averaged (each genre once), the mean mood delta is added when a mood tag is present, and the tempo is the genres' typical BPM, since a Side A `Track` has no BPM. A mood-only track uses the neutral default prior. There is no jitter, so the estimate is a pure function of the tags.
4. `default`: the dataset centroid, the mean vector of all rows, or the static prior when there is no dataset (see "Live-only mode"). It keeps Side B working with no signal at all.

The cascade uses only the `Track` fields (`artist`, `title`, `tags`, `audio_features`) and the loaded dataset. It makes no network call. Tag coverage depends on the source: iTunes gives `primaryGenreName`, Audius gives genre and mood, and Deezer search results usually have no tags, so a Deezer track is estimated by artist or falls to the centroid.

**Side A profile.** A weighted mean of the Side A vectors, with the named constants `EXACT_WEIGHT = 1.0`, `ARTIST_WEIGHT = 0.75`, `GENRE_WEIGHT = 0.5` and `DEFAULT_WEIGHT = 0.25`. The profile summary (`energy`, `valence`, `tempo`) is weighted the same way. A track on the `default` tier carries no information about this Side A, so it contributes nothing as soon as at least one `exact`, `artist` or `genre` track exists: otherwise it would pull the profile toward the dataset average. When every track is `default`, the profile is the centroid. The smoothing start tempo is the tempo of the last Side A track that contributes to the profile, which may be an estimate.

**Ignored and insufficient.** A track is `ignored` only when it cannot be used at all: it falls through to `default` and has neither an artist nor a title to speak of (`Track` accepts blank strings). Every other track is usable, because a dataset always has a centroid and live-only mode has the static prior. `insufficient_audio_features` is returned only when no Side A track is usable (an empty list in a direct engine call, or tracks that are all ignored). With no vector index, or an empty one, the engine still builds the profile (see "Live-only mode") and returns no candidates and no `reason`. The engine never raises.

**Profile counts.** Every result reports the Side A tracks by tier, whatever the `reason` (`SideBResult.counts`: `exact`, `artist`, `genre`, `default`, `ignored`, which add up to the number of Side A tracks). Without a dataset only a track's own `audio_features` count as `exact`, tagged tracks are `genre` and the rest are `default`. The API returns them as `profile_match` (see "API Contracts"). When some tracks were estimated, the Side A values a note quotes are profile values that include the estimates, and the notes carry no caveat: the UI explains it. In the client, a track with `audio_features` carries a small "Mood data" pill next to its source badge (visible text "Mood data", accessible text "Has mood data") in search results, Side A and Side B. The pill means catalog data, and estimated tracks get no pill. After a Side B is generated, the Side B panel shows one neutral line that never reads as an error. With every track exact it shows nothing. With estimates it says "Mood profile: 2 tracks from our catalog, 3 estimated from artist/genre info." (tracks that fell to the default are named as "without mood info (not used)"). When every track fell to the default it says "We didn't have mood info for these tracks, so this Side B is a general mix — add a track marked “Mood data” to steer it." Generating is never blocked because tracks lack mood data. The rare `insufficient_audio_features` message reads "We couldn't use these Side A tracks to build a mood profile — try adding a different track."

**Genres and buckets.** Mood distance alone can rank a dark electronic row above a metal one for a metal Side A, so Same Vibe and Deep Cut also look at genre (`app/recommender/genres.py`). Plot Twist does not.

- *Canonical genres.* `canonical_genres(tags)` (`app/dataset/heuristics.py`) maps tags to the keys of `GENRE_PRIORS`: a tag that is already a key stays, `GENRE_ALIASES` maps the others, and everything else is dropped. Moods are not genres.
- *Related genres.* `GENRE_RELATIONS` is a symmetric table, built from this list of pairs: metal~rock, rock~alternative, metal~alternative, hip-hop~r&b, r&b~jazz, folk~acoustic, ambient~classical, electronic~pop, latin~reggae, latin~pop. A genre is not related to itself. A test checks the symmetry and that every name is a prior key.
- *Side A genre profile.* A weighted distribution over canonical genres, normalized to sum to 1. Each Side A track adds its genres with its cascade tier weight (exact 1.0, artist 0.75, genre 0.5), split evenly across its genres so a track adds its whole weight once. `default` tracks add no genres. Where the genres come from: `exact` is the track's own tags plus the tags of its matched dataset row. `artist` is the union of the tags of that artist's dataset rows (`VectorIndex` precomputes the per-artist sets, using the same artist key as the features fallback). `genre` is the track's tags. When no track has genres the profile is empty and genre re-ranking is off: ranking and notes are exactly as before.
- *Affinity and buckets.* `VectorIndex` precomputes each row's canonical genres. For a candidate, `direct` is the sum of the profile weights of the genres it shares, and `related` is `0.5 *` the sum of the weights of the profile genres related to any of its genres. A profile genre counts once, and not at all when the candidate shares it. `affinity = min(1, direct + related)`. The bucket is `same` when `direct > 0`, `related` when `direct == 0` and `related > 0`, and `other` otherwise.
- *Tiered fill (Same Vibe and Deep Cut).* Each intent keeps its score and filters (distance for Same Vibe; distance plus the popularity penalty, the Side A artist exclusion and the one-per-artist cap for Deep Cut). One `same` bucket for every shared genre let mood decide everything (a Slipknot + Dua Lipa Side A returned all pop), so the `same` picks are split by proportional genre quotas (`app/recommender/quotas.py`), then `related`, then `other`. Plot Twist is unchanged.
- *Quotas.* The Side A genre profile is a set of weights `w_g` that sum to 1. Integer quotas `q_g` over `limit` come from the largest-remainder method: `floor(limit * w_g)` each, then the leftover slots go one by one to the largest fractional remainders, ties by heavier weight, then alphabetically. The quotas add up to `limit`.
- *Minimum share.* Every Side A genre with `w_g >= MIN_GENRE_SHARE` (0.15) gets at least one slot when `limit` allows it (`limit` is at least the number of such genres). A genre that would get 0 takes one slot from the genre holding the most (ties: the lighter one, then the later name), never dropping a protected genre to 0. A genre under 0.15 may get nothing.
- *Assignment.* A candidate that shares a Side A genre is assigned to the one it shares with the highest weight, ties alphabetically. This is the `genre` of its `same` match, so the note names it. A candidate that shares none is `related` or `other`, as before.
- *Fill order.*
  1. Each Side A genre takes its best candidates by the intent's score, up to `q_g`. The per-artist cap (shared by all genres) and Deep Cut's Side A artist exclusion apply.
  2. A genre that runs out gives its unused slots to the Side A genres that still have candidates, split in proportion to their weights with largest remainder (no minimum). This repeats until the limit is reached or no genre can take more.
  3. `related` candidates fill what is left, those related (`GENRE_RELATIONS`) to a genre that ran short first (the heavier short genre first), then any related candidate, each by score. Finally `other`.
- *Selection order.* The picks are returned with the Side A genres merged in proportion to the picks each made (so any prefix of the list follows the weights, which matters because fitting keeps the first tracks that fit), each genre by score, then `related`, then `other`. Final output order is the BPM smoothing, so genres interleave without extra work. A single-genre profile gives the same list as the old bucket fill, and an empty profile still skips all of this.
- *Pool.* With tiering the pool is `min(len(index), max(limit * 20, 300))`, so it reaches same-genre rows that are far away in mood space. The pool widens to the whole index unless every Side A genre filled its own quota: a redistributed, `related` or `other` pick is only valid once every row of the Side A genres has been seen. Without tiering the pool stays `limit * 10`.
- *Plot Twist.* No tiers: the valence-contrast filter and the distance-to-target ranking are unchanged, and cross-genre jumps stay allowed. Its candidates only carry the genres the note compares.
- *Known limit.* The dataset is small, and a thin genre (metal has 71 of 987 rows after the deeper rebuild, with at most 2 per artist) can run out. Its slots go to the other Side A genres first, and Side B continues with `related` and then `other` rows only when no Side A genre has candidates left. The notes say so (see "Explainability").

**Common rules.** Dataset rows whose normalized (artist, title) key matches a Side A track are always excluded. At most 2 tracks per artist (1 for Deep Cut).

**Intents** (`Intent` values: `SAME_VIBE`, `DEEP_CUT_DISCOVERY`, `PLOT_TWIST`):

- *Same Vibe:* rank by L2 distance to the profile. With genres on Side A, fill by genre quota (see "Genres and buckets").
- *Deep Cut Discovery:* search with `k >= limit * 10` (capped at the index size). Exclude every row that has an artist credited on Side A, in any position of its credit (strict multi-credit rule, case-insensitive and normalized: "Dua Lipa & Elton John" is excluded by a Side A with either artist, see "Live-first sourcing"). Score = distance + `0.15 * obscurity_penalty`. The penalty uses `popularity / 100` when the row has a popularity, and the artist's row frequency otherwise (the artist's row count in the dataset divided by the maximum artist row count). Rank by score ascending. The penalty only nudges the ranking, so a high-popularity row can still be selected. With genres on Side A, the search pool and the quota fill described in "Genres and buckets" apply, with the exclusion, the penalty and the one-per-artist cap kept inside them.
- *Plot Twist:* target = profile with `valence' = 1 - valence`. When `|valence' - valence| < 0.3`, move `valence'` to `valence ± 0.3`, clamped to [0, 1], in the direction away from the profile. Energy, tempo, and danceability stay. Rank by distance to the target. Only candidates whose valence differs from the profile valence by at least 0.3 are eligible (compared with a 1e-9 float tolerance). The filter is never relaxed, so Plot Twist may return fewer than `limit` entries, or none. When the profile valence is exactly 0.5, the flip has no contrast and the target pushes up to 0.8, never down.

**BPM smoothing.** After selecting the top `limit` candidates, reorder them greedily by nearest tempo, starting from the tempo of the last Side A track that contributes to the profile, estimated or not. Half and double tempo count as equivalent: `min(|a-b|, |2a-b|, |a-2b|)`. Ties break by score, then `dataset_id`. Smoothing never changes which candidates were selected.

**Explainability.** Deterministic English templates per intent, with rounded values and lowercase genre names, and no source names or URLs. These are the templates of dataset tracks, which end with ` (from our mood catalog)` in a response. Live tracks have their own templates (see "Live-first sourcing > Notes"). Notes state only what the engine guarantees: a genre named as shared or related is always one of the candidate's own canonical genres. Deep Cut says it is from an artist not on Side A, plus " (popularity N)" only when the row has a popularity, and never claims the artist is lesser-known. Plot Twist says it flips the mood from valence A to B, which the contrast filter makes true. When the tempo delta from the previous track is 8 BPM or less (half/double included), the note ends with " Smooth transition from X to Y BPM."

| Intent | Bucket | Template |
| --- | --- | --- |
| Same Vibe | `same` | `Same Vibe: metal like your Side A — energy 0.90 and valence 0.30 match (0.88 / 0.28) at 140 BPM.` |
| Same Vibe | `related` | `Same Vibe: rock, close to your Side A's metal — energy 0.90 and valence 0.30 match (0.88 / 0.28) at 140 BPM.` |
| Same Vibe | `other` | `Same Vibe: closest mood in the catalog (no metal tracks left) — energy 0.90 and valence 0.30 match (0.88 / 0.28) at 140 BPM.` |
| Same Vibe | no profile | `Same Vibe: energy 0.90 and valence 0.30 match your Side A (0.88 / 0.28) at 140 BPM.` |
| Deep Cut | `same` | `Deep Cut: metal from an artist not on your Side A (popularity 23).` |
| Deep Cut | `related` | `Deep Cut: rock, close to your Side A's metal, from an artist not on it (popularity 23).` |
| Deep Cut | `other` | `Deep Cut: similar mood to your Side A (no metal tracks left) from an artist not on it (popularity 23).` |
| Deep Cut | no profile | `Deep Cut: similar mood to your Side A from an artist not on it (popularity 23).` |
| Plot Twist | genre differs | `Plot Twist: jumps from metal to pop — keeps the energy (0.80) but flips the mood from valence 0.30 to 0.75.` |
| Plot Twist | same genre | `Plot Twist: stays in metal but flips the mood from valence 0.30 to 0.75.` |
| Plot Twist | a side has no genre | `Plot Twist: keeps the energy (0.80) but flips the mood from valence 0.30 to 0.75.` |

In `same`, the genre is the heaviest one the candidate shares with Side A. In `related`, it is the candidate's genre related to the heaviest related Side A genre. In `other`, "no X tracks left" names the top Side A genre: every row of that genre that passed the filters was already picked, because the pool widens to the whole index before a lower bucket is used. That claim is about the dataset, not about what resolved to a playable track. For Plot Twist, "stays in" means the top Side A genre is one of the candidate's genres, and "jumps" means it is not, in which case the candidate's main genre (the heaviest in the profile, then by name) is named. The `(popularity N)` part and the transition suffix work as in the plain templates.

**Index data.** `VectorIndex` precomputes, once per row, the `dedup_key`, the normalized artist key, the canonical genres, the detected language (`language_at`, see "Language pool") and the artist row counts, and once per index the mean features and the genre union of each artist and the dataset centroid, so the engine does not recompute them per request. `DatasetRow` is frozen, and rows are shared across requests by the vector and feature indexes. Frozen is shallow: `tags` is still a list and must not be modified. If building either index fails at startup, the app starts with an empty feature index and no vector index.

**Engine output** (internal, not the public API contract): `SideBResult { intent, entries: SideBCandidate[], reason: str | None, profile: {energy, valence, tempo} | None, counts: ProfileCounts {exact, artist, genre, default, ignored}, last_tempo: float | None, genre_profile: GenreProfile }` and `SideBCandidate { row: DatasetRow, score: float, explainability_note: str, match: GenreMatch | None, origin, live, tempo_estimated, language: str | None }`. `SideBResult` also has `reserve`, the `out` tier candidates of a restricted language pool (empty otherwise). Task 2.3 maps each candidate to a playable `Track` and wraps it with `explainability_note`. `GenreProfile` holds the Side A genre weights (empty when off). `GenreMatch { bucket: same | related | other | None, genre, side_a_genre, affinity }` is what the notes use: `bucket` is None for Plot Twist, and the whole `match` is None when the profile is empty. Neither is part of the API response.

### Live-only mode (no dataset)

The dataset is gitignored, so a deployment such as Render may have none. Side B then runs live-only instead of answering `dataset_unavailable`.

- **Trigger.** The vector index is `None` or empty, for any reason: `DATASET_PATH` unset, the file missing, or a failed load or index build (`catalog_available(vector_index)` is false). The same function decides it in `build_side_b`, `build_replacement`, the log lines and telemetry.
- **Profile.** The same cascade, without the dataset tiers (an empty `VectorIndex`, `NO_DATASET_INDEX`, and no feature index):
  - `exact`: only tracks that send their own `audio_features`. The dataset lookup is not used.
  - `artist`: unavailable, so it is always 0.
  - `genre`: built from the tags with the shared heuristics (`app/dataset/heuristics.py`), which need no dataset.
  - `default`: the static prior `STATIC_PRIOR` (`app/recommender/estimate.py`), the mean of `GENRE_PRIORS` over energy, valence, danceability and typical tempo, computed with `math.fsum` so it is the same on every run. With the 14 genres it holds today: energy 0.5507, valence 0.505, danceability 0.5464, tempo 108.14 BPM. A missing danceability is imputed with the prior's.
  - A `default` track still contributes nothing as soon as one `exact` or `genre` track exists. `profile_match` counts stay honest and `exact + estimated + ignored == len(side_a_tracks)`.
  - The genre profile is built from the same tiers. It may be empty (an untagged Side A), in which case the genre quotas are off, as before.
- **Live pool.** Unchanged: the same sources (Deezer related, top and charts, Audius trending, iTunes with the credit check), request cap, cache, deadline, weighted sampling and intent rules. That includes the strict multi-credit exclusion of Side A artists in Deep Cut, and the Plot Twist contrasting genres with the 0.3 track-level valence filter on estimated features. Language tiers and `exclude_track_ids` apply. With an untagged Side A the pool has no genre sources (the artist genres came from the dataset), so it is smaller than in hybrid mode, and Plot Twist from an all-`default` profile (valence 0.505) usually finds nothing 0.3 away.
- **No catalog fallback.** Whatever live fits is returned. If live produces nothing, the answer is still 200 with an empty list. Every entry has `origin: "live"` and `source_mix.catalog` is 0. `reason` is `no_playable_matches` when live ran and failed, or found picks that did not fit, and `no_candidates` when the pool was empty without a failure or live is off. `fallback_reason` tells the truth about live (`live_timeout`, `live_rate_limited`, `live_error`, `too_few_live`, `none`, or `live_disabled`). `insufficient_audio_features` still applies when no Side A track is usable. `dataset_unavailable` is reserved and never returned.
- **Replace.** Uses the same path and returns `no_replacement` when nothing fits the budget.
- **Hybrid.** With a dataset nothing changes. `tests/test_hybrid_equivalence.py` compares the output of fixed scenarios (seeded RNG, fake providers) with a golden file recorded before live-only mode existed.
- **Observability.** The Side B and replace INFO lines carry `catalog=available|unavailable`, and telemetry items carry `cat` (`1` or `0`).

### Resolution and fitting

`POST /recommend-side-b` turns the engine's dataset candidates into playable tracks that fit the side. This is the catalog fallback: it runs when live tracks cover less than `SIDE_B_LIVE_MIN_FILL` of the side, or live is off or failed, and it fits into the seconds that live left, under the same exclusions and per-artist caps.

- **Over-fetch.** Request `N = min(60, ceil(max_side_sec / 210) * 3)` candidates from the engine, in selection order (with Side A genres: the quota merge, then `related`, then `other`; see "Genres and buckets").
- **Resolution.**
  - Search each candidate through the aggregator with the query `"{artist} {title}"` and `limit=5`.
  - Accept only the first result whose normalized `dedup_key(artist, title)` exactly equals the candidate's. The aggregator keeps one result per key and prefers the higher-priority source, so the match comes from the highest-priority source that has a playable version.
  - Run at most 5 resolutions at once.
  - The overall deadline is 8s. When it expires, cancel what is still pending and use what has resolved.
  - Failures are skipped silently.
- **Fitting.**
  - Go through the resolved candidates in engine order (the selection order above).
  - Use the resolved `Track.duration_sec`.
  - Skip any track that doesn't fit and keep going. A track that fills the remaining capacity exactly is allowed.
  - Drop tracks whose `dedup_key` or `track_id` matches Side A, a track already in Side B, or `exclude_track_ids`.
- Enrich the final tracks' `audio_features` from the feature index.
- Reorder the final selection with BPM smoothing, starting from Side A's last tempo.
- Rebuild every `explainability_note` on the final order, so the transition suffix always refers to the previous track on the tape. Live and dataset tracks are smoothed and annotated together, and a dataset note ends with ` (from our mood catalog)`.

### Live-first sourcing

**Purpose.** The dataset is a closed list of rows, so the same Side A would always get the same Side B. Side B is therefore live-first: tracks found through external catalog lookups around the Side A are the primary source, and the local dataset fills in only what they cannot. The dataset keeps three roles: `audio_features` enrichment, the base the Side A cascade estimates mood from (for live tracks too), and the catalog fallback. The engine itself is unchanged and calls no external source. Live sourcing lives in the assembly step (`app/recommender/discovery.py`, `live_pool.py`, `live_select.py`, `live_cache.py`, `resolve.py`, `replace.py`).

**Provider.** `DiscoveryProvider` is the seam and `LiveDiscovery` is its only implementation. All three sources are keyless and go through the shared HTTP client under the per-source timeout (1.5–2 s). Tracks are normalized with each source's own adapter parser, so they are ordinary `Track` objects (`dz_`, `au_`, `it_` IDs, with their `source_badge`), and only playable ones are kept. Popularity does not belong to `Track`, so it travels next to it as `rank`: the Deezer `rank` or the Audius play count (higher is more popular, comparable only within one source). iTunes has none. Any error, timeout, error payload or malformed answer gives an empty result, and nothing is raised.

| Source | Lookups used |
| --- | --- |
| Deezer | `GET /search/artist` (an artist counts only when its normalized name equals the requested one), `/artist/{id}/related` (10), `/artist/{id}/top` (10), `/chart/{genre_id}/tracks` (50, or 100 for Deep Cut). |
| Audius | `GET /v1/tracks/trending?genre=&time=` (25), with the track's `play_count` and its `bpm` when the artist set one. The `time` window (`week`, `month` or `allTime`) is picked at random. Audius artist search is not used: a name search returns fan accounts that share the name. |
| iTunes | `GET /search?term=<artist>&entity=song&attribute=artistTerm` (15). The term also matches collaborations and namesakes, so a result is kept only when the artist is credited on the track (the credit check, `credit_keys`). |

**Pool per intent.** The Side A artists are the distinct first credited artists. Up to `SIDE_B_LIVE_ARTIST_SAMPLE` of them are sampled at random. For each sampled artist that Deezer finds, 1 or 2 related artists are picked at random. The Side A's top two genres feed the genre sources.

- *Same Vibe:*
  - Deezer: the top tracks of each found Side A artist (3 kept at random per artist, a small share), the top tracks of each artist's 1–2 related artists, and the chart of each of the Side A's top two genres.
  - Audius: the trending list of the Side A's top genre.
  - iTunes: the songs of one related artist, for source variety.
- *Deep Cut Discovery:*
  - Deezer: the top tracks of related artists only, and genre deep cuts, which are the lower half by `rank` of the chart (100 tracks) of each of the Side A's top two genres.
  - Audius: the trending list of the top genre.
  - iTunes: the songs of one related artist.
  - Side A artists are excluded as related artists and as the artist of a track (see the credit rule below).
- *Plot Twist:* the chart (Deezer) and the trending list (Audius, when the genre has one) of the 1–2 contrasting genres. See "Plot Twist genre choice".

Tracks that duplicate Side A (by `track_id` or `dedup_key`), are unplayable or repeat an earlier pool track are dropped from every pool.

**Strict multi-credit exclusion (Deep Cut).** A track's `artist` often lists several credits ("Drake feat. Rihanna"). In Deep Cut, a track is excluded when any artist credited on it is on Side A, or when its full credit string equals a Side A credit. `credit_keys` splits on `,`, `&`, ` x `, `feat.`, `ft.` and `featuring`, and the Side A keys are the union over its tracks (`side_a_credit_keys`). The same rule applies on the live path (the related-artist lists and every pool track) and on the catalog path (the engine checks each dataset row against the Side A keys, precomputed per row in `VectorIndex`). It never changes a track's `dedup_key`.

**Request planning.** One Side B request makes at most `SIDE_B_LIVE_REQUEST_CAP` real requests (default 20), and at most 4 run at once (`DISCOVERY_CONCURRENCY`, separate from the 5 of candidate resolution). The pool reserves requests in this order, and never plans more than the provider has left: genre sources (charts, trending), finding the sampled artists, related-artist lists, own top tracks (Same Vibe), the top tracks of the picked related artists (everyone gets a first before anyone gets a second), then the one iTunes lookup. The provider enforces the cap, a failed request counts, and a cache hit does not (see "Cache").

**Cascade features.** A live track has no dataset row, so each pick gets a stand-in row built with the Side A cascade (`exact`, `artist`, `genre`, `default`). The cascade needs genres, which a catalog track does not carry, so the track inherits them from where it was found and receives them as its tags:

- A chart or trending track takes the chart or trending genre.
- A track from a related artist takes that artist's own dataset genres when the dataset has the artist, else the genres of the Side A artist it came from, else the top genre of the Side A profile.
- A track from a Side A artist's own top list takes that artist's genres (the union of the genres the cascade gave their Side A tracks, else their dataset genres).

Audius `bpm` is a measurement. When a track has one, it replaces the estimated tempo after the same genre-range half/double correction and 60–200 fold the dataset builder uses, and the tempo no longer counts as estimated. On the `genre` tier it also feeds the genre mood estimate (energy and valence depend on tempo), so those values and the Plot Twist filter vary from track to track. On the `exact` and `artist` tiers the energy, valence and danceability stay the dataset values, and only the tempo takes the measurement. Without a `bpm`, the tempo comes from the cascade and counts as estimated unless the tier is `exact`. Only the stand-in row carries these values. The `Track` in the response is not changed: its `audio_features` still come from the dataset enrichment only, so the "Mood data" pill stays true to catalog data.

**Plot Twist genre choice.** A genre is eligible when it has a Deezer chart or an Audius trending list. There is no minimum distance at this level: a profile near the middle has no genre 0.3 away. The winner is the genre whose prior valence (`GENRE_PRIORS`) is farthest from the profile valence. Genres within 0.05 of the best distance tie, and the RNG picks among them (sorted by name, so a seed fixes the choice). The number of genres is 1 or 2 (random), and the second is chosen the same way without the first. The contrast that matters is per track: a live track is kept only when its estimated valence differs from the profile valence by at least 0.3 (the same filter as dataset candidates, with a 1e-9 tolerance). The filter is never relaxed, so Plot Twist may return fewer tracks than the side holds.

**Scoring.** Live picks are scored like dataset rows of the same intent (lower is better), on the stand-in row's vector:

- Same Vibe: L2 distance to the Side A profile vector.
- Deep Cut: that distance plus `OBSCURITY_WEIGHT` (0.15) times the pick's popularity percentile in the pool, so less popular tracks score better. The percentile is per source (0 least popular, 1 most), tied values share the mean position, a missing popularity counts as 0.5 and a lone known one as 0. Picks below the median of their source are flagged `lesser_heard` for the note.
- Plot Twist: distance to the target, the profile with the valence flipped (see "Intents").

**Selection.** Selection is random but favours good scores, in three steps.

1. *Weights.* Each pick gets weight `exp(-(score - best) / LIVE_TEMPERATURE)`, with `LIVE_TEMPERATURE = 0.15`. A pick 0.15 farther than the best is `e` times less likely to be drawn first, and one 0.45 farther is about 20 times less likely. A lower value would make the output nearly deterministic, a higher one nearly uniform.
2. *Draw.* The picks are put in a random order by weighted sampling without replacement (an exponential race: each pick gets `-ln(1 - u) / weight` and the picks are taken in increasing order). The uniform numbers `u` are assigned in `track_id` order, so a seed fixes the result whatever the pool order.
3. *Proportional quotas.* Same Vibe and Deep Cut with a Side A genre profile fill by the proportional genre quotas of "Genres and buckets" (largest remainder, minimum share, redistribution), using each pick's inherited genres, with the draw as the order inside each genre. Plot Twist ignores genre and takes the draw in order.

**Per-artist caps.** At most 2 tracks per artist on a side (1 for Deep Cut), on both paths. The caps apply while sampling and again while fitting, and the catalog path counts the live tracks already placed.

**Fitting.** The sampled picks go into the side in order, using `Track.duration_sec`. A pick that does not fit is skipped and the scan goes on. An exact fit is allowed. Side A tracks, `exclude_track_ids`, repeated tracks (by `track_id` or `dedup_key`) and artists at their cap are skipped. The number of live picks sampled is `N = min(60, ceil(max_side_sec / 210) * 3)`, the same over-fetch as the catalog.

**Catalog fallback.** The dataset candidates (see "Resolution and fitting") are used when live tracks cover less than `SIDE_B_LIVE_MIN_FILL` (default 0.85) of `max_side_sec`, and for the whole side when live is off, late, rate limited, empty or raises. They are resolved in the time that is left of the overall deadline (at least 0.5 s) and fitted into the remaining seconds of the same fitter, so the exclusions and caps are shared. `fallback_reason` records why:

| `fallback_reason` | Meaning |
| --- | --- |
| `none` | Live tracks filled the side, or nothing was attempted because there is no profile to score with. |
| `too_few_live` | Live gave some tracks, or none without any failure, but less than `SIDE_B_LIVE_MIN_FILL`. |
| `live_timeout` | No live track, and lookups timed out or the live deadline passed. |
| `live_rate_limited` | No live track, and a source answered 429 (iTunes also 403) or Deezer's quota error. Checked before the others. |
| `live_error` | The live path raised, or no live track and only failed lookups. |
| `live_disabled` | `SIDE_B_LIVE_ENABLED` is off, or there is no provider. |

**Exception guard.** Live never fails Side B. Any exception in the live path (building the pool, selecting, fitting, or building a live note) falls back to the dataset-only side, with `fallback_reason: live_error` and one WARNING that logs only the error class (`side b: live failed, using the catalog only live_error=<Class>`). A note failure after fitting discards the live picks and rebuilds the side from the catalog. If the catalog path also fails with nothing live to fall back from, the exception is not swallowed.

**Deadline.** The whole request runs under `SIDE_B_RESOLVE_DEADLINE_SEC` (default 8 s). The live path may use `LIVE_DEADLINE_SHARE` of it (0.7, 5.6 s by default). A pool that is late is cancelled and counted as a timeout, and the catalog gets the time that is left, never less than 0.5 s. If live finishes early, the catalog gets all the time it saved.

**Cache.** One `LiveCache` serves the whole process (it lives on `app.state`) and every request shares it.

- Each lookup is cached by its arguments (source, kind, artist or genre, limit, window). Only successful answers are stored: a failure is never cached and is retried by the next request. An empty but successful answer is a result like any other.
- It is a TTL cache (an entry expires `SIDE_B_LIVE_CACHE_TTL_SEC` after it was stored) and an LRU cache (past `SIDE_B_LIVE_CACHE_MAX_ENTRIES` the least recently used entry goes).
- It shares in-flight fetches: concurrent misses for the same key share one request, and a waiter that is cancelled by a deadline does not cancel it for the others.
- A cache hit, or a lookup that joins one in flight, makes no HTTP request and does not count toward `SIDE_B_LIVE_REQUEST_CAP`. The INFO line reports `cache_hits` and `live_requests` separately.
- Cached tracks keep their `playback` URLs, and some are signed and short-lived: a Deezer preview link lasts about 900 s. The cache never extends the life of a link, it only delays when the backend asks for a new one. The client treats a resolved link as fresh for 10 minutes (600 s) and re-resolves once on a playback error (see "Player and Sharing"). A 300 s TTL means a link served from the cache is at most 300 s old, so even the worst case (a link cached just before it was served, then played 10 minutes later) is 900 s, right at the link's life. The one re-resolve on error covers the last stretch. A 600 s TTL (the maximum) would push that worst case to 1200 s, past the link's life, which is why the default is 300 s.

**Origins.** Each Side B entry carries `origin`: `live` for a track found through an external catalog lookup for this request, and `catalog` for a dataset candidate resolved to a playable track. The client shows a small "Catalog pick" pill on `catalog` entries (see "Side B Regeneration").

**Notes.** Notes name no source and no URL, and state only what the engine guarantees. The artist a live note names is the Side A artist the pick comes from, never the pick's own. `{genre}` is the pick's main genre (the chart genre, else the heaviest in the Side A profile among its inferred genres) and its words are left out when there is none. `{mood}` says where the mood came from by cascade tier: `exact` "mood from known features", `artist` "mood estimated from the artist", `genre` "mood estimated from genre", `default` "mood estimated". The transition suffix works as in the other notes, and ends with ` (estimated)` when either tempo is an estimate.

| Intent | Case | Live template |
| --- | --- | --- |
| Same Vibe | a related artist | `Same Vibe: metal from an artist related to Slipknot — mood estimated from genre.` |
| Same Vibe | the Side A artist's own track | `Same Vibe: more from Slipknot — mood estimated from the artist.` |
| Same Vibe | a chart or trending track | `Same Vibe: metal like your Side A — mood estimated from genre.` |
| Deep Cut | a related artist | `Deep Cut: a lesser-heard metal track from an artist related to Slipknot.` |
| Deep Cut | any other | `Deep Cut: a lesser-heard metal track from an artist not on your Side A.` |
| Plot Twist | genre differs | `Plot Twist: jumps from metal to latin — keeps the energy but flips the mood (estimated).` |
| Plot Twist | same genre | `Plot Twist: stays in metal but flips the mood (estimated).` |
| Plot Twist | no genre | `Plot Twist: keeps the energy but flips the mood (estimated).` |

"lesser-heard " appears only when the pick's popularity is below the median of its source in the pool. The Plot Twist "(estimated)" is left out when the tier is `exact`. A dataset track keeps the notes of "Explainability" and ends with ` (from our mood catalog)`, after the transition suffix, for example `Same Vibe: metal like your Side A — energy 0.90 and valence 0.30 match (0.88 / 0.28) at 140 BPM. (from our mood catalog)`.

**Log fields.** The Side B INFO line (see "Logging") ends with `live=<enabled|disabled> pool=<n> live_fitted=<n> catalog_fitted=<n> fallback=<reason> cache_hits=<n> live_requests=<n> catalog=<available|unavailable>` and then the language fields (see "Language pool" and "Logging"). `pool` is the size of the filtered pool, `live_fitted` and `catalog_fitted` count the tracks of each origin on the side, and `fitted` counts all of them. `same`, `related`, `other` and `quota` count the dataset tracks only. A lookup that fails logs one INFO line with the cause only (`discovery: lookup skipped (<ErrorClass>)`, `(timeout)`, `(HTTP <status>)`, `(error payload)` or `(malformed answer)`). Only counts are logged: no URLs, queries, titles, artists or credentials.

**Settings** (`app/config.py`, `backend/.env.example`):

| Variable | Default | Bounds | Meaning |
| --- | --- | --- | --- |
| `SIDE_B_LIVE_ENABLED` | `true` | `true` or `false` | Turns live sourcing on. When off, Side B is dataset-only and `fallback_reason` is `live_disabled`. |
| `SIDE_B_LIVE_ARTIST_SAMPLE` | `3` | 1 to 5 | How many Side A artists are sampled for lookups. |
| `SIDE_B_LIVE_REQUEST_CAP` | `20` | 8 to 40 | Most real catalog requests one Side B request makes (cache hits excluded). The replace endpoint uses half. |
| `SIDE_B_LIVE_MIN_FILL` | `0.85` | 0.5 to 1.0 | The dataset fills in when live tracks cover less than this share of `max_side_sec`. |
| `SIDE_B_LIVE_CACHE_TTL_SEC` | `300` | 60 to 600 | Lifetime of a cached lookup. |
| `SIDE_B_LIVE_CACHE_MAX_ENTRIES` | `512` | 16 to 10000 | Cached lookups kept before the least recently used goes. |

`SIDE_B_RESOLVE_DEADLINE_SEC` (2–15 s, default 8) and `SOURCE_TIMEOUT_SEC` (1.5–2 s, default 1.75) also bound live sourcing. The code constants are `LIVE_TEMPERATURE` (0.15), `LIVE_DEADLINE_SHARE` (0.7) and `OBSCURITY_WEIGHT` (0.15).

**Randomness and test determinism.** Every random choice goes through the `random.Random` that `build_side_b` and `build_replacement` take as `rng`: artist sampling, related-artist sampling, the Audius window, the contrasting-genre tie and count, the weighted draw, and the replace endpoint's catalog order. The global `random` module is never used, and tests patch it to prove it. Production leaves `rng` unset and gets a fresh `random.Random(secrets.randbits(64))` per request, so two requests differ. Tests inject a seeded one, a fake `DiscoveryProvider` (it is a protocol) and a fake clock for the cache, so a seed fixes the result with no network and no sleeping.

### Language pool

The user may restrict Side B to a pool of languages. An empty pool is "Any language", the default: it changes nothing, the entries still report the language the detector found, and `language_fallback` is false. The pool is a preference, not a filter: generation, regeneration and single-track replacement prefer it and fall back gracefully, never failing and never leaving a side short for want of the right language.

**Supported codes.** `en, es, pt, fr, it, de, ja, ko, zh, ru, ar, hi` (ISO 639-1). The Latin-script ones are `en, es, pt, fr, it, de`.

**Detection** (`app/recommender/language.py`). `detect_language(title, artist, tags)` is a pure, deterministic function with no dependency and no network. It returns `(language | None, confidence)` where `confidence` is `high` or `low` (always `low` for `None`). Three steps, in this order:

1. *Script.* Letters are counted per Unicode script over title and artist (code point ranges). The dominant non-Latin script decides at once: Hiragana or Katakana `ja`, Hangul `ko`, Cyrillic `ru`, Arabic `ar`, Devanagari `hi` (all `high`), and Han without kana `zh` (`low`).
2. *Latin-script markers*, only when the text is mostly Latin. Each token of the title (weight 2) and of the artist (weight 1) earns points per language: a stopword hit is 1, a distinctive character or word ending is 1 or 2 (`ñ ß ã õ œ` and `¿ ¡` count 2, `ç è ê à ù ä ö ü ì ò` and the like count 1, `-ção`, `-ción`, `-zione` count 2), and an elision such as `j'` or `l'` is 1. There are 20 to 80 stopwords per language (`en`: the, you, me, my, love, i'm, don't, in, of...; `es`: el, la, de, que, mi, tu, amor, corazón, no, te, y...; `pt`: o, do, da, não, você, meu, coração, eu...; `fr`: le, les, je, mon, amour, pas, et...; `it`: il, di, che, amore, mio, non...; `de`: der, die, das, ich, nicht, und, liebe...), written without accents too when they have 3 letters or more. Words shared by several languages count for each of them and cancel out. The best language wins only when its score is at least 2 and beats the runner-up by at least 1, and it is `high` from a score of 3, else `low`. Anything else is `None`. Noise words (`remix`, `live`, `feat`...) are ignored.
3. *Tags*, only when steps 1 and 2 give `None`, and always `low`. A table maps language-associated genres and tags to a language (compared without case, accents, spaces or hyphens). When tags disagree and tie, the result is `None`. Tags never override a script or marker result.

| Language | Tags |
| --- | --- |
| `es` | latin, latino, latin music, latin pop, latin urban, reggaeton, urbano latino, música mexicana, regional mexicano, salsa, bachata, cumbia, merengue, flamenco, tango, corrido, trap latino |
| `pt` | sertanejo, mpb, bossa nova, forró, brazilian, música brasileña, música brasileira, pagode, samba, axé, funk brasileiro |
| `fr` | chanson, chanson française, variété française, french pop, rap français |
| `it` | canzone italiana, italian pop, cantautori, musica italiana, pop italiano |
| `de` | schlager, deutschrap, german pop, neue deutsche welle, volksmusik |
| `ja` | j-pop, j-rock, j-rap, anime, city pop, enka, visual kei |
| `ko` | k-pop, k-rap, k-rock, k-hip hop, trot |
| `zh` | c-pop, mandopop, cantopop, chinese pop, chinese rock |
| `ru` | russian pop, russian rock, russian rap |
| `ar` | arabic, arabic pop, arabic music, egyptian pop, khaleeji, raï |
| `hi` | bollywood, indian pop, indian, hindi pop, filmi, indian folk, música de la india, desi |

The table was built from the genre aliases (`GENRE_ALIASES`: `k-pop`, `j-pop`, `c-pop`, `música mexicana`, `urbano latino`, `reggaeton`...), from the Deezer `/genre` list (Latino, Reggaetón, Cumbia, Música Brasileña, Música de La India) and from the `primaryGenreName` values iTunes returns per storefront. Genres that name no single language are left out on purpose (Deezer "Música Asiática" mixes Korean, Japanese and Chinese), and English has no tags: it is the default.

*Known limits.*
- Cyrillic is "Cyrillic-script, treated as Russian": Ukrainian, Bulgarian and the others are not told apart. Arabic script covers Persian and Urdu, and Devanagari covers Marathi and Nepali.
- A kanji-only Japanese title is read as `zh` with `low` confidence.
- An unmarked Latin-script title ("Numb", "Papaoutai", "Tum Hi Ho") has no language (`None`). The tiers count it as `unknown`.
- Only the title, the artist and the track's own tags are read: not the lyrics, and not the genre chart a live track was found in. A title in one language over lyrics in another is detected by its title.

*Where it runs.* The dataset rows are detected once, in `VectorIndex` (`language_at(position)`), from title, artist and tags. A live pick is detected when its stand-in is built, from the track's own title, artist and tags. Both set `SideBCandidate.language`, and the entry's `language` is that value.

*Measured accuracy on the test fixture* (`backend/tests/test_language.py`: 75 real-looking title, artist and tag cases, every language and 19 ambiguous ones; 74 have a true language). All 35 cases that must be `high` are exact, and the 20 that must be `low` return the true language. Over the 74 cases the detector is right on 56 (76%), returns `None` on 15 (20%) and a wrong language on 3 (4%: two kanji-only titles read as `zh`, and an English song tagged `k-pop` read as `ko`, all `low`). When it answers it is right 95% of the time. The fixture is hand-made, so it describes the rules rather than a sample of real catalogs.

**Tiers.** The pool turns each track's detected language into a tier (`LanguagePool.tier`):

- `in`: the detected language is in the pool, at any confidence.
- `unknown`: no language was detected and the pool has at least one Latin-script language, because undetected titles are mostly unmarked Latin-script ones.
- `out`: a detected language outside the pool, or no language detected when the pool has only non-Latin languages (for example `ja` alone).

**Fill order.** Inside the existing pipeline (quotas, scoring, weighted random sampling, artist caps, fitting), for all three intents and on both paths:

1. Fill from the `in` tier first.
2. Then the `unknown` tier.
3. Then the catalog fallback (when live tracks cover less than `SIDE_B_LIVE_MIN_FILL`), with the same two tiers.
4. Only then the `out` tier, and only while the side is still below `SIDE_B_LIVE_MIN_FILL` of `max_side_sec`: live `out` picks first, then dataset `out` candidates, stopping as soon as the minimum is reached. `language_fallback` is true when any `out` track was used.

The pipeline runs per tier: the weighted draw is made once and split by tier, then each tier gets the genre quota fill (or the plain artist-capped fill for Plot Twist) for the slots that are left, and the per-artist counts carry over from one tier to the next. The `out` tier is selected on its own and kept as a reserve (`SideBResult.reserve`, `LiveOutcome.reserve`). In the engine the pool widens to the whole index unless the `in` tier alone filled its slots exactly.

**Plot Twist.** The genre contrast still applies and the candidates follow the tiers. When the pool is restricted, contrasting genres incompatible with every selected language rank below compatible ones, and are not excluded. Today the only language-bound genre is `latin` (compatible with `es` and `pt`), so a pool such as `en` picks its contrast genres among the others, and a `latin` track or row ranks behind the rest of its tier. If no other genre is left, `latin` is still used.

**Live source bias.** A restricted pool adds language-oriented sources to the live pool, next to the intent sources and never in place of them (`app/recommender/language_sources.py`). They were checked live: Deezer has charts for Latino (197), Reggaetón (122), Cumbia (71), Música Brasileña (75) and Música Asiática (16: K-pop, Japanese, Chinese), none for French, German, Italian, Russian or Arabic, and the India chart (81) holds a single track. Audius trending has a `Latin` genre and no other language genre. An iTunes genre search (`attribute=genreTerm`, optionally one storefront) answers with relevant songs for every language but English.

| Language | Sources, in order |
| --- | --- |
| `es` | Deezer chart Latino, iTunes `reggaeton`, Audius trending `Latin`, Deezer charts Reggaetón and Cumbia |
| `pt` | Deezer chart Música Brasileña, iTunes `sertanejo` |
| `fr`, `it`, `de` | iTunes `chanson` (`fr` store), `pop italiano` (`it` store), `schlager` (`de` store) |
| `ja` | iTunes `j-pop` (`jp` store), Deezer chart Música Asiática |
| `ko` | Deezer chart Música Asiática, iTunes `k-pop` |
| `zh` | iTunes `mandopop`, Deezer chart Música Asiática |
| `ru`, `ar`, `hi` | iTunes `russian pop`, `arabic pop`, `hindi pop` |
| `en` | none |

The sources fit inside the request cap. After the intent's genre sources are reserved, language sources may take `min(3, remaining // 3)` requests (3 by default, 2 for a replacement), visiting the selected languages in a random order and giving each its first source before any gets a second. A chart or trending list the intent already asks for is not asked twice, and a cache hit costs no request. The cap is kept by trimming the intent lookups planned last (the iTunes related-artist lookup first, then the related artists' top lists), never the genre sources. `DiscoveryProvider.genre_term_tracks(term, limit, country)` is the new iTunes lookup, cached by `(term, store, limit)`, and `genre_chart_tracks` also accepts the regional chart names (`reggaeton`, `cumbia`, `brazilian`, `asian`). Each pick carries a canonical genre (`latin`, or `pop` for the others) that feeds its mood estimate and genre quotas, but its note stays generic ("Same Vibe: like your Side A — mood estimated from genre."): a latin chart pick says nothing about a metal Side A. Deep Cut keeps the lower half of a language chart by rank, like any chart. Notes are otherwise unchanged.

**Replace.** `POST /recommend-side-b/replace` uses the same tiers for its one pick: a live `in` track, a live `unknown` one, a dataset `in`, a dataset `unknown`, and only when none of those fits an `out` track (live first, then the dataset). There is no minimum fill for one slot. The candidates of the dataset step keep the tier order, each tier in its weighted random order.

### Side B Regeneration

Covers the Side B panel (`SideBPanel`, `SideBList`). The backend contract is in "API Contracts".

**Regenerate Side B.** With a Side B on screen, the panel shows "Regenerate Side B" next to "Generate Side B". It sends `exclude_track_ids`: the tracks on Side B now, then the session exclusion history, without repeats and capped at 300 (the backend maximum). The current tracks come first, so the cap only drops the oldest history.

- *History.* The `track_id`s of tracks that were on a Side B and were replaced, regenerated or cleared away, newest first, kept in memory only (never saved or shared). A successful generate, regenerate or replace adds the tracks it removed, and "Clear Side B" adds the ones on screen. An empty or failed answer changes nothing and keeps the Side B the user has.
- *Reset.* The history belongs to one Side A, one intent and one language selection. It is emptied when the usable Side A tracks (placeholders do not count), the intent or the language selection change, and it ends with the page.
- *On the deck.* The new Side B replaces the old one. If the deck is on Side B, playback stops, the cursor goes back to track 0, and a notice says "Side B was regenerated." Where Side B was left is forgotten, so the next flip starts it from track 0. Side A is never touched.
- "Generate Side B" sends no exclusions, and otherwise behaves the same.

**Replace one track.** Each Side B row has a "Replace" button.

- It sends the usable Side A, the intent, the format's capacity, the current Side B tracks, the row's index and the session history. The backend excludes the current Side B itself.
- Only one request runs at a time: while a row is replacing, or while a Side B is generating, the other Replace buttons are disabled (`aria-disabled`, with a screen-reader reason), and so are Generate and Regenerate. The row shows "Replacing…" and `aria-busy`.
- On success the entry is swapped in place (`replaceSideBEntry`), the replaced `track_id` goes to the history, and the row's mood-profile line is kept. A `catalog` replacement shows the catalog line for its own `fallback_reason`, and a `live` one keeps the earlier explanation.
- The reducer ignores the swap unless the entry at that index is still the same track and the new track is not already on Side B. The panel also drops the answer when Side B changed while the request ran, or when the row started to play.
- Messages appear on the row, as neutral text: `no_replacement` shows "No other track fits here right now.", and a failed request shows "Couldn't replace this track right now. Try again in a moment."
- A request in flight is aborted when Side A or the format changes.
- The track that is playing cannot be replaced: its button is disabled with the visible reason "Playing — pause to replace".

**Languages.** A collapsible "Languages" group sits in the Side B controls (`<details>` with a summary such as "Languages: Any" or "Languages: English, Español", and a `fieldset` with a "Languages" legend). It has native checkboxes: "Any language" and the 12 languages, named in their own language with the English name in parentheses ("Español (Spanish)"; English is just "English").

- *Logic.* Selecting a language unchecks "Any language". Unchecking the last language checks it again. Checking "Any language" clears the others, and unchecking it while it is the only choice does nothing. New tapes start on "Any language".
- *Requests.* Generate, regenerate and replace all send `languages` (an empty list for "Any language"). Changing the selection never regenerates: while a Side B made with another selection is on screen, a small hint reads "Language change applies next time you generate." The hint ends when the selection goes back, when a Side B is generated, or when it is cleared or replaced by a loaded tape. Changing the selection resets the exclusion history, like changing the intent.
- *Row chips.* A Side B row shows the detected language as a small text chip with its code ("ES"), named by the full language for screen readers ("Spanish"), when `language` is not null. A row whose detected language is not among the selected ones also shows a subtle dashed "Other language" chip. A row of unknown language shows neither. The chips follow the selection on screen.
- *Fallback line.* When `language_fallback` is true, one neutral line reads "Not enough tracks in your chosen languages, so a few others were added." It is also set when a replacement is outside the selection, and it is hidden once the selection changes.

**Banners and badges.** Under a generated Side B, a neutral line explains the catalog picks when there are any: `too_few_live` reads "Live search found only a few tracks, so we topped up from our mood catalog.", and `live_timeout`, `live_rate_limited` and `live_error` read "Live search was slow or busy, so these come from our mood catalog." `none` and `live_disabled` show nothing, and an all-live Side B needs no excuse. A `catalog` entry shows a "Catalog pick" pill (a dashed border, so colour is not the only cue; accessible text "Catalog pick, from our mood catalog"). `live` entries have no pill. It is independent of the "Mood data" pill, which depends on `audio_features` alone.

## Logging

- `app/logging_config.py` has `configure_logging(level)`. It attaches one stream handler to the `app` logger, with the format `%(asctime)s %(levelname)s %(name)s: %(message)s`, and sets `propagate=False`. It is idempotent: calling it again, or reloading the module, does not add a second handler.
- uvicorn configures only its own loggers, so before this the INFO lines of the dataset, the vector index and Side B were not printed. The app calls it first in `lifespan`.
- `LOG_LEVEL` (`CRITICAL`, `ERROR`, `WARNING`, `INFO` or `DEBUG`, any case, default `INFO`) sets the level. Any other value fails settings validation at startup.
- Each `POST /recommend-side-b` logs one INFO line with counts only: `side b: intent=<INTENT> side_a=<n> exact=<e> estimated=<s> (artist=<a> genre=<g> default=<d>) ignored=<k> reason=<reason|none> fitted=<f> genres=<g> same=<s> related=<r> other=<o> quota=<q> live=<enabled|disabled> pool=<n> live_fitted=<n> catalog_fitted=<n> fallback=<reason> cache_hits=<n> live_requests=<n> catalog=<available|unavailable> languages=<codes|any> lang_in=<n> lang_unknown=<n> lang_out=<n>`. `catalog` says whether the dataset was available (`unavailable` means live-only mode). `languages` is the requested codes in display order separated by commas (`en,es`), or `any`, and `lang_in`, `lang_unknown` and `lang_out` count the side's tracks by language tier (codes and counts only, never titles; for "Any language" `lang_in` is the tracks with a detected language and `lang_out` is 0). `genres` is the top 3 Side A genres with their weights rounded to 2 decimals (`metal:0.67,rock:0.33`), or `none`. `same`, `related` and `other` count the fitted dataset tracks by bucket, and stay 0 for Plot Twist, for live-only sides or when Side A has no genres. `quota` is the fitted `same` dataset picks per assigned Side A genre, most picks first, ties by name (`quota=metal:4,pop:4`), or `none`. The live fields are described in "Side B Engine > Live-first sourcing". When dataset candidates were resolved, the existing line `side b: candidates=<c> resolved=<r> fitted=<f> timed_out=<t>` comes first. Each `POST /recommend-side-b/replace` logs one INFO line (see "API Contracts"), and a failure in the live path logs one WARNING with the error class only. Genre names are logged. Titles, artists, URLs and credentials are never logged.

- Deployment logging. The Render start command passes `--no-access-log`, so uvicorn's access log is off: it would record client IPs and the search queries in the URL. The app's own logs never contain either.
- Rate limiting writes one aggregate INFO line per route group, at most once per 60 seconds: `rate limit: group=<group> limited=<n>`, where `n` counts the 429 answers since the previous line for that group. It holds counts only, never an address or a hash. The line is written by the first 429 after the interval, so the last count of a quiet period stays unwritten.
- Telemetry logs three kinds of lines. At startup, one INFO line says why it is off (`telemetry is off: TELEMETRY_ENABLED is false`, or `telemetry is off: TELEMETRY_TABLE or AWS_REGION is not set`) or that it is on (`telemetry is on (writes are best effort and rate limited)`). On the first write without AWS credentials, one INFO line says `telemetry is off: no AWS credentials found`. A failed write logs one WARNING at most every 60 seconds: `telemetry write failed error=<Class> code=<AWS error code> failures=<n>`, where `code=` appears only for an AWS `ClientError` and is a fixed name such as `ProvisionedThroughputExceededException`. Error messages are never logged, because they can carry ARNs, table names or request ids. Two more WARNINGs name only the error class: `telemetry event not built error=<Class>` and `telemetry store raised error=<Class>`.
- When both `ALLOWED_ORIGINS` and `CORS_ORIGINS` are set, one WARNING at startup says `ALLOWED_ORIGINS and CORS_ORIGINS are both set; using ALLOWED_ORIGINS`. The values are never logged.

## Deployment (Render)

Only the backend is deployed from `render.yaml` (repository root). The frontend is not part of the blueprint. **Nothing has been deployed with it and no Render account has been used**, so every statement about Render's behaviour marked "verify" needs a check against Render's documentation first.

**Service.**

| Setting | Value |
| --- | --- |
| `type`, `runtime`, `plan` | `web`, `python`, `free` |
| `name` | `cassette-api` |
| `rootDir` | `backend` |
| `buildCommand` | `pip install --upgrade pip && pip install .` (reads `backend/pyproject.toml`) |
| `startCommand` | `uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --no-access-log` |
| `healthCheckPath` | `/health` |
| `autoDeploy` | `false`: deploys are manual (dashboard or API), so a push cannot change production |

`backend/requirements.txt` is not used for the deploy. It is generated from `backend/pyproject.toml`: runtime pins only, from a clean install of the project (no editable line, no dev packages, `boto3` and `botocore` included). The header of the file holds the exact regenerate command, and `backend/tests/test_requirements_sync.py` fails when a `pyproject` runtime dependency is missing from it or a `-e`, `git+`, `file:` or path line appears.

**Environment variables.** `sync: false` means the value is asked for in the Render dashboard on the first Blueprint sync and never stored in git.

| Variable | In the blueprint | Notes |
| --- | --- | --- |
| `PYTHON_VERSION` | `3.11.2` | Full x.y.z, the minor the tests run on. Verify that Render accepts it. |
| `ALLOWED_ORIGINS` | `sync: false` | Origin of the deployed frontend. Comma-separated or JSON list. Wins over `CORS_ORIGINS`. |
| `TRUSTED_PROXY_HOPS` | `1` | See "Rate limiting". Verify against Render's docs. |
| `RATE_LIMIT_ENABLED` | `true` | |
| `RATE_LIMIT_SEARCH_PER_MIN` | `60` | |
| `RATE_LIMIT_RESOLVE_PER_MIN` | `30` | |
| `RATE_LIMIT_SIDE_B_PER_MIN` | `10` | |
| `RATE_LIMIT_REPLACE_PER_MIN` | `30` | |
| `RATE_LIMIT_TELEMETRY_PER_MIN` | `120` | |
| `TELEMETRY_ENABLED` | `true` | Telemetry stays off while the table, the region or the credentials are missing. |
| `TELEMETRY_TABLE` | `sync: false` | Name of the DynamoDB table. |
| `AWS_REGION` | `us-east-1` | Must be the region of the table. |
| `AWS_ACCESS_KEY_ID` | `sync: false` | IAM user that can only `dynamodb:PutItem` on the table. |
| `AWS_SECRET_ACCESS_KEY` | `sync: false` | Same user. |
| `AWS_EC2_METADATA_DISABLED` | `true` | Defence in depth, so boto3 never probes the EC2 instance metadata endpoint outside AWS. |
| `DATASET_PATH` | `/etc/secrets/dataset.csv` | Optional file. See "Dataset as a Secret File". |
| `SOUNDCLOUD_CLIENT_ID` | `sync: false` | Optional. |
| `JAMENDO_CLIENT_ID` | `sync: false` | Optional. Deezer, iTunes and Audius need no key. |

Every other setting in `backend/.env.example` keeps its default (for example `TELEMETRY_MAX_WRITES_PER_SEC` 4 and `TELEMETRY_TTL_DAYS` 180). A test (`backend/tests/test_render_blueprint.py`) checks the blueprint: the service type and plan, the commands, that every `sync: false` variable holds no value, and the proxy hops, the dataset path and `AWS_EC2_METADATA_DISABLED`.

**Health check.** `GET /health` returns a constant `{"status": "ok"}`. It uses no app state, source or database and has no rate limit, so a dependency outage cannot make the platform check fail.

**Dataset as a Secret File (optional).** The audio-features dataset is not in git, and the deploy works without it. Add it in the dashboard (Environment, Secret Files) as a file named `dataset.csv` to improve quality. Render mounts Secret Files under `/etc/secrets/` (per Render docs; verify), which is the path `DATASET_PATH` points to. The lifespan loads it once at startup and builds the feature index and the FAISS index from the same rows. With the file, Side B is hybrid: live first, the dataset as the estimation base and the catalog fallback. Without it (or when the load fails) the app still starts, `/search` and `/tracks/resolve` work, and Side B runs live-only (see "Side B Engine > Live-only mode"): fewer picks for an untagged Side A, no catalog top-up, and an empty list when live finds nothing.

**Free plan notes** (per Render docs; verify):

- The service spins down when idle. The first request after a spin-down pays the cold start plus the dataset and FAISS load, which the lifespan repeats on every start.
- One instance, so per-process state is enough. Each restart or spin-down also empties the rate-limit buckets and the live lookup cache.

## Rate limiting

Per-IP limits, in memory and per process, in `app/net/client_ip.py` and `app/net/rate_limit.py`. The lifespan creates a `RateLimiter` on `app.state.rate_limiter`, and each limited route has the dependency `rate_limit(group)`. Without a limiter on `app.state` (tests that skip the lifespan), or with `RATE_LIMIT_ENABLED=false`, the dependency does nothing.

**Client IP.** With `TRUSTED_PROXY_HOPS = N` (0–3, default 0):

- `N = 0`: the socket address is the client, and `X-Forwarded-For` (XFF) is ignored.
- `N > 0`: all XFF header lines are read as one comma-separated list, in order. Each proxy appends the address it received the connection from, so the entries the app's own proxies added are at the right end and the ones to their left may be written by the client. The client is the entry at index `len(entries) - N`: the rightmost-trusted rule, not the leftmost entry.
- When the list has fewer than `N` entries, or the chosen entry is not an IP address, the socket address is used. Behind a proxy that is the proxy's address, so those requests share one bucket, which is the safe direction.
- Render puts one proxy in front, so the blueprint sets `1`. Verify against Render's docs how it builds XFF (whether it appends to a client-supplied header or replaces it) before relying on this.

**IPv6 and mapped addresses.** An IPv6 address is bucketed by its /64 network (`2001:db8:1:2::/64`), because one user usually owns a whole /64. An IPv4-mapped address (`::ffff:1.2.3.4`) counts as the IPv4 address. A peer that is not an IP is used as it is, and a request with no peer is `unknown`.

**Algorithm.** A token bucket per (route group, client). The bucket holds up to `limit` tokens (the burst), refills at `limit / 60` per second, and each request takes one. A refused request gets `Retry-After`: the seconds until one token is back, rounded up, at least 1.

**Groups and settings.** Requests per minute and client. Each is `RATE_LIMIT_<GROUP>_PER_MIN`, 1–1000.

| Group | Route | Default |
| --- | --- | --- |
| `search` | `GET /search` | 60 |
| `resolve` | `POST /tracks/resolve` | 30 |
| `side_b` | `POST /recommend-side-b` | 10 |
| `replace` | `POST /recommend-side-b/replace` | 30 |
| `telemetry` | `POST /telemetry` | 120 |

`RATE_LIMIT_ENABLED` (default `true`) turns the limiter on or off. `/health` has no limit.

**Keys and memory.** The bucket key is `HMAC-SHA256(key, ip)` plus the group, where `key` is 32 random bytes made at startup and never stored or logged. The digests mean nothing after a restart, and no raw IP is kept or logged. At most 10 000 buckets live at once, least recently used first out (`DEFAULT_MAX_KEYS`). An evicted client starts again with a full bucket, so a flood from thousands of addresses can reset other clients' counts. That is the price of a hard memory cap.

**Responses.** An allowed request carries `X-RateLimit-Limit` and `X-RateLimit-Remaining`. A refused one answers `429 {"detail": "Too many requests"}` with those two and `Retry-After`. CORS lists all three in `expose_headers`, so the browser can read them.

**Logging.** One aggregate INFO line per group per minute at most (see "Logging").

**Scope.** Counters are per process. The free plan runs one instance, and with several, each would allow the full limit. The limiter protects the API. The per-source timeouts, the live request cap and the live cache keep protecting the external sources.

## Telemetry (DynamoDB)

Anonymous usage events are written to a DynamoDB table. The intended use is a future training dataset of implicit signals: `track_played` and `tape_shared` as positive signals, `track_replaced` as a negative one, and `side_b_generated` as context. **No model is trained and nothing reads the table yet.** This is groundwork. It is not tape storage: tapes and track metadata stay on the device (see "Local Storage").

Code: `backend/app/telemetry/` (`events.py`, `items.py`, `dynamo.py`, `store.py`, `factory.py`, `deps.py`, `models.py`) and `backend/app/routers/telemetry.py`. Nothing has been run against a real AWS account. The unit tests use fake clients.

### Events

| Event | Recorded by | Fields |
| --- | --- | --- |
| `side_b_generated` | `POST /recommend-side-b`, from the values the request already computed | intent, language pool, `max_side_sec`, whether it was a regenerate, top 3 Side A genres with weights, Side A profile (energy, valence, tempo), `profile_match` counts, `source_mix`, `fallback_reason`, `language_mix`, track count, up to 30 result tracks as `track_id:origin[:language]`, and `reason` when the result is empty |
| `track_replaced` | `POST /recommend-side-b/replace` | intent, language pool, rejected `track_id`, `replace_index`, `profile_match` counts, `fallback_reason`, and either the replacement (`track_id:origin[:language]`) or the reason (`no_replacement`) |
| `track_played` | `POST /telemetry` | `track_id`, side, origin (Side B only), intent and language of the Side B entry when known, and whether only the preview played |
| `tape_shared` | `POST /telemetry` | share method, tape format, Side A and Side B track counts, Side B language pool |

### Item layout and attribute names

The store builds each item from a flat event dict, keeps only the names in an allow-list (`ATTRIBUTES` in `app/telemetry/items.py`) and adds the keys and the envelope. Names are short because DynamoDB counts attribute names in the item size.

| Name | Meaning | Events |
| --- | --- | --- |
| `pk` | partition key, `DATE#YYYY-MM-DD` (UTC day) | all |
| `sk` | sort key, `<ISO 8601 UTC with ms>Z#<uuid4>` | all |
| `event` | event type | all |
| `v` | schema version (1) | all |
| `ts` | event time, epoch seconds UTC | all |
| `expires_at` | TTL attribute, epoch seconds: `ts` plus the retention days | all |
| `i` | intent | all but `tape_shared` |
| `lg` | language pool: `any`, or codes joined by commas (`en,es`) | all but `track_played` |
| `ms` | `max_side_sec` | `side_b_generated` |
| `rg` | regenerate: `exclude_track_ids` was not empty | `side_b_generated` |
| `g` | top 3 Side A genres, `{genre: weight}` with 2 decimals | `side_b_generated` |
| `f` | Side A profile `{e: energy, v: valence, t: tempo}` | `side_b_generated` |
| `pm` | `profile_match` counts `{ex, ar, ge, de, ig}` (exact, estimated by artist, by genre, by default, ignored) | `side_b_generated`, `track_replaced` |
| `sm` | `source_mix` `{l: live, c: catalog}` | `side_b_generated` |
| `fb` | `fallback_reason` | `side_b_generated`, `track_replaced` |
| `lm` | `language_mix` `{in, un, out}` | `side_b_generated` |
| `tr` | result tracks, at most 30: `<track_id>:<l or c>[:<language>]` | `side_b_generated` |
| `n` | number of result tracks (before any trimming of `tr`) | `side_b_generated` |
| `rs` | reason the result is empty, or `no_replacement` | `side_b_generated`, `track_replaced` |
| `cat` | dataset (catalog) available: `1`, or `0` when Side B ran live-only | `side_b_generated`, `track_replaced` |
| `rj` | `track_id` of the rejected track | `track_replaced` |
| `rp` | replacement, same format as one `tr` entry | `track_replaced` |
| `ix` | `replace_index` | `track_replaced` |
| `ti` | `track_id` | `track_played` |
| `sd` | side, `A` or `B` | `track_played` |
| `o` | origin, `l` or `c` | `track_played` |
| `la` | language of the track | `track_played` |
| `pv` | true when only the preview played | `track_played` |
| `mt` | share method | `tape_shared` |
| `fm` | tape format | `tape_shared` |
| `na`, `nb` | Side A and Side B track counts | `tape_shared` |

**Privacy rules.** Events hold enums, counts, rounded numbers, language codes and `track_id`s that the request or response already carried. The code never reads an IP, a header, a user agent, a URL, a title, an artist name, free text, contact data or a session id, and any attribute outside the allow-list is dropped. The uuid in `sk` is random per event and links nothing.

**Key design.** `pk = DATE#YYYY-MM-DD` and `sk = <timestamp>#<uuid>` (for example `2026-12-04T14:38:19.123Z#<uuid4>`). Sort keys order by time within a day. A training export runs one `Query` per day (`pk = DATE#<day>`, optionally with a range on `sk`) and never a `Scan`.

**Size guard.** `item_size` estimates the DynamoDB size of an item (names plus values) as an upper bound. One write unit covers an item up to 1 KB, and the limit is 1000 bytes. An item of 1000 bytes or more is trimmed in this order until it is under the limit: `tr` cut to its first 20 entries, then 10, then 5; `tr` dropped; then `f`, `g`, `pm`, `lm`, `sm`, `lg`. The keys, the envelope and every other attribute are never dropped, and `n` keeps the original track count. If the item is still too large, nothing is written.

**Write-rate guard.** A token bucket of one token spaces writes at least `1 / TELEMETRY_MAX_WRITES_PER_SEC` seconds apart (default 4, range 1–20), so the writes in any one second never exceed the rate. An event over the rate is dropped and counted, never queued. With items under 1 KB each write costs one write unit, and the default stays under the 5 provisioned WCU. A higher setting needs a table with more write capacity.

**boto3 client.** Low-level `boto3.client("dynamodb", region_name=AWS_REGION, config=...)` with `connect_timeout=1`, `read_timeout=1` and `retries={"max_attempts": 2, "mode": "standard"}`: one try plus up to two retries. It is created on the first write, not at startup, and the item is sent with `put_item`. `record` never raises. Every failure is counted and logged as described in "Logging".

**Store selection.** `build_telemetry_store(settings)` returns a no-op `NullTelemetryStore` when `TELEMETRY_ENABLED` is false or `TELEMETRY_TABLE` or `AWS_REGION` is empty. Otherwise it returns the `DynamoTelemetryStore`. That store looks for credentials on its first write with `boto3.Session().get_credentials()`, and with none it turns itself off for the rest of the process. App code never reads credentials: boto3 uses its standard chain. When no earlier source in the chain supplies credentials, the lookup may probe the EC2 instance metadata service (IMDS), which could slow that first write (verify against boto3's documentation). A request that has no store on `app.state` (the lifespan did not run) also gets the no-op store. **boto3 is never touched when telemetry is unconfigured.** `boto3` and `botocore` are imported only inside functions of `app/telemetry/dynamo.py`, so importing the app, running the lifespan and serving `/recommend-side-b`, replace and `/telemetry` never import them, create a session or a client, or look for credentials unless `TELEMETRY_ENABLED` is true and both `TELEMETRY_TABLE` and `AWS_REGION` are set. `tests/test_no_boto3_when_unconfigured.py` checks it for each unconfigured case (disabled, no table, no region), in process with `boto3.client`, `boto3.Session` and `boto3.session.Session` replaced by functions that raise, and in a fresh interpreter where `boto3` and `botocore` must not appear in `sys.modules`. `AWS_EC2_METADATA_DISABLED=true` in `render.yaml` is the second layer. Events are queued with `BackgroundTasks`, so the write runs after the response. Nothing is built when the request opted out or the store is a no-op, and a failure while building an event is logged and ignored.

### Opt-out

- **Server.** A request with `X-Cassette-Telemetry: off`, `Sec-GPC: 1` or `DNT: 1` records nothing. This covers `side_b_generated`, `track_replaced` and `POST /telemetry` (which answers `accepted: false`).
- **Frontend toggle.** The Library drawer ends with a "Share anonymous usage data" checkbox, on by default, with this line under it: "Helps improve recommendations. We record track IDs and anonymous settings, never your IP, names, titles, or contact info." The choice is stored in `localStorage["mixtape:telemetry"]` (see "Browser preferences").
- **GPC and DNT.** When the browser reports Global Privacy Control (`navigator.globalPrivacyControl`) or Do Not Track (`navigator.doNotTrack === "1"`), the checkbox shows off and disabled, with the note "Your browser's privacy setting is on.", and the signal wins over the stored choice.
- **Opted out.** `apiHeaders()` adds `X-Cassette-Telemetry: off` to the calls to `/search`, `/tracks/resolve`, `/recommend-side-b` and `/recommend-side-b/replace`, and the client sends no `POST /telemetry`. A custom header makes a cross-origin request need a CORS preflight, which a plain `GET /search` does not. Only opted-out users pay for it, and the CORS setup allows all headers.
- **Test mode.** The client never sends events when `import.meta.env.MODE === "test"`, so no test posts by accident. Its unit tests turn the rule off with `vi.stubEnv`.

### `POST /telemetry` contract

See "API Contracts". `202 {accepted}`, `413` over 1024 bytes, `422 {"detail": "Invalid event"}` for an invalid body, `429` when rate limited. The frontend also limits itself to 30 events per 60 seconds.

### Frontend seams

- `onTrackStarted` (`PlayerDeps` in `src/player/types.ts`): the engine calls it once each time a track starts to play (Play from stopped, a row Play, the next track after one ends, next or previous while playing). It is not called when Play resumes a paused track, when a URL is re-resolved after an error, or when a track fails to load. A throw is ignored. `usePlayer` takes it as a fourth argument. `App` turns the `{track_id, side, index, isPreview}` it receives into a `track_played` event. For Side B it adds the entry's `origin` and `language`, and the intent from a `WeakMap` that `SideBPanel` fills when it generates or replaces (a loaded tape has no intent, so it reports `null`).
- `onShared` (`OnShared` in `src/api/telemetry.ts`): `ShareBar` calls it with `copy_bar`, `SharePanel` with `copy_modal`, `ShareQr` with `qr_svg` or `qr_png`, `ShareSend` with `native_share` (after the share sheet finished, not when it was closed) or the quick link id (`email`, `whatsapp`, `telegram`, `x`) on click, and `NfcWrite` with `nfc`. `App` builds the `tape_shared` event with the tape format, the track counts (capped at 100) and the Side B languages.
- `apiHeaders(base)` (`src/api/headers.ts`): returns `base` plus the opt-out header when the user or browser opted out.
- `reportEvent` (`src/api/telemetry.ts`) copies the event field by field, sends it with `fetch` and `keepalive: true`, and never waits, throws or shows an error.

### Table setup (AWS CLI)

The table name must be the value of `TELEMETRY_TABLE`, and the region the value of `AWS_REGION`.

```bash
export AWS_REGION=us-east-1
export TABLE=cassette-telemetry

aws dynamodb create-table \
  --region "$AWS_REGION" \
  --table-name "$TABLE" \
  --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S \
  --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE \
  --billing-mode PROVISIONED \
  --provisioned-throughput ReadCapacityUnits=5,WriteCapacityUnits=5 \
  --table-class STANDARD

aws dynamodb wait table-exists --region "$AWS_REGION" --table-name "$TABLE"

aws dynamodb update-time-to-live \
  --region "$AWS_REGION" \
  --table-name "$TABLE" \
  --time-to-live-specification "Enabled=true,AttributeName=expires_at"
```

- The CLI creates a fixed 5/5 table and sets up no auto-scaling. The write guard (4 per second) is what keeps writes under 5 WCU, so scaling is not needed.
- Do not switch the table to on-demand. This design is sized in provisioned capacity units against the free allowance. Check the current AWS Free Tier page for how on-demand usage is billed.
- None of these commands has been run as part of this project. Check the current AWS documentation for each of them.

### IAM policy (least privilege)

Attach it to the IAM user whose access key goes in `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. Replace `ACCOUNT_ID`. The app only calls `PutItem`. `DescribeTable` is optional, for checking the table from the CLI as that user.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "TelemetryWriteOnly",
      "Effect": "Allow",
      "Action": [
        "dynamodb:PutItem"
      ],
      "Resource": "arn:aws:dynamodb:us-east-1:ACCOUNT_ID:table/cassette-telemetry"
    },
    {
      "Sid": "OptionalDescribe",
      "Effect": "Allow",
      "Action": [
        "dynamodb:DescribeTable"
      ],
      "Resource": "arn:aws:dynamodb:us-east-1:ACCOUNT_ID:table/cassette-telemetry"
    }
  ]
}
```

### Free-tier fit and usage checks

As of the AWS Always Free tier (check the current AWS Free Tier page): 25 GB of storage, 25 provisioned write capacity units and 25 read capacity units, and TTL deletes do not consume write capacity. This table uses 5 WCU and 5 RCU of those 25.

- In the AWS console, open Billing, then Free Tier, to see usage against each allowance.
- Hourly consumed write units, from CloudWatch (GNU `date`). Divide a `Sum` by 3600 for the average write units per second in that hour:

```bash
aws cloudwatch get-metric-statistics --region us-east-1 --namespace AWS/DynamoDB --metric-name ConsumedWriteCapacityUnits --dimensions Name=TableName,Value=cassette-telemetry --start-time "$(date -u -d '-1 day' +%FT%TZ)" --end-time "$(date -u +%FT%TZ)" --period 3600 --statistics Sum
```

## Local Storage

Covers the saved tapes of FR-05 (Phase 4). Tapes live in the browser's IndexedDB. There is no remote tape storage in the MVP. Anonymous telemetry events that go to DynamoDB when enabled (see "Telemetry (DynamoDB)") hold no tape, no title and no contact data.

### `Mixtape` record (v1)

| Field | Type | Notes |
| --- | --- | --- |
| `schema_version` | `1` | Any other value is rejected. |
| `id` | string | UUID from `crypto.randomUUID()`. |
| `format` | `"C-60"` or `"C-90"` | |
| `side_a` | `{track_id}[]` | At most 100 entries. |
| `side_b` | `{track_id, explainability_note, origin, language?}[]` | At most 100 entries. An empty list means no Side B. `origin` is `live` or `catalog`. `language` is the detected language code, and is left out when unknown. |
| `side_b_languages` | `string[]` (optional) | The languages Side B was restricted to, in display order. Absent or empty means "Any language", and "Any language" is saved as absent. Not part of the share payload. |
| `design` | `TapeDesign` | See "Tape Design Model". |
| `created_at`, `updated_at` | ISO 8601 strings | `created_at` stays the same on later saves of the same tape. |

The record holds `track_id` references, not track data. Saving is explicit, through the "Save tape" button.

### IndexedDB schema

The database is `mixtape-resurrection`, version 1, opened through `idb`. A later version adds one `case` per step to the upgrade handler so an old database migrates in order.

- **`tapes`.** Key path `id`, value is a `Mixtape`, with an index on `updated_at` (the list shows the newest first).
- **`track_meta`.** Key path `track_id`, value is a `TrackMeta`: a `Track` without `playback`, plus `cached_at`. A save writes the tape and the metadata of its tracks in one transaction. Deleting a tape keeps the metadata, because other tapes may use it.
- **`playback` is never persisted.** `toTrackMeta` copies an explicit list of fields, so `playback` and unknown keys cannot reach the store, and `parseTrackMeta` drops them on read. Some preview URLs are signed and short-lived, so `playback` is always resolved fresh through `POST /tracks/resolve`.
- The first saved tape asks the browser for persistent storage. The answer is ignored.
- If IndexedDB is missing (some private modes), the save and library controls show a neutral message and the rest of the app works.

### `parseMixtape`

`parseMixtape(value)` turns an untrusted record into a `Mixtape` or `null`. It never throws. Both `saveTape` and `loadTape`/`listTapes` run it, so a record that would not load again is never written.

- It returns `null` for a value that is not an object, a `schema_version` other than 1, an `id` that is not a UUID, a `format` outside the list, a date that does not parse, a side that is not an array or has more than 100 entries, an entry that is not an object or has an invalid `track_id` (the regex `^(sc|sp|dz|it|jm|au|ds)_[A-Za-z0-9]{1,64}$`), a Side B entry whose note is not a string, and a `design` that fails `parseTapeDesign`. A stored version 1 design is migrated to version 2 on read (see "Tape Design Model"), so an older tape still loads.
- A missing `side_b` means no Side B.
- `side_b_languages` is read by `parseLanguageSelection`: only an array of distinct supported codes (at most 12) is kept, in display order. A missing, empty or invalid value (an unknown or repeated code, not an array) reads as "Any language" and never makes the tape unreadable. A Side B entry's `language` is kept only when it is a supported code. `schema_version` and the IndexedDB version stay at 1, so a tape saved before the field existed loads as "Any language" with no migration.
- A Side B entry's `origin` is read by `parseOrigin`: `live` is kept, the legacy `discovery` (a tape saved before live-first Side B, when `origin` was `catalog` or `discovery`) becomes `live`, and a missing, unknown or malformed value reads as `catalog`, so tapes saved before `origin` existed still load. Because of that, `schema_version` and the IndexedDB version stay at 1 and no migration is needed. The share payload carries `track_id` values only, so `origin` is not shared: a shared tape opens with every Side B entry as `catalog`.
- A `track_id` repeated inside one side keeps its first occurrence.
- Notes are sanitized and capped at 500 code points.
- Only the known keys are copied, so a `playback` key in a stored record is dropped.
- A record that fails is skipped when listing, counted, and reported ("N saved tapes couldn't be read and were skipped").
- `parseMixtape` does not check for a `track_id` on both sides. That rule is enforced when a track is added (see below).

### Loading and unavailable placeholders

- Loading puts the tape on screen at once from the cached metadata, so it works offline. While online, it then resolves every `track_id` in one batch through `POST /tracks/resolve` to refresh `playback` and fill in missing metadata.
- A track keeps its slot when it cannot be resolved. With cached metadata, it shows its title with playback marked "Unavailable".
- A track with neither cached metadata nor a resolve result becomes a placeholder: title "Unavailable track", `duration_sec` 0, `playback` `{type: "external_only", url: null}`, and its `track_id` as the artist. It still saves (by `track_id`), counts as 0 seconds, and is left out of the Side B request. A zero duration marks a placeholder, since real tracks last at least a second.
- Offline, every track stays unavailable and playback is disabled (see "Player and audio"). Online, the player skips an unavailable track with a notice.

### Duplicate rule

A `track_id` can be on the tape once, on either side. Adding a track to Side A is refused when its `track_id` is already on Side A or Side B, with the reason `duplicate` and the message "Already on this tape". Capacity is still checked per side: Side B's length does not count against Side A. The backend already leaves Side A tracks out of Side B.

### "New tape" and unsaved changes

- "New tape" resets the tracks, Side B, the design, the format (C-60) and the open `tapeId`, so the next save creates a new record. The language selection starts as the one used last (`localStorage["mixtape:sideBLanguages"]`, below), "Any language" the first time, and so does a shared tape that is opened.
- The editor keeps a signature of the last saved or loaded tape (format, both `track_id` lists, Side B notes, serialized design) and compares it with the current one. The language selection is not part of it: it is a setting that is saved with the tape, but changing it alone does not make the tape unsaved. When they differ, "New tape" asks for confirmation first. A blank tape and a tape just saved or loaded are not dirty. Deleting the open tape makes what is on screen unsaved.
- Side A tracks, order and the format are inputs to Side B. When Side A changes after Side B was generated (or loaded), the panel shows a non-blocking hint: "Side A changed since Side B was generated — regenerate?". Side B is never cleared automatically. The list Side B was generated for is kept in memory only and is not part of the record.
- Loading a saved tape replaces what is on screen, so it asks for confirmation under the same condition: when the signature differs from the last saved or loaded tape.

### Browser preferences

- `localStorage["mixtape:sideBLanguages"]` holds the last used Side B language selection as a JSON array of codes (`["en","es"]`, or `[]` for "Any language"). It is the default for new tapes and is written when the user changes the selection (loading a tape does not write it). It is validated on read: a missing value, malformed JSON, or anything that is not an array of distinct supported codes reads as "Any language". It is a preference, so it is not part of the `Mixtape` record's content and is never shared. If `localStorage` is unavailable, the selection is "Any language" and is not remembered.
- `localStorage["mixtape:hiss"]` holds one boolean: whether the analog hiss is on, stored as `"1"` (on) or `"0"` (off). It is a preference, not tape data, so it is not part of the `Mixtape` record and is never shared. It holds no user data, and the default is off. If `localStorage` is unavailable, the preference stays off and is not saved.
- `localStorage["mixtape:telemetry"]` holds the anonymous usage data choice: `"0"` (off) or `"1"` (on). The default is on, and any other stored value, a missing key or an unavailable `localStorage` reads as on. It is a preference, so it is not part of the `Mixtape` record and is never shared (see "Telemetry (DynamoDB) > Opt-out").

## Player and Sharing

Covers FR-05 (Phase 4). The frontend owns the player and the share payload. The backend adds only `POST /tracks/resolve`.

### Player and audio

- **CORS.**
  - Audio first loads with `crossOrigin="anonymous"` and is routed through Web Audio only after `canplay`.
  - On error, reload without CORS and play without effects. Never create a `MediaElementAudioSourceNode` for a non-CORS element.
  - Locally generated effects (clicks, hiss, fast-forward sound) work for every source.
  - The visual EQ reads the music only in CORS mode. Otherwise it animates from the synthetic signal, and the UI makes no claim that it shows the music.
  - There is no backend audio proxy.
- **Preview tracks.** Tracks whose playable length is a short preview (for example 30s from Deezer or iTunes) are labelled "30s preview". Reels and counters use the playable length.
- **URL freshness.**
  - Run one batch resolve on tape load. Each resolved track's `playback` carries `resolvedAt`, a timestamp kept in memory only and never persisted or shared. Every per-track resolve sets it too, and so does every Side B response (see "Side B row playback").
  - On Play, when the track's URL was resolved less than 10 minutes ago (`PLAYBACK_URL_MAX_AGE_MS`), call `audio.play()` immediately, inside the click. Otherwise resolve first, then play. Auto-advance follows the same rule.
  - Reason: Safari accepts `audio.play()` only inside the user gesture, so a request before it can make the browser refuse playback. Deezer's signed preview tokens last about 15 minutes, so a URL younger than 10 minutes is safe to use.
  - A playback or load error on a track always re-resolves it once and seeks back to the saved position. If it still fails, skip it with a notice.
- **Offline.** The MVP caches no audio. Offline, the app shows saved tapes, labels, and metadata, and playback is disabled with a message. This replaces any statement implying that cached audio plays offline.
- **AudioContext.** Create or resume it only inside the Play gesture.
- **Reels.**
  - The angle comes from `currentTime` through `requestAnimationFrame` and refs, not React state.
  - The supply reel radius follows the remaining time on the side.
  - With `prefers-reduced-motion`, the reels do not spin and progress shows as a bar.
- **Flip.**
  - Disabled with the label "No Side B" when Side B is absent.
  - Otherwise it pauses, switches side, and resumes the other side at its saved position.
  - Rewind and fast-forward are hold-to-scrub within a track.
  - Previous and next across tracks are allowed, since No Track Skipping is post-MVP.
- **Side B row playback.** Each Side B row has its own "Play" button (replaced by "Pause" while that row plays), so a recommended track can be heard without flipping first.
  - *Flip and jump.* `playAt("B", index)` plays that track from its start. When the tape is on Side A, it first flips: it saves the Side A place (track, time), stops, clicks the flip sound, and switches to Side B, so the next flip back resumes Side A where it was left. When Side B is already on the deck, a paused current track resumes where it stopped, a running one is left alone, and any other row starts from 0. A track that cannot play is ignored.
  - *Synchronous play.* `playAt` follows the "URL freshness" rule: it is called from the click handler, creates or resumes the `AudioContext` there, and the audio element starts inside that call when the row's URL was resolved less than 10 minutes ago. Otherwise the URL is resolved first, then played. Auto-advance continues down the Side B queue.
  - *`resolvedAt` on Side B responses.* The client stamps `playback.resolvedAt` with the time a `POST /recommend-side-b` or `/recommend-side-b/replace` response arrives, for every entry, so a row can start inside the click with no request first. This is safe because the backend resolved those links for this very request, or took them from its live cache, which keeps a lookup at most 300 s by default (600 s at most) against Deezer's roughly 900 s previews (see "Side B Engine > Live-first sourcing > Cache"). A stale link fails to load, and the player then re-resolves it once and seeks back before it skips the track. That re-resolve is the safety net.
  - *Indicators.* The playing row shows "Playing" and `aria-current`. A row shows "Unavailable" when its track is not playable or the player skipped it for failing to load or play (`unavailableIds`, kept in memory only, and cleared when the track loads later). The Play button of such a row, and of every row while the browser is offline, is `aria-disabled` with a screen-reader reason, and does nothing.
  - *The main player follows Side B.* The app owns one player engine shared by the main player and the Side B list. When Side B changes, the engine follows the track on the deck by `track_id`. After a regenerate, the new Side B replaces the queue, and where Side B was left is forgotten (see "Side B Regeneration"). After a replace, the engine follows the track on the deck by `track_id` (a replace never touches the playing track), and the saved place of the side that is off the deck follows its track too, going back to the start when that track is the one replaced.
  - *Replacing the playing track is blocked.* Its Replace button is disabled with a visible reason (see "Side B Regeneration").

### Sharing

- **`SharePayloadV1`.** The shape is `{v:1, format, a: track_id[], b?: track_id[], d: TapeDesign, c?: contact}`. The envelope version `v` is still 1. `d` is a version 2 design when it is written, and a version 1 design in a link made earlier is still decoded and migrated (see "Tape Design Model").
  - `encodeShareUrl` builds the payload (`b` is omitted when Side B is empty, and `d` goes through `serializeTapeDesign`), compresses it with LZ-String `compressToEncodedURIComponent`, and returns `${baseUrl}#s=${encoded}`.
  - The hard cap is 1000 characters of the whole URL. Above it, generation is refused with `{ok: false, reason: "too_large", length}` and nothing is truncated. The UI says what to remove: the contact info, tracks, or label and dedication text. An invalid contact is refused with `reason: "invalid_contact"` and the failing field.
  - The Share modal is not the only place that says so. The share link bar shows the same length early, while the tape is being edited (see "Share size meter" and "Share link bar").
  - `decodeSharePayload(hash)` returns `SharePayloadV1 | null` and never throws. It rejects an `s` value longer than 2000 characters before decompressing, and a decompressed text longer than 20000 characters before `JSON.parse`. It validates `v`, `format`, the ID regex `^(sc|sp|dz|it|jm|au|ds)_[A-Za-z0-9]{1,64}$`, at most 100 IDs per side, `parseTapeDesign`, and the contact. A track ID may appear once on the whole tape: a repeat inside a side or on both sides is rejected. The result is built field by field from own properties, so `__proto__` and `constructor` keys in the input have no effect. A failure shows "This tape can't be opened."
  - Side B explainability notes are not shared.
  - The recipient flow reads `#s=` at start and on `hashchange`, then removes the fragment with `history.replaceState` and never logs it. A valid payload shows a "Shared tape" card (J-Card title, format, counts) with "Open" and "Dismiss". "Open" asks for confirmation when there are unsaved changes, resolves the tracks through `POST /tracks/resolve` (cached metadata fills in tracks the backend does not return, and the rest become unavailable placeholders), and loads the format, design and tracks as a new tape with no `tapeId`. It is not saved until the user presses "Save tape".
- **Contact.** Contact data is optional: `{fn ≤ 60, email? ≤ 100, tel? ≤ 30}` in code points. Each field goes through `sanitizeText`. A contact needs a name, and an email or phone must have a plausible shape (basic checks, not full RFC validation). A value over its limit is rejected, never cut. The recipient sees it as text only, and "Download contact (.vcf)" builds a vCard 4.0 Blob with RFC 6350 escaping of `\`, `,`, `;` and newlines and line folding at 75 octets (never inside a UTF-8 sequence). The sharer UI warns: "Anyone who scans this code or opens the link can read this contact info."
- **Measured size.** All tapes below are C-90 with 25 + 25 tracks, IDs of 9–10 random digits (`dz_3135556123` style, drawn digit by digit, so they compress about as badly as real ones), every design text at its maximum, the dedication in 4 lines, and, when there is one, a maximum contact (60 + 100 + 30). The base URL is `https://mixtape.example/` (24 characters). The test `payload.size.test.ts` prints these numbers.

  | Variant | Design v1 (30 + 20 + 80) | Design v2 (30 + 20 + 24 + 24 + 24 + 80) | Fits in 1000 |
  | --- | --- | --- | --- |
  | Multi-byte (CJK) text, maximum contact | 1822 | 2253 | no |
  | ASCII text, maximum contact | 1289 | 1495 | no |
  | Multi-byte text, no contact | 1323 | 1736 | no |
  | ASCII text, no contact | 985 | **1208** | **no** (fit under version 1) |

  **What changed with version 2.** The ASCII, no-contact worst case no longer fits: no variant of the worst-case tape does now. The growth has two parts. The new keys and fields cost about **110 characters** even when every new text is empty (985 becomes 1095), and each character typed in the spine and the notes costs about 2.5 characters of URL. With every text empty, the same 50-track tape is 862 characters, so at 50 tracks the cap leaves about 138 characters for all text together.

  **Tracks that fit in 1000 characters (ASCII, no contact).**

  | Tape | Version 1 | Version 2 |
  | --- | --- | --- |
  | Default design (no text) | 75 | 63 |
  | Every v2 text at its maximum | not applicable | 27 |
  | A typical customized tape (title 14, sticker 8, spine 12, notes 10 + 10, dedication 40, a template and styles set) | not measured | 44 |

  **Limits considered, and why none is applied.** Each row is the 50-track ASCII tape with no contact, and the tracks that fit.

  | Limits (J-Card / sticker / spine / each note / dedication) | URL length at 50 tracks | Tracks that fit |
  | --- | --- | --- |
  | 30 / 20 / 24 / 24 / 80 (current) | 1208 | 27 |
  | 30 / 20 / 16 / 16 / 80 | 1172 | 31 |
  | 30 / 20 / 16 / 12 / 80 | 1158 | 32 |
  | 30 / 20 / 12 / 12 / 60 | 1123 | 36 |
  | 24 / 16 / 16 / 12 / 40 | 1086 | 41 |
  | 30 / 20 / 0 / 0 / 80 (version 1 text, no new text) | 1095 | 39 |

  No limit set brings the 50-track worst case under 1000, because the structure alone is 862. The limits stay as specified (24 for the spine and each note), and the cap stays at 1000 (a product decision). The size meter says what to remove while the tape is edited, so a refusal does not come as a surprise. Options that need a product decision, in the order of how little they cost:
  1. **Leave default design fields out of the wire form.** Omitting `label_template`, `spine` and `side_notes` when they equal their defaults brings a default-design tape from 63 back to 77 tracks and a tape that uses none of the version 2 fields from 49 to 62. A tape that uses them gains nothing (the typical customized tape stays at 44). It changes the wire format, so it needs a decoder change that treats a missing field as its default, which version 2 parsing does not do today.
  2. **Shorter wire keys.** Compression already absorbs most of the repetition, so the gain is small and it hurts readability.
  3. **Raise the cap.** The QR code and a link can carry far more. The NFC limit (868 bytes) is the tighter one, and it is already measured separately.
- **Share size meter.**
  - `measureShare(mixtape, contact?, baseUrl) -> {length, limit: 1000, ok, nfcBytes, nfcOk}` (`src/share/measure.ts`) reuses `encodeShareUrl`, so it gives the same length as the Share modal. A contact that is not valid is left out of the measure, because the Share modal asks for a fix first. `nfcBytes` is the URL size in UTF-8 bytes and `nfcOk` is `nfcBytes <= 868`.
  - The readout lives in the share link bar under the header (see "Share link bar"), as "742 / 1000" with an icon, and as "Shareable link: 742 / 1000" for assistive technology. It replaces the former Deck meter (`ShareSizeMeter`, removed). The logic is the hook `useShareSize` (`src/share/useShareSize.ts`), the messages are in `src/share/shareMessages.ts`. The contact form state lives in `App` (`useContactForm`), so the readout counts the contact typed in the Share modal. The tape is measured 250 ms after the last change (debounce), not on every keystroke.
  - Thresholds: normal below 850 characters (85% of the cap), warning from 850 up to 1000 (the text adds "(nearly full)"), and over above 1000. Over shows "Too big to share — remove the contact info, shorten the labels, or remove tracks". Each state also has an icon, so colour is not the only cue.
  - When the tape is over, it names the biggest contributor with at most three extra measurements: the tape without the contact, and the tape with empty label and dedication text. If removing the contact is enough, it says so. If clearing the label and dedication text is enough, it says so. If both are enough, it names the one that saves more. If only both together are enough, it says that. If neither helps, it says the track list is the biggest part.
  - With Web NFC supported, the readout also says "NFC tag: fits" or "NFC tag: too big" (868 UTF-8 bytes), in its text for assistive technology. A link between 869 and 1000 characters fits in a link and a QR code, but not on an NTAG216 tag.
  - Accessibility: the readout is not a live region. The bar's one `role="status"` `aria-live="polite"` region speaks only when the state changes (normal, warning, over), never on a change that keeps the state, and not for the first state shown. The same region says "Copied!" after Copy link.
  - It is feedback only. It never blocks editing or adding tracks, and the Share modal keeps its refusal.
- **QR.**
  - The share URL is rendered as an SVG (`qrcode.react`, error correction level M, 4-module quiet zone, no automatic level boost) only when encoding succeeded. When the payload is too large nothing is drawn, and the reason is shown instead.
  - The SVG has the accessible name "QR code for this tape's share link", and "Download QR (SVG)" saves it as a standalone file.
  - The phone camera opens the URL, so there is no in-app scanner.
- **Web NFC.**
  - It writes a URL record to an NFC tag from a user gesture: `new NDEFReader().write({records: [{recordType: "url", data: url}]}, {signal})`, started inside the click handler.
  - It is feature-detected with `"NDEFReader" in window && isSecureContext`, and the control is not rendered when unsupported.
  - The write is disabled, with a reason, when the URL is longer than 868 UTF-8 bytes (NTAG216 usable capacity).
  - While writing, the UI shows "Hold your phone near the tag…" and a Cancel button that aborts through the `AbortController` signal. Success shows "Tape written to the tag." `NotAllowedError`, `NotSupportedError`, `AbortError` and `NetworkError` (usually a tag that is too small, or a failed write) map to friendly messages. Any other error shows a generic message, and the raw error text is never shown.
  - Web NFC writes tags. It does not do phone-to-phone transfer.

## Console and UI

Covers the Cassette redesign of the frontend (Phase 5). It changes how the app looks and is laid out. It adds no backend change, and it changes no data contract except the design version (see "Tape Design Model").

### Console layout

The app is one console that is as tall as the screen. The layout depends on the width, read once through `useLayoutMode` (the same breakpoints as Tailwind's `md` and `lg`): **mobile** below 768px, **tablet** from 768px to 1023px, **desktop** from 1024px. A control is rendered in one place only, so it is never in the page twice. Without `matchMedia` (jsdom) the mode is desktop.

| | Desktop (1024px and up) | Tablet (768 to 1023px) | Mobile (below 768px) |
| --- | --- | --- | --- |
| Page | Exactly the screen height, **no page scroll**. | Stacked, the page scrolls, and the header and the share bar under it are sticky so New, Save, Library, Copy link and Share… stay in reach. | Exactly the screen height, no page scroll. The header and the bottom bar stay put, and the area between them (`main`) scrolls inside itself: the Deck, then the Workbench at its natural height. |
| Header | Wordmark, tape title with an unsaved marker, and New, Save and Library. Share is not a header button: the share link bar under the header has it. | Same. | Wordmark, New and Save only. |
| Share link bar | 34px strip under the header: status LED, link, size, **Copy link**, **Share…**. | Same. | 28px strip: LED and label, size and **Copy link**. Share is in the bottom bar. |
| Deck | Left column: the player in two columns (cassette with its time bar, and the VFD telemetry with the flip and hiss controls and a short equalizer), with the transport in one row under both. It scrolls inside itself if it is taller than the screen. | Above the Workbench: one compact VFD line, a compact cassette with its time bar, and no equalizer. | Compact, as on tablet. |
| Workbench | Right column. Tabs: **Side A**, **Side B**, **Studio**. The panel scrolls inside itself. | Under the Deck, at least 28rem tall, same tabs. | One panel at a time, switched from the bottom bar (no tab list). |
| Library | A drawer from the right (28rem wide at most). | Same. | A bottom sheet. |
| Share | A modal. | Same. | A full-height sheet. |
| Studio | The third tab. | Same. | A full-height sheet opened from the bottom bar. |
| Bottom bar | None. | None. | Five buttons: Side A and Side B switch the panel (`aria-current="page"`), Studio, Library and Share open a sheet (`aria-haspopup="dialog"`, `aria-expanded`). Each is at least 44 x 44 px, and the bar clears the home indicator. |

- A "Skip to workbench" link is the first control, and moves focus to the Workbench.
- On mobile and tablet the Workbench is below the Deck and may be out of view, so choosing a panel (a bottom bar button, or a tab on tablet) scrolls the Workbench to the top of the scrolling area (an instant jump with reduced motion). From 1024px both are on screen and nothing scrolls.
- **Scroll containers are `position: relative`.** Visually hidden (`sr-only`) text is absolutely positioned, and `overflow` clips an absolute child only when the container is its containing block. The page root, the Deck column, the Workbench, its panels and the dialog body are all `relative`; without it the hidden labels of rows below the fold stretched the page by up to 317 px at 1280 x 800.
- A received tape (a share link) is a "Shared tape" card above the console, at most 45% of the screen tall and scrollable. It is not a modal, so it does not block editing.
- **Capacity bar location.** The capacity bar is at the top of the Side A tab and of the Side B tab (when Side B has tracks), on every screen size, and not in the Deck. Reason: capacity matters while tracks are added or removed, which happens in those tabs, and the Deck is height-constrained. It also removes the rule that made the Deck follow the active tab. The bar, its rules and its messages are unchanged.
- The Studio mounts the first time its tab is opened and stays mounted after that, so its open section and what was typed are kept. On mobile it lives in a sheet, and the sheet closes into the Studio tab if the screen widens. A Studio tab left selected on a wider screen shows Side A while the screen is narrow, and comes back when it widens.

### Library drawer and Share modal

The Share modal opens from **Share…** in the share link bar (focus returns to that button when it closes), or from **Share** in the bottom bar on mobile. There is no Share button in the header, and no share trigger in the Deck.

- The **Library** (saved tapes) is a `Dialog` (drawer, or bottom sheet on mobile). Loading a tape closes it. Focus returns to the Library button.
- The Library drawer also holds the telemetry toggle below the saved tapes (see "Telemetry (DynamoDB) > Opt-out").
- The **Share modal** is a `Dialog` named "Share", with the description "Send this tape as a link, a QR code or an NFC tag." Its body is the `SharePanel` component, in this order:
  1. The **tape card**: a small cassette in the current shell and label template with the note of Side A on it, the J-Card title, the format, the track counts, both side notes (as text, "A: ..." and "B: ...") and the start of the dedication. It appears only when the tape has a Side A track.
  2. **Contact info (optional)** with its warning ("Anyone who scans this code or opens the link can read this contact info.").
  3. **Link**: the URL, "Copy link", and its length against 1000. A tape that is too big shows the reason and what to remove, and the actions stay disabled.
  4. **QR code** as an SVG, with "Download QR (SVG)".
  5. **Send**: where the browser has the Web Share API, a **Share...** button opens the system share sheet with a title, a short message and the link. Closing the sheet is not an error, and a failure says "Couldn't open the share sheet. Copy the link instead." Below it are links that open Email, WhatsApp, Telegram and X in a new tab (`rel="noopener noreferrer"`).
  6. **Write to NFC tag**, only where Web NFC is supported.
- **Privacy note.** Right above the quick links: "Sharing through these apps sends the link, including your tape and any contact info, to that service." The quick links point to it with `aria-describedby`. The system share sheet does not need it, because the user picks the target there.

### Primitives

All of these live in `src/components/ui/` and are the only way a dialog, a set of tabs or a notice is built.

**`Dialog`** (variants `modal`, `sheet`, `drawer`; `sheet` can be full height):
- It renders into a `document.body` portal with `role="dialog"`, `aria-modal="true"`, a name from its title and an optional description.
- **Focus.** On open, focus moves to `initialFocus`, or to the first focusable element of the body, or to the close button. **Tab and Shift+Tab are trapped** inside it. A group of radio buttons counts as **one** Tab stop (its checked radio, or its first when none is checked), as in a browser: the trap compares focus with the first and last Tab stops, so counting every radio would let Tab leave through a group whose last radio is not the checked one. **Escape** closes the top dialog only.
- **`inert`.** While it is open, every other child of `document.body` is `inert` (an element that was already inert is left alone and restored), and body scroll is locked. An element marked `data-inert-exempt`, the toast region, stays live.
- **Open state.** The open rule of the panel (`[data-state="open"][data-variant]`) must out-rank the variant rules that park a closed panel off-screen with a `transform`. They have the same specificity as a bare `[data-state="open"]` rule and come later, so the panel stayed closed in a browser while every jsdom test passed. `dialogCascade.test.ts` compares the selectors.
- **Return focus.** On close, focus goes back to the element that had it on open, or to `returnFocusRef` when that element was not focused (Safari and Firefox on macOS do not focus a button on click).
- A click on the backdrop closes it when `dismissible`. Dialogs can nest: only the top one is interactive.
- Motion: see "Animations".

**`Tabs`** follow the WAI-ARIA tabs pattern with automatic activation. The arrow keys, Home and End move focus and select; only the selected tab is in the Tab order (`tabindex` 0 and -1). Each panel is labelled by its tab, and an inactive panel is `hidden` but **stays mounted**, so what was typed in it is kept. The tab list can be hidden when another control switches the panels (the mobile bottom bar), and an optional indicator slides under the selected tab. The Workbench and the Studio sections both use it.

**Toast region.** One `role="status"` polite live region owned by `ToastProvider`, in the page from the first render so the first message is read, rendered into `document.body` and exempt from `inert` so a notice raised inside a dialog is still read. A toast has no controls and lets pointer events through. A toast with the same `key` replaces the earlier one, at most 3 show at once (the oldest is dropped), and each lasts 6 seconds. It sits above the mobile bottom bar. Errors that need attention are not toasts: they keep `role="alert"` where they are. Components that can run alone, such as the player, show their own inline notice when there is no provider.

### Studio

The Studio is a live editor. Every control writes to the design as it is used, and the cassette in the Deck, the preview in the Studio and the J-Card follow at once, so there is **no Apply button**.

- **Preview.** A strip at the top that stays in view while the controls scroll: the cassette, the J-Card (with the spine and the template), and a **Preview side** switch ("A side" and "B side", native radios). The switch redraws only the preview: the preview is not given the player, so playback, the side on the deck and the Flip button cannot change. Focusing the Side A or Side B note brings that side into view. On mobile the strip is the compact preview at the top of the sheet.
- **Sections** (WAI-ARIA tabs, "Studio sections"): **Shell**, **Label**, **Text**.
  - **Shell.** One large swatch per finish: Clear plastic 90s (clear smoky acrylic), Matte black, Bone white (cream vintage), Neon Edition (translucent neon) and Gold Edition (metallic). Each swatch is the real cassette drawing in that finish with a blank label, not a colour box.
  - **Label.** The template picker (four mini previews of the real label, drawn with the same code as the cassette), then typography and ink for the J-Card, the center sticker and the spine, each its own pair of radio groups.
  - **Text.** J-Card title, sticker text, spine text, Side A note, Side B note and the dedication. Each has a label, a counter ("12 / 24 characters"), and a polite message "Limit of N characters reached", spoken only while the limit is reached.
- **Keyboard and focus.** Every control is a native input with a label. The swatches and pickers are native radios: one Tab stop per group, the arrow keys move and select (and wrap), and Space selects. The focus ring is visible on the swatch card. A checked swatch has a thicker amber border and a glow, and its name is text, so colour is not the only cue.
- **Cost.** The swatch and template drawings are memoized (they never change), and the Studio is built on first open, so typing in a field does not redraw them.

### Hardware design system

The look is a cassette deck: a matte black chassis, a brushed aluminium faceplate, raised keys and inset wells, a warm amber LED, a red REC tone and a cyan-green phosphor display.

- **Tokens.** Every colour is a plain `#rrggbb` in `@theme static` in `src/index.css`: chassis, metal (faceplate and its engraving ink), surfaces (panel, raised key, inset well, chip), two line weights, four text tiers (`ink`, `ink-soft`, `ink-muted`, `ink-faint` for disabled text only), the accent LED, REC red, danger, the VFD phosphor and its glass, the focus ring and paper. Corner radii are `--radius-panel` and `--radius-control`.
- **Token contrast test.** `src/lib/tokens.contrast.test.ts` reads `index.css` from disk and checks every text-on-surface pair at 4.5:1 and every control border, LED and the focus ring at 3:1. A new token pair is added there.
- **Textures.** Pure CSS, painted once as static backgrounds: a faint noise tile (a tiny SVG data URI whose filter the browser rasterizes once), a fine vertical brushed-metal grain, and the bevel and inset shadows. They are faint, and text never sits on a texture without a solid or near-solid backing. No runtime filter is applied to anything that animates.
- **Fonts.** All self-hosted from `@fontsource` packages as latin (and latin-ext where the package has it) woff2, weight 400 only, with `unicode-range`, and precached by the Service Worker.

  | Face | Used for | License | Files (woff2) |
  | --- | --- | --- | --- |
  | Special Elite | Headings, `typewriter` | Apache-2.0 | latin 53.3 kB, latin-ext 25.2 kB |
  | Permanent Marker | `marker` | Apache-2.0 | latin 29.6 kB |
  | Caveat | `pencil` | OFL-1.1 | latin 48.8 kB, latin-ext 18.6 kB |
  | **VT323** | The deck's VFD readout | **OFL-1.1** | latin 17.9 kB |
  | System stack | `printed` | n/a | none |

  `printed` adds no font. A small OFL face was not needed: the system condensed sans reads well on a label, works offline, and costs nothing to load.
- **Deck display.** The VFD shows the side, the track number, the elapsed and remaining time, the tape format and the status in VT323 (ASCII only: digits, A to Z, ":" and "-"). The glass is `aria-hidden`. (The layout of the display is described in "Deck layout and time bar".) The same information is in an **`sr-only` sentence** (`deckSummary`, for example "Deck display: side A, track 2, C-60, playing, 01:12 elapsed, 02:48 remaining.") that is **not** a live region, so the clock ticking every second is never announced. Live announcements stay with the toast region and the player notices.
- **Controls.** Keys (`ui-button`), tabs, choices (`ui-choice`), fields (`ui-field`) and paper (`ui-paper`) are shared classes in `index.css`. With a mouse a button is 40px tall (32px for the small ones) and a field 42px. Below 768px wide, and on touch devices (`pointer: coarse`), buttons, fields and deck keys are at least 44px tall. The bottom bar items (56px) and the Studio sub-tabs are 44px or more, and the swatches and radio labels are `min-h-11`.

### Deck layout and time bar

- **One Play/Pause toggle.** The transport has one key between Rewind and Fast-forward, not two. Its accessible name is "Play" when stopped or paused and "Pause" while playing (or loading), and its icon follows. Because the name changes, it carries **no `aria-pressed`**: per WAI-ARIA a toggle uses either a changing name or `aria-pressed`, never both. The latched look is `data-state="playing|paused|stopped"`: depressed, with the amber bar LED lit while playing, a grey bar while paused. Behaviour is the same as before: stopped or paused runs the Play handler (AudioContext creation and resume, `audio.play()` in the click, the click sound), playing runs Pause, and offline disables it only while it would start playback (Pause stays available), with the same message. Space and Enter work as on any native button. The Side B row Play and Pause buttons are unchanged. Rewind and Fast-forward keep `aria-pressed` (they hold a scrub).
- **Time bar.** One thin strip (6px) along the bottom edge of the tape window, inside the deck shell, with VFD digits for the side's elapsed time at its left end and the time left at its right end. It is the only progress display: there is no bar outside the deck, and with reduced motion the cassette draws none of its own (the strip stays). It is a `role="progressbar"` named "Side progress", with `aria-valuemin`, `aria-valuemax`, `aria-valuenow` and a value text such as "03:12 of 30:00, Side A". It is not a live region, so a tick is not announced, and its digits are `aria-hidden`.
- **From `lg` (telemetry layout).** Two columns: the cassette window on the left, and the VFD telemetry on the right with, top to bottom: the A/B LED pair (the side on the deck is lit), the tape format and the status (PLAY, PAUSE, FF, REW, STOP or OFFLINE); the title and the artist; the source badge, "30s preview" for a preview and "Track N of M"; the track elapsed and remaining; the side elapsed and remaining. Under the glass are Flip, the hiss toggle and a short equalizer. The transport is one row under both columns. Title and artist are one line each, cut with an ellipsis (`white-space: nowrap`), so a long name cannot change the height of the module, and they are in `title` and in the summary sentence.
- **Below `lg`.** One compact VFD line, "#01/05 · SIDE A · 00:12 -03:08", and the status at its right. Under it, the compact cassette with its time bar, and beside it the title and artist (one line each, `aria-hidden`), the source badge, Flip and the hiss toggle. The glass is `aria-hidden`, nothing is shown twice, and there is one `sr-only` summary, as before. The summary now also names the track ("Track 1 of 5: Title by Artist, via Deezer, 30s preview.") and the side time.
- **Flip room.** The cassette in the deck window is at most 20rem wide, the perspective is 1200px, and the window has 14px of padding above. Measured while turning: the card stays 9 to 10px inside the window on both sides and reaches at most 8px above it, inside the bay padding, so it never touches the telemetry column.

### Share link bar

- **What it is.** A slim chassis strip attached to the bottom edge of the header, 34px tall (28px on mobile). It is the divider between the header and the workspace, in the same sticky block as the header, and a landmark region named "Share bar". The tab order is header, share bar, workspace. The skip link still targets the Workbench.
- **Contents, left to right.** (1) A status LED with its words: "Ready to share" (also while the link is nearly full), "Too big to share", "Add a track to share", or "Fix the contact info" when the contact form holds an invalid contact. The LED is a lit disc, or an empty ring when there is nothing to share. (2) The share link in VFD digits, one line cut with an ellipsis, `aria-hidden` and selectable (not on mobile). (3) The size readout "✓ 742 / 1000", with ⚠ from 850 and ✖ over 1000, and the same thresholds and announcements as before. (4) **Copy link**: one click, "Copied!" for 2 seconds in the polite region. It copies the link as it is at the click, not the one from 250 ms earlier. (5) **Share…**: opens the Share modal.
- **States.** When the tape is too big, empty or has a contact to fix, Copy link is disabled, the label says why, and the button's description carries the full reason (the over message and the hint, or "Add a track to Side A to share the tape."). Share… stays enabled so the modal can say more.
- **Mobile (below `md`).** A 28px strip with the LED and label, the size readout and Copy link. No link text and no Share…: Share stays in the bottom bar. The bar fits the zero-scroll layout at 360 x 740, so it is not hidden. The buttons are drawn small, but each is a hit area of 44px (a transparent button around a small face) that overhangs the strip over empty header and workspace padding. The same hit area applies on any touch device.
- **Removed.** The Deck share size meter (`ShareSizeMeter`), the share trigger in the Deck and the header Share button no longer exist.

### Measured viewport results

Headless Chromium 151, API, audio and art mocked, service workers blocked, Side A with 5 tracks and Side B generated, deck playing. Overflow is the page's `scrollHeight` and `scrollWidth` beyond the viewport, in px.

| Viewport | Page overflow (y / x) | Module height | Module in view | Notes |
| --- | --- | --- | --- | --- |
| 1280 x 720 | 0 / 0 | 408 | yes | |
| 1280 x 800 | 0 / 0 | 408 | yes | |
| 1366 x 768 | 0 / 0 | 408 | yes | |
| 1440 x 900 | 0 / 0 | 417 | yes | |
| 1920 x 1080 | 0 / 0 | 417 | yes | |
| 1024 x 768 | 0 / 0 | 436 | yes | |
| 768 x 1024 | 651 / 0 | 375 | yes | Tablet: the page scrolls by design (Deck above the Workbench). Not a target. |
| 414 x 896 | 0 / 0 | 361 | yes | `main` scrolls inside itself (801px: the Workbench is below the Deck). |
| 390 x 844 | 0 / 0 | 385 | yes | `main` scrolls inside itself (957px). |
| 375 x 667 | 0 / 0 | 385 | yes | `main` scrolls inside itself (1067px). |
| 360 x 740 | 0 / 0 | 385 | yes | `main` scrolls inside itself (1022px). |

- Play/Pause, Flip, Rewind, Fast-forward, Copy link, Share… (or Share in the bottom bar), the three Workbench tabs (the bottom bar on mobile) were all in view. On the touch viewports (768 and below) every one measured at least 44 x 44 (Copy link 87 x 44, bottom bar buttons 56px tall).
- Long text: a title of 80 characters and an artist of 80 characters were cut with an ellipsis, and the module height was identical to the one with short text at 1280 x 800, 1920 x 1080, 1024 x 768, 768 x 1024, 390 x 844 and 360 x 740. The full text is in `title` and in the summary.
- Axe: no violation in the main view or in the Share modal at any of the eleven sizes after the fixes. It found two in the main view first: the share bar outside every landmark (it is now a region) and the scrollable search results with nothing focusable in them (the list is now focusable). Console errors: 0 at every size.
- Not measured: real devices, and `color-contrast` over gradients (axe cannot decide it).

### Animations

Only `transform` and `opacity` animate. Nothing animated carries a filter, a blur or a layout property.

| Motion | What it does | Length |
| --- | --- | --- |
| **Reel inertia** | The reels speed up when the tape starts, coast to a halt when it stops, and run 6 times faster on fast-forward and rewind. While the tape plays at normal speed the angle follows the playhead (90 degrees per second), so inertia shapes only the transitions. | Start 400 ms, stop 600 ms, catch-up time constant 250 ms |
| **Flip** | The cassette turns over in 3D (`perspective: 1200px`, a hidden back face) and the face swaps at the midpoint, with the click. Quick flips queue at most one more turn. The deck switches side at once: the audio never waits for the drawing. | 650 ms, midpoint 325 ms |
| **Button** | A key moves down 2px on press and a latched key stays down. | 70 ms (60 to 90 ms) |
| **Modal, sheet, drawer** | The backdrop fades. The modal rises and scales up slightly, a sheet slides up from the bottom, and a drawer slides in from the right. | 200 ms |
| **Tab** | The bar under the selected Workbench tab slides. | 200 ms |
| **Toast** | Slides up and fades in. | One short keyframe |

- **Reduced motion** (`prefers-reduced-motion: reduce`): the reels do not spin, and the time bar of the deck (see "Deck layout and time bar") is the progress display. The flip is **instant**: the face swaps at once and no timer runs. Key travel drops to 1px with no transition. Dialogs and the tab indicator have no transition, and the toast has no animation.
- **Performance rules.** The reel angle is written through refs in one `requestAnimationFrame` loop that runs only while the tape plays or scrubs and the tab is visible, never through React state. `will-change` is set only while a flip runs. Shadows and textures are static. The Studio's drawings are memoized and built on first open, and a decorative drawing is `aria-hidden`. Tests pin the motion rules (`src/styles/motion.test.ts`): durations, transform-only, no filter on the cassette, and the reduced-motion overrides.

## Open risks

- The 1000-character share cap refuses all four worst-case tapes under design version 2 (see "Measured size" in "Sharing"), where one fit under version 1. A tape with long labels, notes, a dedication or a contact has room for far fewer tracks than a bare tape: 27 with every text at its maximum, 44 for a typical customized tape, and 63 for the default design. The size meter warns early, but raising the cap or shortening the payload (for example, omitting the default design fields) is a product decision.
- Sharing, the QR code and Web NFC have only been tested with jsdom and a mocked `NDEFReader`. They need checks on real devices (phone camera, Safari and Chrome on Android, a real NFC tag).
- The SoundCloud adapter has not been checked against the live API. If SoundCloud stream URLs need authenticated access, SoundCloud stays unusable, because the MVP has no backend audio proxy (see "Player and Sharing"). It stays disabled unless credentials are set.
- Deployment, rate limiting and telemetry have only been tested with unit tests and fakes. Nothing has been deployed to Render or run against a real AWS account. Check against the vendor docs: Render's `X-Forwarded-For` behaviour and `TRUSTED_PROXY_HOPS=1`, the Secret Files path `/etc/secrets`, acceptance of `PYTHON_VERSION=3.11.2`, the free-plan spin-down, and the DynamoDB Always Free allowances and CLI commands. The boto3 IMDS probe concern is mitigated in code (no boto3 session unless telemetry is configured) and by `AWS_EC2_METADATA_DISABLED`. Whether that variable stops the probe in the pinned boto3 version has not been checked against boto3's documentation.
