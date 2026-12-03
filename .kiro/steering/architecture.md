---
inclusion: always
---

# Architecture and Aggregation Rules — Mixtape Resurrection

## General Principles

- Keep an **Offline-First** approach in the PWA frontend (IndexedDB + LZ-String compression for sharing lightweight payloads when applicable).
- Use **FastAPI (Python)** for the REST API and Side B recommendation engine, and **React / Next.js (or Vite + React) + Tailwind CSS** for the retro-tactile interface.

## Multi-Source Aggregator and Graceful Degradation

- Run queries in parallel with a short *timeout* of **1.5s to 2s** per source.
- Source priority: SoundCloud (primary), Spotify (optional/quota + base dataset), Deezer and iTunes Search API, Jamendo and Audius, and local dataset (CSV/Parquet/JSON in S3).
- On errors (`401`, `403`, `429`), *timeouts*, or missing valid stream/preview, skip the source silently without showing errors to the user or blocking the flow.
- Always include `source_badge` (e.g., `via SoundCloud`, `via Deezer`, `via Dataset`) on every normalized track.

## Base Track Contract (`Track`)

- Every track must normalize to `track_id`, `source`, `source_badge`, `title`, `artist`, `album_art_url`, `duration_sec`, `playback` (`type` and `url`), `tags`, and `audio_features` (`energy`, `valence`, `tempo`).
