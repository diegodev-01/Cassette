---
inclusion: always
---

# Reglas de Arquitectura y Agregación — Mixtape Resurrection

## Principios Generales

- Mantén el enfoque **Offline-First** en el frontend PWA (IndexedDB + compresión LZ-String para compartir payloads ligeros cuando aplique).
- Usa **FastAPI (Python)** para la API REST y el motor de recomendación Side B, y **React / Next.js (o Vite + React) + Tailwind CSS** para la interfaz retro-táctil.

## Agregador Multi-Fuente y Degradación Elegante

- Ejecuta consultas en paralelo con *timeout* corto de **1.5s a 2s** por fuente.
- Prioridad de fuentes: SoundCloud (principal), Spotify (opcional/cuota + dataset base), Deezer e iTunes Search API, Jamendo y Audius, y dataset local (CSV/Parquet/JSON en S3).
- Ante errores (`401`, `403`, `429`), *timeouts* o falta de stream/preview válido, omite la fuente silenciosamente sin mostrar errores al usuario ni bloquear el flujo.
- Incluye siempre `source_badge` (ej. `via SoundCloud`, `via Deezer`, `via Dataset`) en cada pista normalizada.

## Contrato Base de Pista (`Track`)

- Toda pista debe normalizarse con `track_id`, `source`, `source_badge`, `title`, `artist`, `album_art_url`, `duration_sec`, `playback` (`type` y `url`), `tags` y `audio_features` (`energy`, `valence`, `tempo`).
