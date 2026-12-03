import { parseMixtape, type Mixtape } from "../domain/mixtape";
import { parseTrackMeta, toTrackMeta, type TrackMeta } from "../domain/trackMeta";
import type { Track } from "../types/track";
import { TAPES_STORE, TRACK_META_STORE, openMixtapeDB } from "./db";

/** The tape did not pass `parseMixtape`, so it would not load again. Nothing was written. */
export class InvalidTapeError extends Error {
  constructor(message = "This tape can't be saved") {
    super(message);
    this.name = "InvalidTapeError";
  }
}

export interface LoadedTape {
  tape: Mixtape;
  /** Cached metadata for the tracks of the tape. A track without a valid record is absent. */
  tracks: TrackMeta[];
}

export interface TapeList {
  /** Newest first, by `updated_at`. */
  tapes: Mixtape[];
  /** Records that failed `parseMixtape` and were left out. */
  skipped: number;
}

/**
 * Upserts a tape and the metadata of its tracks in one transaction. Only metadata is stored:
 * `playback` is never written. Tracks that are not on the tape are ignored.
 * The first tape ever saved asks the browser for persistent storage, and the answer is ignored.
 */
export async function saveTape(mixtape: Mixtape, tracks: readonly Track[]): Promise<void> {
  const tape = parseMixtape(mixtape);
  if (!tape) throw new InvalidTapeError();

  const wanted = new Set([...tape.side_a, ...tape.side_b].map((entry) => entry.track_id));
  const cachedAt = new Date().toISOString();
  const metas = new Map<string, TrackMeta>();
  for (const track of tracks) {
    if (!wanted.has(track.track_id) || metas.has(track.track_id)) continue;
    const meta = parseTrackMeta(toTrackMeta(track, cachedAt));
    if (meta) metas.set(meta.track_id, meta);
  }

  const db = await openMixtapeDB();
  let firstTape: boolean;
  try {
    const tx = db.transaction([TAPES_STORE, TRACK_META_STORE], "readwrite");
    const tapes = tx.objectStore(TAPES_STORE);
    const meta = tx.objectStore(TRACK_META_STORE);
    firstTape = (await tapes.count()) === 0;
    await Promise.all([
      tapes.put(tape),
      ...[...metas.values()].map((record) => meta.put(record)),
      tx.done,
    ]);
  } finally {
    db.close();
  }

  if (firstTape) requestPersistentStorage();
}

function requestPersistentStorage(): void {
  try {
    void Promise.resolve(navigator.storage?.persist?.()).catch(() => undefined);
  } catch {
    // Best effort: the answer does not matter.
  }
}

/** The tape and the cached metadata it has, or `null` when it is missing or unreadable. */
export async function loadTape(id: string): Promise<LoadedTape | null> {
  const db = await openMixtapeDB();
  try {
    const tx = db.transaction([TAPES_STORE, TRACK_META_STORE], "readonly");
    const tape = parseMixtape(await tx.objectStore(TAPES_STORE).get(id));
    if (!tape) return null;

    const ids = new Set([...tape.side_a, ...tape.side_b].map((entry) => entry.track_id));
    const records = await Promise.all(
      [...ids].map(async (trackId) => parseTrackMeta(await tx.objectStore(TRACK_META_STORE).get(trackId))),
    );
    const tracks = records.filter((meta): meta is TrackMeta => meta !== null);
    return { tape, tracks };
  } finally {
    db.close();
  }
}

/** Cached metadata for the given ids. An id without a valid record is absent. */
export async function loadTrackMetas(ids: readonly string[]): Promise<TrackMeta[]> {
  const db = await openMixtapeDB();
  try {
    const tx = db.transaction(TRACK_META_STORE, "readonly");
    const records = await Promise.all(
      [...new Set(ids)].map(async (trackId) => parseTrackMeta(await tx.store.get(trackId))),
    );
    return records.filter((meta): meta is TrackMeta => meta !== null);
  } finally {
    db.close();
  }
}

/** Saved tapes, newest first. Unreadable records are skipped and counted, never thrown. */
export async function listTapes(): Promise<TapeList> {
  const db = await openMixtapeDB();
  let records: unknown[];
  try {
    records = await db.getAll(TAPES_STORE);
  } finally {
    db.close();
  }

  const tapes: Mixtape[] = [];
  let skipped = 0;
  for (const record of records) {
    const tape = parseMixtape(record);
    if (tape) tapes.push(tape);
    else skipped += 1;
  }
  // Array.prototype.sort is stable, so equal timestamps keep their store order.
  tapes.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  return { tapes, skipped };
}

/** Deletes one tape. Cached track metadata stays, since other tapes may use it. */
export async function deleteTape(id: string): Promise<void> {
  const db = await openMixtapeDB();
  try {
    await db.delete(TAPES_STORE, id);
  } finally {
    db.close();
  }
}
