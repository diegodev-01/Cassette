# Technical Design — MVP Mixtape Resurrection

## Objective

Define the technical architecture for creating digital tapes with a hand-curated **Side A** and an optional ML-generated **Side B**, customizing cassette aesthetics, playing them with tactile effects, and sharing them via QR, compressed URL, or Web NFC.

## Components and Responsibilities

1. **PWA Frontend:**
   - Song search (Deezer/iTunes and aggregator), per-side capacity bar by tape format (C-60 = 30 min/side; C-90 = 45 min/side), and *Drag & Drop* reordering on Side A.
   - Optional Side B: intent selector (*Same Vibe*, *Deep Cut Discovery*, *Plot Twist*) and per-track explainability display. A tape may contain only Side A.
   - Shell, label (*J-Card* and center sticker), and back-case dedication customizer.
   - Player built with Web Audio API (mechanical clicks, optional *hiss*, visual equalizer), A/B flip and spinning reel animations, and QR / LZ-String / Web NFC support.
2. **FastAPI Backend:**
   - `GET /search`, `POST /tracks/resolve`, and `POST /recommend-side-b`.
   - Parallel aggregator with a 1.5s–2s *timeout*, silent failure hiding, and mapping to the `Track` model. It queries SoundCloud, Deezer, iTunes, Jamendo, and Audius. Spotify is post-MVP, and the local dataset is not a search source (its rows have no playable URL). It keeps only playable tracks: it discards `external_only` tracks and tracks without a valid stream/preview URL.
3. **ML Engine and Persistence:**
   - Side A profile extraction (exact dataset features, or estimates from artist and genre when a track is not in the dataset), in-process FAISS vector search, and BPM transition ordering (see "Side B Engine").
   - The MVP stores tapes in IndexedDB and shares them through LZ-String payloads, plus `POST /tracks/resolve`. Remote tape CRUD backed by PostgreSQL / Supabase is optional and post-MVP.

## Key Data Flow

1. The user builds **Side A** within the minute limit of the selected tape format.
2. Optionally, when **Side B** is requested, FastAPI extracts acoustic features and tags from Side A, computes similarity/KNN against the local dataset, orders tracks by BPM, and resolves each candidate through the external sources in parallel until a playable version with `source_badge` is obtained (see "Side B Engine").
3. The tape is saved to IndexedDB (remote storage on the backend is post-MVP), and a share link/QR (with optional LZ-String payload) or Web NFC exchange is generated. The LZ-String payload holds compact track references (`track_id` values) plus the visual config (design (`TapeDesign`, see design.md "Tape Design Model")), not full track data. When the tape has `.vcf` contact data, it travels in the QR payload (FR-05).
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

Covers FR-04 (Phase 3). The frontend owns this model. Phase 3 adds no backend changes and no persistence.

**Term.** "Design" is the versioned `TapeDesign` object. The "visual config" (also written "theme or design" in other sections) in the share payload is this object. There is no separate "theme" concept.

**Fields.** Enum values are lowercase snake_case.

| Field | Type | Rule |
| --- | --- | --- |
| `schema_version` | `1` | Literal. Any other value is rejected on parse. |
| `shell` | enum | `clear_90s \| matte_black \| bone_white \| neon \| gold`. Default `clear_90s`. |
| `j_card` | `{title, typography, ink}` | `title` is at most 30 code points. |
| `center_sticker` | `{text, typography, ink}` | `text` is at most 20 code points and a single line. |
| `dedication` | string | At most 80 code points and at most 4 lines. `""` means none. |
| `typography` | enum | `marker \| typewriter \| pencil`. |
| `ink` | enum | Fixed palette: `black \| blue \| red \| green`. |

**Sanitization.** Applied in this order: NFC normalization, strip control and bidi-override characters, collapse runs of spaces and tabs, trim, then cap by code points (not UTF-16 units, so an emoji counts as 1). Newlines are allowed only in `dedication`: CRLF becomes LF, and at most 4 lines are kept. Sanitization runs on serialize and on parse. While the user types, the editors enforce only the length and line caps, so typing a space or a trailing newline still works.

**Parsing.** `parseTapeDesign(unknown) -> TapeDesign | null` never throws. It returns `null` for an unknown `schema_version`, an invalid enum value, or a wrong type. Missing optional text becomes `""`. Text that parses is sanitized.

**Older data is capped, not rejected.** The limits were 40 / 24 / 140 code points before they were tightened to 30 / 20 / 80 so that more tapes fit in a share link. The change keeps `schema_version` 1: a saved or shared v1 design with longer text still parses, and sanitization on parse cuts each field to the new limit (the start of the text is kept, and the dedication also keeps at most 4 lines). Nothing is migrated on disk. A saved tape shows the shorter text from then on, and a tape opened from an old link carries the cut text if it is saved or shared again. A unit test covers a v1 design with 40 / 24 / 140 code points of text.

