# Requirements — MVP Cassette

## 1. Purpose and Scope

Define the functional and non-functional requirements for the Minimum Viable Product (**MVP**) of **Cassette**, enabling users to create digital tapes with a hand-curated **Side A**, an optional Machine Learning-generated **Side B**, customizable cassette aesthetics, tactile PWA playback, and sharing via QR, compressed URL, or Web NFC.

## 2. Functional Requirements

### FR-01: Side A Creation and Tape Limits

- Users must be able to search for songs and add them to **Side A**.
- The system must support tape formats with a per-side time limit (for example, **C-60** = 30 min per side; **C-90** = 45 min per side) and display the remaining tape capacity.
- Users must be able to reorder tracks on **Side A** via *Drag & Drop*.

### FR-02: Multi-Source Aggregator and Normalized Model (`Track`)

- The system must query sources in parallel with a short *timeout* of **1.5s to 2s** per source (SoundCloud, Deezer, iTunes Search API, Jamendo, and Audius). Spotify is post-MVP. The local dataset is not a search source: it enriches `audio_features` and supplies Side B candidates.
- If a source fails (`401`, `403`, `429`) or exceeds the *timeout*, the system must skip it silently without showing blocking errors or slowing down the response.
- The aggregator keeps only playable tracks: it discards tracks whose `playback.type` is `external_only` and tracks without a valid stream or preview URL.
- Each track must normalize to the `Track` model and include a visible `source_badge` (for example: `via SoundCloud`, `via Deezer`, `via iTunes`).

### FR-03: Side B Generation with Machine Learning

- **Side B** is optional: a tape may contain only **Side A**.
- Users must be able to generate **Side B** from **Side A** by choosing an intent: **Same Vibe**, **Deep Cut Discovery**, or **Plot Twist**.
- The recommendation engine must extract the acoustic profile and tags from **Side A**, compute vector similarity/KNN against the base dataset, and order tracks by smoothing BPM transitions.
- **Side B** is live-first: its tracks are mainly found through external catalog lookups around **Side A**, and the mood dataset tops up what they cannot fill. Each entry is marked `live` or `catalog` (`origin`).
- Users can restrict **Side B** to a pool of languages (or leave it on "Any language"): generation, regeneration and replacement prefer that pool and fall back to other languages only when the side would otherwise stay short, and each Side B track reports its detected language.
- Users can **Regenerate** Side B for fresh tracks that exclude the ones already shown in the session, and **replace a single track** with another that fits the same intent and the remaining time.
- Users can **play a recommended track directly** from the Side B list.
- **Side B** must work for any **Side A**. When a track is not in the base dataset, its features are estimated from data the backend already has (the artist's other tracks, then genre and mood tags, then the dataset average), with no extra network calls.
- Each track on **Side B** must include a brief explainability note justifying its selection relative to **Side A**.

### FR-04: Physical Cassette Customization

- Users must be able to choose the shell style (e.g., *Clear plastic 90s*, *Matte black*, *Bone white*, *Neon Edition*, *Gold Edition*) and a label template (*Classic lined*, *Minimal*, *Retro stripe*, *Typewriter card*).
- Users must be able to edit labels (*J-Card*, center sticker and spine) using marker, typewriter, pencil, or printed typography styles, write a short note for each side (A and B), and write a back-case dedication.
- The customization is edited in a Studio with a live preview on the cassette: changes show as they are made, with no apply step.

### FR-05: Retro-Tactile Player and Sharing

- Recipients must see the animation of opening the case, pulling out the tape, and inserting it into the deck, with *Play*, *Pause*, *Rewind*, *Fast Forward*, and *Flip Side (A/B)* controls (flip applies when Side B is present).
- The player must integrate the Web Audio API (mechanical clicks, optional analog *hiss*, and visual equalizer) and synchronized reel-spinning animations.
- Tapes must be shareable via link, QR code (including optional LZ-String compressed payload and `.vcf` contact data when applicable), or **Web NFC** exchange on supported devices.
- The LZ-String payload holds compact track references (`track_id` values) plus the visual config (design (`TapeDesign`, see design.md "Tape Design Model")), not full track data. On load, the client first resolves the IDs from local IndexedDB. If that fails, it calls the backend lookup endpoint (`POST /tracks/resolve`). IDs that cannot be resolved are omitted silently. When a shared tape is loaded or played, the client always resolves fresh `playback` URLs through `POST /tracks/resolve` while online. IndexedDB caches metadata only, and offline playback uses only audio already cached by the Service Worker.

## 3. Non-Functional Requirements

### NFR-01: Offline-First and Resilience

- The PWA must use Service Workers and IndexedDB to keep created or received tapes and allow opening metadata and compressed payloads (LZ-String) even under poor connectivity.

### NFR-02: Latency and Graceful Degradation

- Multi-source searches and resolutions must not hang due to slow or failing sources thanks to the 1.5s–2s *timeout* and silent error hiding.

### NFR-03: Contract Consistency

- The frontend, FastAPI backend, and ML engine must follow the `Track` schema, `.kiro/steering/` rules, and alignment with `PLANNING.es.md` and the PlantUML diagrams.

### NFR-04: Privacy and Abuse Protection

- Anonymous usage telemetry is opt-out and contains no personal data: no IP, user agent, title, URL or contact data. It respects Global Privacy Control and Do Not Track, and never delays or breaks a response.
- Per-IP rate limiting protects the public API and answers `429` with `Retry-After`. No raw IP is stored or logged.

### NFR-05: Deployment

- The backend is deployable to Render from `render.yaml`, with a dependency-free health check (`GET /health`) and configuration read only from environment variables, with no secrets in git.

## 4. MVP Acceptance Criteria

- A user creates a **Side A** within the selected tape format's minute limit and reorders its tracks.
- Clicking *"Generate Side B"* with a selected intent returns a track list with `source_badge`, smoothed transitions, and an explainability note.
- The user customizes the shell, label template, labels, side notes, and dedication, generates the link/QR/NFC share payload, and the recipient loads and plays Side A and Side B (when present) in the retro player.
