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
- Side B is live-first: tracks found through external catalog lookups (Deezer related artists, top tracks and charts; Audius trending; iTunes artist search with a credit check) are the primary source, marked `origin: "live"` on the Side B entry. The local dataset enriches `audio_features`, is the base for estimating the mood of live tracks, and is the catalog fallback (`origin: "catalog"`) when live tracks cover too little of the side or live fails. Live lookups follow the same per-source timeout and silent-skip rules, share a TTL/LRU cache with a per-request request cap, and every Side B track is playable with a `source_badge`.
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