**Rendering.** User text renders only as React text nodes. Never use `innerHTML`, and never put user text in `style`, `className`, or URLs.

**Fonts.** Self-hosted through `@fontsource` packages (Permanent Marker for `marker`, Special Elite for `typewriter`, Caveat for `pencil`) and precached by the Service Worker, so they work offline. The UI labels the marker typography "Marker", not "Sharpie".

**Accessibility.** Every ink-on-paper pair meets WCAG 4.5:1, enforced by a unit test. Selectors are native radios in a `fieldset` with a `legend`. Text fields have labels, and their counters are linked with `aria-describedby`.

**Scope.** Design state lives in a separate `designReducer`. Phase 4 combines it with the tape state at serialize time. Phase 3 has no persistence. `.vcf` contact data is optional and owned by Phase 4. `no_track_skipping` and `tape_wear_level` are post-MVP and are not part of schema v1.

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
  - Request: `{side_a_tracks: Track[] (1–100), intent: "SAME_VIBE" | "DEEP_CUT_DISCOVERY" | "PLOT_TWIST", max_side_sec: int 60–2700}`. `max_side_sec` is the full Side B capacity.
  - Response 200: `{side_b_tracks: [{track: Track, explainability_note: string, origin: "catalog" | "discovery"}], reason: string | null, profile_match: {exact: int, estimated: int, ignored: int, estimated_by: {artist: int, genre: int, default: int}}}`.
  - `origin` is always present. `catalog` is a dataset candidate. `discovery` is a fresh pick found through an external catalog lookup (see "Side B Engine > Discovery picks"). The client reads a missing or unknown `origin` as `catalog`.
  - `reason` is set only when `side_b_tracks` is empty. Values:
    - `insufficient_audio_features`: no Side A track can be used at all, so no profile can be built. Side B works for any usable Side A, with estimated features when a track is not in the dataset (see "Side B Engine"), so this is rare: it needs a Side A that is empty or made only of tracks with no artist, no title, no tags and no features. The value stays in the enum for compatibility.
    - `dataset_unavailable`: there is no dataset index to search.
    - `no_candidates`: the engine returned no dataset candidates for this intent (for example, Plot Twist when no row meets the 0.3 valence contrast). No source is queried.
    - `no_playable_matches`: candidates existed, but none resolved to a playable track that fits the side, and no discovery pick fit either.
  - `profile_match` is always present, for every `reason` and for a non-empty result. It says where the Side A mood profile came from:
    - `exact`: tracks whose features came from the request (`audio_features`) or from the dataset lookup by normalized (artist, title).
    - `estimated`: tracks whose features were estimated. `estimated_by` splits them by the tier that supplied the features: `artist` (mean of the dataset rows by that artist), `genre` (built from the track's genre and mood tags), `default` (the dataset centroid).
    - `ignored`: tracks that cannot be used at all (see "Side B Engine"). Under the current `Track` validation only a track with a blank artist and title, no matching tag and no features is ignored.
    - Invariants: `exact + estimated + ignored == len(side_a_tracks)`, and `estimated_by.artist + estimated_by.genre + estimated_by.default == estimated`.
    - With `dataset_unavailable` there is nothing to estimate from, so `exact` counts only the tracks that sent their own `audio_features` and every other track is `ignored`.
    - The previous shape, `{matched, ignored}`, is gone. The client still reads it (`matched` as `exact`) and reads a missing or malformed `profile_match` as everything exact.
  - Invalid input returns 422. Any valid request returns 200, even when every source fails.

## Dataset

- Canonical columns: `track_id` (dataset row id), `artist`, `title`, `tags`, `energy`, `valence`, `tempo`, `danceability`, with optional `duration_sec` and `popularity` (0–100). The loader keeps the internal field name `dataset_id` and accepts both `track_id` and `dataset_id` as the column name.
- The default is a local `DATASET_PATH` (CSV/JSON). S3 loading is optional (task 2.1b).
- The dataset is used for `audio_features` enrichment and for Side B candidate discovery. It is not a search source.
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

The engine is a pure module (`app/recommender/`) that works on the loaded dataset rows. It does not call external sources. Resolving candidates to playable tracks and the `POST /recommend-side-b` endpoint belong to task 2.3.

**Vector.** `[energy, valence, tempo_norm, danceability]`, with `tempo_norm = clip((tempo - 60) / 140, 0, 1)`. A missing `danceability` is imputed with the dataset mean, or 0.5 when no row has it. Distance is L2 over float32 vectors (`faiss.IndexFlatL2`). Ties break by `dataset_id`, so results are deterministic.

**Side A features (four-tier cascade).** Every Side A track gets features, so Side B works whatever songs are on Side A. The first tier that succeeds wins (`app/recommender/estimate.py`):

1. `exact`: the track's own `audio_features`, or the dataset row found by normalized (artist, title) (`dedup_key`). `danceability` comes from the row, or is the imputed dataset mean.
2. `artist`: the dataset has rows by the same normalized artist, and the features are the mean of those rows (`VectorIndex` precomputes the artist keys, counts and means). The full normalized artist is tried first. Then the first artist of a multi-artist string, split on `,`, `&`, ` x `, `feat.`, `ft.` and `featuring`. The split is used for this fallback only: `dedup_key` is never changed, so exclusion of Side A rows and the exact lookup behave as before.
3. `genre`: one or more tags map through `GENRE_ALIASES` (genres) or the mood map. The features come from the shared heuristics (`app/dataset/heuristics.py`): the matched genre priors are averaged (each genre once), the mean mood delta is added when a mood tag is present, and the tempo is the genres' typical BPM, since a Side A `Track` has no BPM. A mood-only track uses the neutral default prior. There is no jitter, so the estimate is a pure function of the tags.
4. `default`: the dataset centroid, the mean vector of all rows. It keeps Side B working with no signal at all.

The cascade uses only the `Track` fields (`artist`, `title`, `tags`, `audio_features`) and the loaded dataset. It makes no network call. Tag coverage depends on the source: iTunes gives `primaryGenreName`, Audius gives genre and mood, and Deezer search results usually have no tags, so a Deezer track is estimated by artist or falls to the centroid.

**Side A profile.** A weighted mean of the Side A vectors, with the named constants `EXACT_WEIGHT = 1.0`, `ARTIST_WEIGHT = 0.75`, `GENRE_WEIGHT = 0.5` and `DEFAULT_WEIGHT = 0.25`. The profile summary (`energy`, `valence`, `tempo`) is weighted the same way. A track on the `default` tier carries no information about this Side A, so it contributes nothing as soon as at least one `exact`, `artist` or `genre` track exists: otherwise it would pull the profile toward the dataset average. When every track is `default`, the profile is the centroid. The smoothing start tempo is the tempo of the last Side A track that contributes to the profile, which may be an estimate.

**Ignored and insufficient.** A track is `ignored` only when it cannot be used at all: it falls through to `default` and has neither an artist nor a title to speak of (`Track` accepts blank strings). Every other track is usable, because a dataset always has a centroid. `insufficient_audio_features` is returned only when no Side A track is usable (an empty list in a direct engine call, or tracks that are all ignored). With no vector index, or an empty one, the result is `dataset_unavailable`: there are no candidates and no centroid. The engine never raises.

**Profile counts.** The engine counts the Side A tracks by tier before it checks the vector index, so every result reports them, whatever the `reason` (`SideBResult.counts`: `exact`, `artist`, `genre`, `default`, `ignored`, which add up to the number of Side A tracks). Without a dataset only a track's own `audio_features` count as `exact` and the rest are `ignored`. The API returns them as `profile_match` (see "API Contracts"). When some tracks were estimated, the Side A values a note quotes are profile values that include the estimates, and the notes carry no caveat: the UI explains it. In the client, a track with `audio_features` carries a small "Mood data" pill next to its source badge (visible text "Mood data", accessible text "Has mood data") in search results, Side A and Side B. The pill means catalog data, and estimated tracks get no pill. After a Side B is generated, the Side B panel shows one neutral line that never reads as an error. With every track exact it shows nothing. With estimates it says "Mood profile: 2 tracks from our catalog, 3 estimated from artist/genre info." (tracks that fell to the default are named as "without mood info (not used)"). When every track fell to the default it says "We didn't have mood info for these tracks, so this Side B is a general mix — add a track marked “Mood data” to steer it." Generating is never blocked because tracks lack mood data. The rare `insufficient_audio_features` message reads "We couldn't use these Side A tracks to build a mood profile — try adding a different track."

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
- *Deep Cut Discovery:* search with `k >= limit * 10` (capped at the index size). Exclude artists that appear on Side A (case-insensitive, normalized). Score = distance + `0.15 * obscurity_penalty`. The penalty uses `popularity / 100` when the row has a popularity, and the artist's row frequency otherwise (the artist's row count in the dataset divided by the maximum artist row count). Rank by score ascending. The penalty only nudges the ranking, so a high-popularity row can still be selected. With genres on Side A, the search pool and the quota fill described in "Genres and buckets" apply, with the exclusion, the penalty and the one-per-artist cap kept inside them.
- *Plot Twist:* target = profile with `valence' = 1 - valence`. When `|valence' - valence| < 0.3`, move `valence'` to `valence ± 0.3`, clamped to [0, 1], in the direction away from the profile. Energy, tempo, and danceability stay. Rank by distance to the target. Only candidates whose valence differs from the profile valence by at least 0.3 are eligible (compared with a 1e-9 float tolerance). The filter is never relaxed, so Plot Twist may return fewer than `limit` entries, or none. When the profile valence is exactly 0.5, the flip has no contrast and the target pushes up to 0.8, never down.

