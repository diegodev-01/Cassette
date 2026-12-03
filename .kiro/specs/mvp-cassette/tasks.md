# Implementation Tasks — MVP Mixtape Resurrection

## Phase 1: Foundations, Aggregator, and Side A

- [x] 1.1 (NFR-01, NFR-03) Set up the base project structure: FastAPI backend in `backend/` and a Vite + React + TypeScript + Tailwind CSS PWA frontend in `frontend/`. Include a web app manifest and Service Worker shell, plus environment-based configuration for source credentials (Spotify optional, S3 dataset). No secrets in code. Stack decision: Vite + React, one of the options allowed by `architecture.md`.
- [x] 1.2 (FR-02, NFR-02, NFR-03) Implement the normalized `Track` model (architecture.md "Base Track Contract"; `audio_features` nullable until Phase 2) with a contract test, and the parallel aggregator behind `GET /search`. Use a per-source timeout from settings (1.5s–2s), and skip a source silently on 401/403/429, timeout, network or parse errors. Discard tracks that are `external_only` or lack a playable stream/preview URL. Set `source_badge` on every track, and deduplicate by source priority. Phase 1 adapters: Deezer, iTunes, Audius (keyless), plus SoundCloud and Jamendo, which are enabled only when credentials are configured. Spotify and S3 dataset loading follow in Phase 2 tasks 2.1b and 2.1c.
- [x] 1.3 (FR-01, FR-02) Build the song search UI over the aggregator, with each result showing its `source_badge`. Add tape-format selection (C-60 = 30 min/side, C-90 = 45 min/side) and a per-side capacity bar computed from the full `duration_sec`, not the preview length. Reject tracks that exceed the remaining side capacity. Add *Drag & Drop* reordering on Side A.

## Phase 2: ML Engine — Side B

- [x] 2.1a (FR-03) Local audio-features dataset loader (CSV/JSON, canonical schema: track_id (alias dataset_id), artist, title, energy, valence, tempo, danceability, tags, duration_sec) and post-merge enrichment of Track.audio_features in GET /search, matched by normalized (artist, title); ambiguous or missing matches leave null.
- [ ] 2.1b (optional) S3 dataset loading behind configuration (boto3; pyarrow only if Parquet is enabled). Local DATASET_PATH (CSV/JSON) is the MVP default.
- [ ] 2.1c (post-MVP) Spotify adapter — deferred: API restrictions for new apps and developer-terms limits on ML use.
- [x] 2.2 (FR-03) Implement similarity/KNN strategies for *Same Vibe*, *Deep Cut Discovery*, and *Plot Twist* over the in-process FAISS index, along with BPM transition smoothing and explainability notes, as specified in design.md "Side B Engine". Backend engine module only; the endpoint is 2.3.
- [x] 2.3 (FR-03) Expose `POST /recommend-side-b` as specified in design.md "API Contracts" and "Side B Engine > Resolution and fitting": over-fetch candidates, resolve them through the aggregator with bounded concurrency and an overall deadline, fit them to `max_side_sec`, enrich `audio_features`, apply BPM smoothing, and rebuild each `explainability_note` on the final order. Return `{side_b_tracks: [{track, explainability_note}], reason}`, with `reason` set only when the list is empty.

## Phase 3: Physical Cassette Customization

- [x] 3.1 (FR-04) Versioned TapeDesign model, sanitization, parseTapeDesign, designReducer (see design.md "Tape Design Model").
- [x] 3.2 (FR-04) Shell selector (Clear plastic 90s, Matte black, Bone white, Neon Edition, Gold Edition) with cassette preview.
- [x] 3.3 (FR-04) J-Card and center sticker editors with marker / typewriter / pencil typography and fixed ink palette; self-hosted fonts precached offline.
- [x] 3.4 (FR-04) Back-case dedication editor (≤140 code points, ≤4 lines).

## Phase 4: Retro Player, Sharing, and Persistence

