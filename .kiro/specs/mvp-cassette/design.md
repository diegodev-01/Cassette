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
   - Endpoints for tape management, `GET /search`, `POST /tracks/resolve`, and `POST /recommend-side-b`.
   - Parallel aggregator with a 1.5s–2s *timeout*, silent failure hiding, and mapping to the `Track` model. It keeps only playable tracks: it discards `external_only` tracks and tracks without a valid stream/preview URL.
3. **ML Engine and Persistence:**
   - Side A profile extraction against the local dataset (S3), vector search (FAISS / ChromaDB), and BPM transition ordering.
   - Relational persistence in PostgreSQL / Supabase and local fallback in IndexedDB.

## Key Data Flow

1. The user builds **Side A** within the minute limit of the selected tape format.
2. Optionally, when **Side B** is requested, FastAPI extracts acoustic features and tags from Side A, computes similarity/KNN, orders tracks by BPM, and resolves candidates in parallel until playable versions with `source_badge` are obtained.
3. The tape is saved to backend/IndexedDB, and a share link/QR (with optional LZ-String payload) or Web NFC exchange is generated. The LZ-String payload holds compact track references (`track_id` values) plus the visual config (theme or design), not full track data. When the tape has `.vcf` contact data, it travels in the QR payload (FR-05).
4. On load, the recipient's client resolves the `track_id` values from local IndexedDB first. If that fails, it calls `POST /tracks/resolve`. Side B is loaded and playable only when the tape has one.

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

## API Contracts

- `GET /search?q=<query>&limit=<n>` returns `{tracks: Track[]}` from the aggregator. Results are deduplicated by normalized (artist, title), keeping the result from the higher-priority source. Priority: SoundCloud > Spotify > Deezer > iTunes > Jamendo > Audius > Dataset.
- `POST /tracks/resolve` takes `{track_ids: string[]}` and returns `{tracks: Track[]}`. Unresolvable IDs are omitted silently. The client calls it only when IDs from a shared payload cannot be resolved from local IndexedDB.
- `POST /tracks/resolve` re-fetches fresh `playback` URLs from the sources. Preview URLs from some sources (Deezer, for example) are signed and short-lived, so shared payloads must never rely on stored URLs.

## Open risks

- The SoundCloud adapter has not been checked against the live API. If SoundCloud stream URLs need authenticated access, a backend stream proxy would be needed. That design decision is still pending. Until then, SoundCloud stays disabled unless credentials are set.