**BPM smoothing.** After selecting the top `limit` candidates, reorder them greedily by nearest tempo, starting from the tempo of the last Side A track that contributes to the profile, estimated or not. Half and double tempo count as equivalent: `min(|a-b|, |2a-b|, |a-2b|)`. Ties break by score, then `dataset_id`. Smoothing never changes which candidates were selected.

**Explainability.** Deterministic English templates per intent, with rounded values and lowercase genre names, and no source names or URLs. Notes state only what the engine guarantees: a genre named as shared or related is always one of the candidate's own canonical genres. Deep Cut says it is from an artist not on Side A, plus " (popularity N)" only when the row has a popularity, and never claims the artist is lesser-known. Plot Twist says it flips the mood from valence A to B, which the contrast filter makes true. When the tempo delta from the previous track is 8 BPM or less (half/double included), the note ends with " Smooth transition from X to Y BPM."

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

**Index data.** `VectorIndex` precomputes, once per row, the `dedup_key`, the normalized artist key, the canonical genres and the artist row counts, and once per index the mean features and the genre union of each artist and the dataset centroid, so the engine does not recompute them per request. `DatasetRow` is frozen, and rows are shared across requests by the vector and feature indexes. Frozen is shallow: `tags` is still a list and must not be modified. If building either index fails at startup, the app starts with an empty feature index and no vector index.

