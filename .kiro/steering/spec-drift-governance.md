---
inclusion: always
---

# Spec, Steering, Planning, and Diagram Governance

## Sources of Truth and Mandatory Comparison

- Before analyzing, designing, or implementing a task, compare `.kiro/specs/**` and `.kiro/steering/**` against `PLANNING.es.md` and the project's PlantUML diagrams.
- Look for **drift** (misalignment): differing endpoints or models (`Track`, `source_badge`), differing timeouts (`1.5s–2s`), tape formats (`C-60`/`C-90`), Side B modes, playback rules, or QR/NFC/LZ-String flows that diverge across code, specs, diagrams, and planning.

## Authority to Modify Specs and Steering

- **`analyzer`:** Has authority to **detect** discrepancies and **draft concrete change proposals** for `requirements.md`, `design.md`, `tasks.md`, or files in `.kiro/steering/`, explaining what changes in `PLANNING.es.md` or the diagrams and why. Must not modify application code.
- **`orchestrator`:** Has authority to **update** `.kiro/specs/**` and `.kiro/steering/**` when the change aligns with `PLANNING.es.md` and the diagrams (or when approved by the user after spotting a gap in planning/diagrams), keeping a clear trace of what was adjusted.
- **`implementer`:** Works from the active specs and steering. If it discovers during implementation that a spec or steering file contradicts the planning/diagrams or a real technical constraint, it must **report it to `orchestrator`** instead of inventing a parallel rule.
