# Implementation Tasks — MVP Mixtape Resurrection

## Phase 1: Foundations, Aggregator, and Side A

- [ ] Set up the base project structure (PWA Frontend + FastAPI Backend).
- [ ] Implement the normalized `Track` model and the parallel aggregator with a short *timeout* (1.5s–2s), silent error hiding, and `source_badge`.
- [ ] Build the song search UI, per-side capacity tracking (C-60 / C-90), and *Drag & Drop* reordering on Side A.

## Phase 2: ML Engine — Side B

- [ ] Prepare the local audio features dataset (`tempo`, `energy`, `valence`, `danceability`, `tags`) and vector index (FAISS / ChromaDB).
- [ ] Implement similarity/KNN strategies for *Same Vibe*, *Deep Cut Discovery*, and *Plot Twist*, along with BPM transition smoothing and explainability notes.
- [ ] Expose the `POST /recommend-side-b` endpoint and connect it to multi-source resolution.

## Phase 3: Physical Cassette Customization

- [ ] Build the shell selector (*Clear plastic 90s*, *Matte black*, *Bone white*, *Neon Edition*, *Gold Edition*).
- [ ] Implement the *J-Card* and center label editor (Sharpie marker, typewriter, or pencil typography) and back-case dedication.

## Phase 4: Retro Player, Sharing, and Persistence

- [ ] Implement the player with Web Audio API (mechanical clicks, optional *hiss*, visual equalizer), A/B flip animation, and spinning reels.
- [ ] Add persistence with PostgreSQL/Supabase + IndexedDB and sharing via QR / LZ-String payload / Web NFC.