**Engine output** (internal, not the public API contract): `SideBResult { intent, entries: SideBCandidate[], reason: str | None, profile: {energy, valence, tempo} | None, counts: ProfileCounts {exact, artist, genre, default, ignored}, last_tempo: float | None, genre_profile: GenreProfile }` and `SideBCandidate { row: DatasetRow, score: float, explainability_note: str, match: GenreMatch | None }`. Task 2.3 maps each candidate to a playable `Track` and wraps it with `explainability_note`. `GenreProfile` holds the Side A genre weights (empty when off). `GenreMatch { bucket: same | related | other | None, genre, side_a_genre, affinity }` is what the notes use: `bucket` is None for Plot Twist, and the whole `match` is None when the profile is empty. Neither is part of the API response.

### Resolution and fitting

`POST /recommend-side-b` turns the engine's dataset candidates into playable tracks that fit the side.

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
  - Drop tracks whose `dedup_key` or `track_id` matches Side A or a track already in Side B.
- Enrich the final tracks' `audio_features` from the feature index.
- Reorder the final selection with BPM smoothing, starting from Side A's last tempo.
- Rebuild every `explainability_note` on the final order, so the transition suffix always refers to the previous track on the tape.

### Discovery picks

**Purpose.** The dataset is a closed list, so the same Side A always gets the same candidates. Discovery asks an external catalog for fresh tracks around the Side A and blends a few random ones into Side B. Repeated generations then vary, and some picks come from outside the dataset. The dataset stays the main candidate source. The engine itself is unchanged and still calls no external source: discovery lives in the assembly step (`app/recommender/discovery.py`, `discovery_pool.py`, `resolve.py`).

**Provider.** `DiscoveryProvider` is the seam, and `DeezerDiscovery` is its only implementation. It uses Deezer's public API with no credentials, through the shared HTTP client and the per-source timeout (1.5–2s): artist search (`find_artist` accepts only an artist whose normalized name equals the requested one), related artists (10), an artist's top tracks (10) and a genre chart (50, by Deezer genre id). Tracks are normalized with the Deezer adapter's parser, so they are ordinary `Track` objects (`dz_` IDs, `via Deezer`), and only playable ones are kept. Deezer's popularity `rank` (higher is more popular) is not part of `Track` and travels next to it. Any error, timeout, error payload or malformed answer gives an empty result, and nothing is raised.

**Pool per intent.** The Side A artists are the distinct first credited artists. Up to `SIDE_B_DISCOVERY_ARTIST_SAMPLE` of them are sampled at random. For each sampled artist that Deezer finds, 1 or 2 related artists are picked at random.

- *Same Vibe:* the top tracks of each found Side A artist, plus the top tracks of its picked related artists.
- *Deep Cut Discovery:* only the top tracks of the picked related artists. Side A artists are excluded, both as related artists and as the artist of a track (normalized artist key, for the full credit and for its first artist).
- *Plot Twist:* the chart of one contrasting genre (see below). A chart track is kept only when its estimated valence passes the same 0.3 contrast filter as dataset candidates.

Tracks that duplicate Side A (by `track_id` or `dedup_key`) are dropped from every pool.

**Contrasting genre (Plot Twist).** A genre is eligible when it has a Deezer chart, and both its prior valence (`GENRE_PRIORS`) and the valence the cascade would estimate for it are at least 0.3 from the profile valence. The second test keeps the choice from a genre whose estimate is squeezed toward the middle and would be filtered out entirely. The winner has the largest prior distance. Genres within 0.05 of it tie, and the RNG picks among them (sorted by name). With no eligible genre the pool is empty.

