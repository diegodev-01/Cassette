# Technical Design — MVP Mixtape Resurrection

## Objective

Define the technical architecture for creating digital tapes with a hand-curated **Side A** and an ML-generated **Side B**, customizing cassette aesthetics, playing them with tactile effects, and sharing them via QR, compressed URL, or Web NFC.

## Components and Responsibilities

1. **PWA Frontend:**
   - Song search (Deezer/iTunes and aggregator), per-side capacity bar by tape format (C-60 = 30 min/side; C-90 = 45 min/side), and *Drag & Drop* reordering on Side A.
   - Side B intent selector (*Same Vibe*, *Deep Cut Discovery*, *Plot Twist*) and per-track explainability display.
   - Shell, label (*J-Card* and center sticker), and back-case dedication customizer.
   - Player built with Web Audio API (mechanical clicks, optional *hiss*, visual equalizer), A/B flip and spinning reel animations, and QR / LZ-String / Web NFC support.
2. **FastAPI Backend:**
   - Endpoints for tape management and `POST /recommend-side-b`.
   - Parallel aggregator with a 1.5s–2s *timeout*, silent failure hiding, and mapping to the `Track` model.
3. **ML Engine and Persistence:**
   - Side A profile extraction against the local dataset (S3), vector search (FAISS / ChromaDB), and BPM transition ordering.
   - Relational persistence in PostgreSQL / Supabase and local fallback in IndexedDB.

## Key Data Flow

1. The user builds **Side A** within the minute limit of the selected tape format.
2. When **Side B** is requested, FastAPI extracts acoustic features and tags from Side A, computes similarity/KNN, orders tracks by BPM, and resolves candidates in parallel until playable versions with `source_badge` are obtained.
3. The tape is saved to backend/IndexedDB, and a share link/QR (with optional LZ-String payload) or Web NFC exchange is generated.