- [x] 4.1 (FR-02, FR-05, NFR-02) `POST /tracks/resolve` with per-source lookup by ID, bounded concurrency, deadline, enrichment.
- [ ] 4.2 (FR-05, NFR-01) Mixtape model and IndexedDB store (tapes + track metadata, never playback URLs); explicit save, load, list.
- [ ] 4.3 (FR-03) Side B UI wired to `POST /recommend-side-b` (intent selector, reasons, per-track notes).
- [ ] 4.4 (FR-05) Player core (Play/Pause/Rewind/Fast-Forward, track advance, fresh-URL resolve at load and per-track at play, re-resolve once on error).
- [ ] 4.5 (FR-05) Web Audio effects: locally generated mechanical clicks, optional analog hiss, fast-forward tape sound; visual EQ.
- [ ] 4.6 (FR-05) Reel animation tied to playhead, A/B flip, reduced-motion support.
- [ ] 4.7 (FR-05) `SharePayloadV1` encode/decode in the URL fragment with recipient load.
- [ ] 4.8 (FR-05) QR code rendering with payload size cap.
- [ ] 4.9 (FR-05) Web NFC tag write (feature-detected; hidden when unsupported).

## Change log

- Phase 1 tasks now cite requirement IDs (FR/NFR). 1.1 adds the PWA manifest and Service Worker shell, plus env-based credentials (PLANNING.es.md "PWA y Offline-First"). 1.3 adds the `source_badge` display (PLANNING.es.md "Insignia de origen"), format selection, full-duration capacity, and the over-capacity rejection rule (class-diagram `TapeSide.canAddTrack`). 1.2 records two open decisions: nullable `audio_features` (the class diagram says 0..1, PLANNING and steering say required) and `external_only` handling.
- Decisions D1–D7 and the 1.2 contract alignment were applied. 1.1 is checked: the skeleton was verified with backend pytest (12 passed), frontend `npm run build`, and Vitest. 1.2 is rewritten with the resolved decisions, and Phase 2 tasks are numbered 2.1–2.3.
- D1: `audio_features` is nullable until Phase 2 dataset enrichment (steering, design.md, class-diagram note, PLANNING Track JSON). This resolves the first open decision in the 1.2 entry above.
- D2: only playable tracks are kept. The aggregator discards `external_only` tracks and tracks without a valid stream/preview URL (steering, FR-02, design.md, class-diagram note, PLANNING Track JSON). This resolves the second open decision in the 1.2 entry above.
- D3: *No Track Skipping* and *Tape Wear* are post-MVP backlog (flow-diagram and class-diagram `TapeDesign` marked post-MVP). PLANNING already lists them in the backlog.
- D4: full retro-deck playback, animations, and flip stay in Phase 4. Phase 4 tasks are unchanged. PLANNING roadmap step 1 notes that Phase 1 only builds the tape builder.
- D5: the share payload holds `track_id` values plus the visual config. The client resolves IDs from IndexedDB first, then through `POST /tracks/resolve` (FR-05, design.md, containers and flow diagrams, PLANNING "Compartir"/"Sharing"). The containers diagram no longer implies the `.vcf` is local-only. New Phase 4 task added.
- D6: Side B is optional (FR-03, FR-05, acceptance criteria, design.md, PLANNING intro).
- D7: sequence diagram queries `DS` and runs `EXT`, `SP`, and `DS` in a `par` block, and `max_minutes` is renamed `max_side_sec`. Fixed the `@enduml` typo in the containers diagram, added `via iTunes` to the badge list in PLANNING.es.md and PLANNING.md, and closed the Track JSON code fence in PLANNING.md.
- 1.2 contract alignment: `source` display values and `source_badge = "via " + source`, lowercase `playback.type`, `track_id` as `<source_slug>:<native_id>` (superseded by the entry below), `danceability` dataset-only, `explainability_note` on the Side B entry (steering, design.md, class diagram). `GET /search` added to design.md with dedup by normalized (artist, title) and source priority.
- track_id format aligned to PLANNING.es.md (`<prefix>_<native_id>`, e.g. `sc_9847123`); containers diagram lists GET /search.
- 1.2 implemented: Track model, parallel aggregator (Deezer, iTunes, Audius; SoundCloud/Jamendo credential-gated), GET /search.
- 1.3 implemented: search UI with source badges, C-60/C-90 selection with Side A capacity and rejection reasons, dnd-kit reordering (keyboard accessible).
- Side A duplicate rule: reject the same `track_id`; cross-source duplicates are deduplicated by GET /search.
- 2.1 split into 2.1a (done), 2.1b and 2.1c. The dataset is an enrichment and Side B candidate source, not a search adapter: dataset rows have no playable URL.
- `is_playable` is now strict (stream/preview only, as the spec requires).
- `danceability` lives in `DatasetRow` only.
- Dataset role: the local dataset is used for `audio_features` enrichment and Side B candidate discovery, not as a search source (no playable URL). Side B works offline against it, and playback requires resolving each candidate to an external playable source (steering, FR-02, PLANNING, sequence diagram).
- Spotify is out of the MVP: 2.1c is marked post-MVP, and the MVP dataset does not use Spotify-derived data for training (steering, FR-02, design.md, PLANNING, sequence diagram). `SOURCE_PRIORITY` and the `Source` enum are unchanged.
- Dataset and index: 2.1b is optional (S3 behind configuration, local `DATASET_PATH` is the default). design.md records the canonical columns (`track_id`, `artist`, `title`, `tags`, `energy`, `valence`, `tempo`, `danceability`, optional `duration_sec` and `popularity`) and an in-process FAISS index.
- Phase 4 playback: a shared tape always resolves fresh `playback` URLs through `POST /tracks/resolve` while online. IndexedDB caches metadata only, and offline playback uses only audio cached by the Service Worker (FR-05, design.md, Phase 4 sharing task).
- Commit convention recorded in `.kiro/steering/git-conventions.md`.
- Side B engine rules (vector, intents, BPM smoothing, explainability, output contract) recorded in design.md "Side B Engine"; task 2.2 references it.
- 2.2 implemented: FAISS-backed Side B engine (Same Vibe, Deep Cut Discovery, Plot Twist), BPM smoothing, explainability notes; endpoint follows in 2.3.
- Spotify post-MVP and dataset-not-a-search-source alignment: PLANNING.es.md and PLANNING.md badge list marks `via Spotify` post-MVP and `via Dataset` as unused in search; containers diagram labels the Spotify container and relation "(post-MVP)"; class-diagram `SourceName` note added; Sharing sections state that online loads always resolve fresh playback URLs via `POST /tracks/resolve`; task 2.1a canonical column is now `track_id (alias dataset_id)`.
- Side B review fixes: Deep Cut note no longer claims "lesser-known"; Plot Twist keeps only candidates with valence contrast of at least 0.3 and may return fewer than `limit`; `DatasetRow` is frozen; `VectorIndex` precomputes dedup and artist keys; index build failures at startup fall back to empty indexes. Rules recorded in design.md "Side B Engine".
- Side B similarity is L2 (Euclidean) distance, not cosine: L2 keeps the level of each feature, while cosine treats calm and intense tracks with the same proportions as identical (PLANNING.es.md and PLANNING.md, matching the FAISS `IndexFlatL2` engine).
- 2.3 contract: `POST /recommend-side-b` request/response, `reason` values (`insufficient_audio_features`, `dataset_unavailable`, `no_playable_matches`) and the "Resolution and fitting" rules (over-fetch, bounded-concurrency resolution with an 8s deadline, strict `dedup_key` match, capacity fitting, final BPM order, per-track notes) recorded in design.md; sequence diagram updated, class-diagram `generateSideB` takes `max_side_sec`.
- 2.3 implemented: POST /recommend-side-b with bounded-concurrency resolution, 8s deadline, capacity fitting, per-track notes.
- `reason` value `no_candidates` added to `POST /recommend-side-b` (engine returned no candidates for the intent, e.g. Plot Twist without a 0.3 valence contrast); `no_playable_matches` now means candidates existed but none resolved and fit. design.md API Contracts and sequence diagram updated.
- Phase 3 split into 3.1–3.4 and tied to FR-04. design.md gains "Tape Design Model": the versioned `TapeDesign` object (`schema_version: 1`, `shell`, `j_card`, `center_sticker`, `dedication`) is the share payload's visual config, with sanitization, never-throwing `parseTapeDesign`, React-text-only rendering, self-hosted offline fonts, and WCAG 4.5:1 ink contrast. The class diagram's `TapeDesign` is aligned to it.
- Phase 3 tasks reconcile the UI wording with FR-04: the typography option is labelled "Marker" (FR-04 and PLANNING say "Sharpie marker") to avoid a brand name in the UI.
- Phase 3 implemented (3.1–3.4): versioned `TapeDesign` with sanitization, `parseTapeDesign` and `designReducer`; shell selector with a static cassette preview; J-Card and center sticker editors with self-hosted woff2 fonts precached by the Service Worker and a WCAG 4.5:1 ink contrast test; back-case dedication editor (≤140 code points, ≤4 lines). Design state is not persisted or shared yet: serialization into the share payload is Phase 4.
- Terminology: the share payload's visual config is now called "design" (`TapeDesign`, see design.md "Tape Design Model") in design.md Key Data Flow and requirements.md FR-05, replacing "theme or design".
- Roadmap: PLANNING.md and PLANNING.es.md section 5 move data persistence from step 3 to step 4 (IndexedDB), matching Phase 4 of this file.
- `.vcf` contact data is optional ("when applicable"): PLANNING.md and PLANNING.es.md intro now match FR-05.
- MVP storage scope: tapes live in IndexedDB and are shared through LZ-String payloads plus `POST /tracks/resolve`. Remote tape CRUD on PostgreSQL/Supabase is post-MVP (design.md, Phase 4 persistence task, containers diagram labelled "(post-MVP)").
- Phase 4 split into 4.1–4.9, each tied to its FR IDs. The old bullets are replaced; their content is kept in the new tasks and in design.md "Player and Sharing".
- Player decisions (design.md "Player and Sharing"): audio loads with `crossOrigin="anonymous"` and enters Web Audio only after `canplay`; on error it reloads without CORS and plays without effects. Clicks, hiss and FF sound are generated locally and work for every source, while the visual EQ reads the music only in CORS mode. There is no backend audio proxy.
- Preview tracks are labelled "30s preview", and reels and counters use the playable length.
- URL freshness: one batch resolve on tape load, one per-track resolve at play start, and one re-resolve with seek-back on a playback error. A track that still fails is skipped with a notice.
- Offline decision: the MVP caches no audio. Offline, the app shows saved tapes and metadata, and playback is disabled with a message. This supersedes the earlier entry "Phase 4 playback" and the design.md statements that offline playback uses audio cached by the Service Worker.
- AudioContext is created or resumed only inside the Play gesture. Reel angle comes from `currentTime` via `requestAnimationFrame` and refs. With `prefers-reduced-motion`, reels do not spin and progress shows as a bar. Flip is disabled ("No Side B") without Side B. Rewind and fast-forward are hold-to-scrub within a track, and previous/next across tracks are allowed because No Track Skipping is post-MVP.
- Sharing decisions: `SharePayloadV1` is `{v:1, format, a, b?, d, c?}` compressed with LZ-String `compressToEncodedURIComponent` in the URL fragment `#s=`. Generation is refused above 1000 encoded characters (nothing is truncated). Parsing rejects fragments over 2000 characters, validates `v`, `format`, the ID regex, at most 100 IDs per side and `parseTapeDesign`, never throws, and shows "This tape can't be opened." on failure. Side B notes are not shared. Contact data is optional and the UI warns that anyone who scans the code can read it. QR has no in-app scanner (the phone camera opens the URL). Web NFC writes a URL record from a user gesture, is feature-detected (`"NDEFReader" in window && isSecureContext`) and hidden when unsupported. It does not do phone-to-phone transfer.
- `POST /tracks/resolve` contract: 1–100 `track_ids` matching `^(sc|sp|dz|it|jm|au|ds)_[A-Za-z0-9]{1,64}$` (422 otherwise), duplicates removed keeping order, response in request order, and `sp_`, `ds_`, not-found, unplayable and timeout IDs omitted silently. The client chunks requests at 50.
- Diagrams: class-diagram `Mixtape` to `TapeSide` is now `"1..2"` (Side B optional) and `no_track_skipping`/`tape_wear_level` moved out of `TapeDesign` fields into the post-MVP note. Flow-diagram labels the PostgreSQL/Supabase save "(post-MVP)" and shows IndexedDB as MVP storage.
- 4.1 implemented: `POST /tracks/resolve` with a `LookupAdapter` protocol (Deezer, iTunes and Audius checked live; Jamendo and SoundCloud unverified and credential-gated), at most 5 concurrent lookups under the per-source timeout, an overall deadline of 8s (`TRACKS_RESOLVE_DEADLINE_SEC`, 2–15s), playability and returned-ID checks, and dataset enrichment. The deadline wait is shared with Side B resolution.
- Remaining backend tape storage removed from the MVP flow: design.md Key Data Flow step 3 saves to IndexedDB only (remote storage is post-MVP), and the flow-diagram branch "Consulta Backend por ID de cinta" is labelled "(post-MVP)".