**Randomness.** Every random choice goes through the `random.Random` that `build_side_b` passes down: artist sampling, related-artist sampling, the contrasting-genre tie, `D`, and the draw of the picks. The global `random` module is never used, and a test patches it to prove it. Production creates a fresh `random.Random(secrets.randbits(64))` per request. Tests inject a seeded one.

**How many picks (`D`).** Let `target` be the number of tracks the dataset candidates alone would put on the side (what the fitting step selects without discovery), and `max_share` the setting `SIDE_B_DISCOVERY_MAX_SHARE`. When the pool is empty or `max_share` is 0, `D = 0`. Otherwise `D` is a uniform random integer in `1..max(1, floor(target * max_share))`. So a non-empty pool always adds at least one pick, even for a small `target`, and with `max_share = 0.3` a `target` of 7 gives `1..2` and 10 gives `1..3`. The share is measured against the dataset-based count, not against the final side.

**Drawing the picks.** Same Vibe and Plot Twist draw uniformly from the pool, without replacement. Deep Cut draws with a weight that favours low-`rank` tracks: `weight = 1 - 0.75 * percentile`, where `percentile` (0 to 1) is the track's position by `rank` among the known ranks of the pool, the lowest `rank` at 0, tied ranks sharing the mean position. The lowest `rank` weighs 1 and the highest 0.25, so every track keeps a chance and the scale of `rank` does not matter. A track with no `rank` counts as the middle (0.5), and a lone known `rank` as 0. A draw is skipped when it duplicates Side A or an earlier pick (by `track_id` or `dedup_key`), or when its artist already has the per-artist cap (2, or 1 for Deep Cut). The result can therefore be shorter than `D`.

**Estimated features and genres.** A discovered track has no dataset row, so each pick gets a stand-in row built with the Side A cascade (`exact`, `artist`, `genre`, `default`). The tempo counts as estimated unless the tier is `exact`. The cascade needs genres, which a catalog track does not carry, so it inherits them from where it was found and receives them as its tags:

- A pick from a Side A artist's own top tracks inherits that artist's genres. These are the union of the genres the Side A cascade gave to the artist's Side A tracks, else the artist's dataset genres.
- A pick from a related artist inherits the related artist's own dataset genres when the dataset has that artist, else the genres of the Side A artist it came from.
- A Plot Twist pick inherits the chart genre.

Only the stand-in row carries these genres and features. The `Track` in the response is not changed: its `audio_features` still come from the dataset enrichment only, so the client's "Mood data" pill stays true to catalog data.

**Blending and fitting order.**

1. The dataset candidates are resolved as described above, while the pool is built at the same time.
2. `target` is computed: the fitting step is run on the resolved candidates alone.
3. `D` is drawn and the picks are selected from the pool.
4. The side is fitted again with the discovery picks reserved first, in the order drawn. Then the dataset candidates go in their own order into the remaining time. The fitting rules are the same for both: no Side A track, no repeated track (`track_id` or `dedup_key`), a track that does not fit is skipped, an exact fit is allowed. A dataset candidate is also skipped when its artist already has a discovery pick and holds the per-artist cap, so a discovery pick never pushes an artist over the cap.
5. The discovery tracks get the same dataset `audio_features` enrichment as the others. Then the BPM smoothing runs over all the picks together, and the notes are built on the final order.

With discovery off, an empty pool, or `D = 0`, step 4 is skipped and the output is exactly what Side B returned before discovery, except for `origin: "catalog"` on each entry.

A failure after the pool is built (picking, fitting or building a discovery note) falls back to the catalog-only output, the same as discovery off, with one WARNING that logs only the error class (`discovery_error=<Class>`). `SIDE_B_DISCOVERY_MAX_SHARE` 0 makes no lookups at all and logs `discovery=disabled`.

**Latency, deadline and request cap.** Discovery runs next to candidate resolution and under the same overall deadline (`SIDE_B_RESOLVE_DEADLINE_SEC`, 8s by default). A pool that is late is cancelled and the response goes on without it, and a pool that fails is empty. Discovery never blocks or fails the response, and a failed lookup is skipped silently. Each lookup is bounded by the per-source timeout. At most 4 lookups run at once (`DISCOVERY_CONCURRENCY`, separate from the 5 of candidate resolution), and one Side B request makes at most 12 catalog requests (`MAX_DISCOVERY_REQUESTS`). The pool plans the requests and the provider enforces the cap, and a failed request counts. A sampled artist costs 3 requests in Same Vibe (find, related, top tracks) and 2 in Deep Cut (find, related), so the number of sampled artists is `min(sample, Side A artists, 12 // cost)`. The requests left go to the top tracks of the related artists, one per artist before any gets a second. With the default sample of 3, Same Vibe has 3 requests left for related artists, and with a sample of 4 or 5 it has none, so Same Vibe then offers only the Side A artists' own tracks. Plot Twist costs 1 request. Measured live (Same Vibe, one Side A track, 4 runs each): 2.68–2.79s with discovery and 2.60–2.76s without, because the lookups overlap the candidate resolution. Discovery and resolution share the Deezer host, so a burst of requests can hit Deezer's quota. Those answers are skipped like any other failure.

**Settings** (`app/config.py`, `backend/.env.example`):

| Variable | Default | Bounds | Meaning |
| --- | --- | --- | --- |
| `SIDE_B_DISCOVERY_ENABLED` | `true` | `true` or `false` | Turns discovery on. When off, no lookup is made. |
| `SIDE_B_DISCOVERY_MAX_SHARE` | `0.3` | 0 to 0.5 | Largest share of the dataset-based count that discovery may add. At 0 no pick is added, though the lookups still run. |
| `SIDE_B_DISCOVERY_ARTIST_SAMPLE` | `3` | 1 to 5 | How many Side A artists are sampled for lookups. |

`SIDE_B_RESOLVE_DEADLINE_SEC` (2–15s, default 8) and `SOURCE_TIMEOUT_SEC` (1.5–2s, default 1.75) also bound discovery.

**Log fields.** The Side B INFO line (see "Logging") ends with `discovery=<enabled|disabled> pool=<n> picked=<D> fitted_discovery=<n> discovery_timed_out=<true|false>`. `pool` is the size of the filtered pool, `picked` is how many picks were drawn, and `fitted_discovery` is how many made it onto the side. `fitted` counts every track on the side, discovery included, while `same`, `related`, `other` and `quota` still count the dataset tracks only. Lookups that fail log one INFO line with the error class only (`discovery: lookup skipped (<ErrorClass>)`). Only counts are logged: no URLs, queries, titles, artists or credentials.

**Notes.** A discovery note always starts with `Fresh pick: `, and names no source and no URL. The artist it names is the Side A artist the pick comes from, never the pick's own artist. `{genre}` is the main genre of the inferred genres, and the parenthesized part is left out when there is none. The transition suffix works as in the other notes, and ends with ` (estimated)` when either tempo is an estimate.

| Intent | Case | Template |
| --- | --- | --- |
| Same Vibe | the Side A artist's own track | `Fresh pick: more from Slipknot, found outside our mood catalog.` |
| Same Vibe | a related artist | `Fresh pick: from an artist related to Slipknot (metal), found outside our mood catalog.` |
| Deep Cut | `rank` below the median of the pool | `Fresh pick: a lesser-heard track from an artist related to Slipknot, found outside our mood catalog.` |
| Deep Cut | any other | `Fresh pick: a track from an artist related to Slipknot, found outside our mood catalog.` |
| Plot Twist | tier `exact` | `Fresh pick: a latin chart track to flip the mood, found outside our mood catalog.` |
| Plot Twist | tier `genre` | `Fresh pick: a latin chart track to flip the mood (mood estimated from genre), found outside our mood catalog.` |
| Plot Twist | tier `artist` or `default` | `Fresh pick: a latin chart track to flip the mood (mood estimated), found outside our mood catalog.` |

**Client.** An entry with `origin: "discovery"` shows a small "Fresh pick" pill next to its source badge (visible text "Fresh pick", accessible text "Fresh pick, found outside the mood catalog", a dashed border so it does not rely on colour). It is independent of the "Mood data" pill, which still depends on `audio_features` alone.

## Logging

- `app/logging_config.py` has `configure_logging(level)`. It attaches one stream handler to the `app` logger, with the format `%(asctime)s %(levelname)s %(name)s: %(message)s`, and sets `propagate=False`. It is idempotent: calling it again, or reloading the module, does not add a second handler.
- uvicorn configures only its own loggers, so before this the INFO lines of the dataset, the vector index and Side B were not printed. The app calls it first in `lifespan`.
- `LOG_LEVEL` (`CRITICAL`, `ERROR`, `WARNING`, `INFO` or `DEBUG`, any case, default `INFO`) sets the level. Any other value fails settings validation at startup.
- Each `POST /recommend-side-b` logs one INFO line with counts only: `side b: intent=<INTENT> side_a=<n> exact=<e> estimated=<s> (artist=<a> genre=<g> default=<d>) ignored=<k> reason=<reason|none> fitted=<f> genres=<g> same=<s> related=<r> other=<o> quota=<q> discovery=<enabled|disabled> pool=<n> picked=<d> fitted_discovery=<n> discovery_timed_out=<t>`. `genres` is the top 3 Side A genres with their weights rounded to 2 decimals (`metal:0.67,rock:0.33`), or `none`. `same`, `related` and `other` count the fitted tracks by bucket, and stay 0 for Plot Twist or when Side A has no genres. `quota` is the fitted `same` picks per assigned Side A genre, most picks first, ties by name (`quota=metal:4,pop:4`), or `none`. When candidates were resolved, the existing line `side b: candidates=<c> resolved=<r> fitted=<f> timed_out=<t>` comes first. Genre names are logged. Titles, artists, URLs and credentials are never logged.

## Local Storage

Covers the saved tapes of FR-05 (Phase 4). Tapes live in the browser's IndexedDB. There is no remote tape storage in the MVP.

### `Mixtape` record (v1)

| Field | Type | Notes |
| --- | --- | --- |
| `schema_version` | `1` | Any other value is rejected. |
| `id` | string | UUID from `crypto.randomUUID()`. |
| `format` | `"C-60"` or `"C-90"` | |
| `side_a` | `{track_id}[]` | At most 100 entries. |
| `side_b` | `{track_id, explainability_note, origin}[]` | At most 100 entries. An empty list means no Side B. `origin` is `catalog` or `discovery`. |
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

- It returns `null` for a value that is not an object, a `schema_version` other than 1, an `id` that is not a UUID, a `format` outside the list, a date that does not parse, a side that is not an array or has more than 100 entries, an entry that is not an object or has an invalid `track_id` (the regex `^(sc|sp|dz|it|jm|au|ds)_[A-Za-z0-9]{1,64}$`), a Side B entry whose note is not a string, and a `design` that fails `parseTapeDesign`.
- A missing `side_b` means no Side B.
- A Side B entry with a missing or unknown `origin` reads as `catalog`, so tapes saved before `origin` existed still load. Because of that, `schema_version` and the IndexedDB version stay at 1 and no migration is needed. The share payload carries `track_id` values only, so `origin` is not shared: a shared tape opens with every Side B entry as `catalog`.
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

- "New tape" resets the tracks, Side B, the design, the format (C-60) and the open `tapeId`, so the next save creates a new record.
- The editor keeps a signature of the last saved or loaded tape (format, both `track_id` lists, Side B notes, serialized design) and compares it with the current one. When they differ, "New tape" asks for confirmation first. A blank tape and a tape just saved or loaded are not dirty. Deleting the open tape makes what is on screen unsaved.
- Side A tracks, order and the format are inputs to Side B. When Side A changes after Side B was generated (or loaded), the panel shows a non-blocking hint: "Side A changed since Side B was generated — regenerate?". Side B is never cleared automatically. The list Side B was generated for is kept in memory only and is not part of the record.
- Loading a saved tape replaces what is on screen, so it asks for confirmation under the same condition: when the signature differs from the last saved or loaded tape.

### Browser preferences

- `localStorage["mixtape:hiss"]` holds one boolean: whether the analog hiss is on, stored as `"1"` (on) or `"0"` (off). It is a preference, not tape data, so it is not part of the `Mixtape` record and is never shared. It holds no user data, and the default is off. If `localStorage` is unavailable, the preference stays off and is not saved.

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
  - Run one batch resolve on tape load. Each resolved track's `playback` carries `resolvedAt`, a timestamp kept in memory only and never persisted or shared. Every per-track resolve sets it too.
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

### Sharing

- **`SharePayloadV1`.** The shape is `{v:1, format, a: track_id[], b?: track_id[], d: TapeDesign, c?: contact}`.
  - `encodeShareUrl` builds the payload (`b` is omitted when Side B is empty, and `d` goes through `serializeTapeDesign`), compresses it with LZ-String `compressToEncodedURIComponent`, and returns `${baseUrl}#s=${encoded}`.
  - The hard cap is 1000 characters of the whole URL. Above it, generation is refused with `{ok: false, reason: "too_large", length}` and nothing is truncated. The UI says what to remove: the contact info, tracks, or label and dedication text. An invalid contact is refused with `reason: "invalid_contact"` and the failing field.
  - The Share panel is not the only place that says so. A size meter shows the same length early, while the tape is being edited (see "Share size meter").
  - `decodeSharePayload(hash)` returns `SharePayloadV1 | null` and never throws. It rejects an `s` value longer than 2000 characters before decompressing, and a decompressed text longer than 20000 characters before `JSON.parse`. It validates `v`, `format`, the ID regex `^(sc|sp|dz|it|jm|au|ds)_[A-Za-z0-9]{1,64}$`, at most 100 IDs per side, `parseTapeDesign`, and the contact. A track ID may appear once on the whole tape: a repeat inside a side or on both sides is rejected. The result is built field by field from own properties, so `__proto__` and `constructor` keys in the input have no effect. A failure shows "This tape can't be opened."
  - Side B explainability notes are not shared.
  - The recipient flow reads `#s=` at start and on `hashchange`, then removes the fragment with `history.replaceState` and never logs it. A valid payload shows a "Shared tape" card (J-Card title, format, counts) with "Open" and "Dismiss". "Open" asks for confirmation when there are unsaved changes, resolves the tracks through `POST /tracks/resolve` (cached metadata fills in tracks the backend does not return, and the rest become unavailable placeholders), and loads the format, design and tracks as a new tape with no `tapeId`. It is not saved until the user presses "Save tape".
- **Contact.** Contact data is optional: `{fn ≤ 60, email? ≤ 100, tel? ≤ 30}` in code points. Each field goes through `sanitizeText`. A contact needs a name, and an email or phone must have a plausible shape (basic checks, not full RFC validation). A value over its limit is rejected, never cut. The recipient sees it as text only, and "Download contact (.vcf)" builds a vCard 4.0 Blob with RFC 6350 escaping of `\`, `,`, `;` and newlines and line folding at 75 octets (never inside a UTF-8 sequence). The sharer UI warns: "Anyone who scans this code or opens the link can read this contact info."
- **Measured size.** All four tapes below are C-90 with 25 + 25 tracks, IDs of 9–10 random digits (`dz_3135556123` style, drawn digit by digit, so they compress about as badly as real ones), every design text at its maximum (30 + 20 + 80 code points, the dedication in 4 lines), and a maximum contact (60 + 100 + 30). The base URL is `https://mixtape.example/` (24 characters). "Before" is the same tape with the earlier limits (40 + 24 + 140).

  | Variant | Before | URL length | Fits in 1000 |
  | --- | --- | --- | --- |
  | Multi-byte (CJK) text, maximum contact | 2153 | 1822 | no |
  | ASCII text, maximum contact | 1402 | 1289 | no |
  | Multi-byte text, no contact | 1636 | 1323 | no |
  | ASCII text, no contact | 1112 | 985 | yes |

  With the default design and no contact, up to 75 tracks split across both sides fit in 1000 characters. Tightening the text limits brings only one of the four worst cases under the cap: ASCII text with no contact. The other three variants (all multi-byte text, and any tape with a maximum contact) are still refused, and the cap stays at 1000 (a product decision). The size meter covers those cases: it warns while the tape is being edited and says what to remove, so the refusal does not come as a surprise in the Share panel. The test `payload.size.test.ts` prints these numbers and asserts which variants fit.
- **Share size meter.**
  - `measureShare(mixtape, contact?, baseUrl) -> {length, limit: 1000, ok, nfcBytes, nfcOk}` (`src/share/measure.ts`) reuses `encodeShareUrl`, so it gives the same length as the Share panel. A contact that is not valid is left out of the measure, because the Share panel asks for a fix first. `nfcBytes` is the URL size in UTF-8 bytes and `nfcOk` is `nfcBytes <= 868`.
  - The meter (`ShareSizeMeter`) sits under the Side A capacity bar, and reads "Shareable link: 742 / 1000". The contact form state lives in `App` (`useContactForm`), so the meter counts the contact typed in the Share panel. The tape is measured 250 ms after the last change (debounce), not on every keystroke.
  - Thresholds: normal below 850 characters (85% of the cap), warning from 850 up to 1000 (the text adds "(nearly full)"), and over above 1000. Over shows "Too big to share — remove the contact info, shorten the labels, or remove tracks". Each state also has an icon, so colour is not the only cue.
  - When the tape is over, it names the biggest contributor with at most three extra measurements: the tape without the contact, and the tape with empty label and dedication text. If removing the contact is enough, it says so. If clearing the label and dedication text is enough, it says so. If both are enough, it names the one that saves more. If only both together are enough, it says that. If neither helps, it says the track list is the biggest part.
  - With Web NFC supported, the meter also shows "NFC tag: fits" or "NFC tag: too big" (868 UTF-8 bytes). A link between 869 and 1000 characters fits in a link and a QR code, but not on an NTAG216 tag.
  - Accessibility: the meter is not a live region. A separate `role="status"` `aria-live="polite"` region speaks only when the state changes (normal, warning, over), never on a change that keeps the state, and not for the first state shown.
  - It is feedback only. It never blocks editing or adding tracks, and the Share panel keeps its refusal.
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

## Open risks

- The 1000-character share cap still refuses three of the four worst-case tapes after the design limits were tightened (see "Measured size" in "Sharing"). A tape with long multi-byte labels, a dedication or a contact has room for far fewer tracks than a bare tape. The size meter warns early, but raising the cap or shortening the payload (for example, omitting the default design fields) is a product decision.
- Sharing, the QR code and Web NFC have only been tested with jsdom and a mocked `NDEFReader`. They need checks on real devices (phone camera, Safari and Chrome on Android, a real NFC tag).
- The SoundCloud adapter has not been checked against the live API. If SoundCloud stream URLs need authenticated access, SoundCloud stays unusable, because the MVP has no backend audio proxy (see "Player and Sharing"). It stays disabled unless credentials are set.
