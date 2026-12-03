import { useCallback, useEffect, useRef, useState, type Dispatch } from "react";
import { resolveTracks } from "../api/resolve";
import { DEFAULT_TAPE_DESIGN, type TapeDesign } from "../domain/design";
import type { Mixtape } from "../domain/mixtape";
import { isPlaceholder, placeholderTrack, trackFromMeta } from "../domain/trackMeta";
import { buildMixtape } from "../state/buildMixtape";
import type { DesignAction } from "../state/designReducer";
import { initialTapeState, type TapeAction, type TapeState } from "../state/tapeReducer";
import { mixtapeSignature, stateSignature } from "../state/tapeSignature";
import { InvalidTapeError, deleteTape, listTapes, loadTape, saveTape } from "../storage/tapes";
import type { Track } from "../types/track";

interface UseTapeLibraryOptions {
  tape: TapeState;
  design: TapeDesign;
  dispatch: Dispatch<TapeAction>;
  designDispatch: Dispatch<DesignAction>;
}

export interface TapeLibrary {
  tapes: Mixtape[];
  /** Stored records that could not be read and are left out of `tapes`. */
  skipped: number;
  /** The last thing that happened, as a short neutral message. */
  status: string | null;
  /** IndexedDB cannot be used in this browser. */
  storageUnavailable: boolean;
  saving: boolean;
  /** The tape differs from the last saved or loaded one (a blank tape has nothing to lose). */
  dirty: boolean;
  /** Replaces the tape, its design, Side B and `tapeId` with a blank tape. The caller confirms first. */
  startNew: () => void;
  save: () => Promise<void>;
  load: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

const BLANK_SIGNATURE = stateSignature(initialTapeState, DEFAULT_TAPE_DESIGN);

function isOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

/**
 * Saves, lists, loads and deletes tapes in IndexedDB.
 *
 * Loading restores the tape from cached metadata at once, so it works offline. While online it
 * then resolves every track through `POST /tracks/resolve` to fill in missing metadata and
 * refresh `playback`. Tracks that cannot be resolved stay on the tape and show as unavailable.
 */
export function useTapeLibrary({
  tape,
  design,
  dispatch,
  designDispatch,
}: UseTapeLibraryOptions): TapeLibrary {
  const [tapes, setTapes] = useState<Mixtape[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const loadController = useRef<AbortController | null>(null);
  // Signature of the last saved or loaded tape. The editor starts as a blank tape.
  const [baseline, setBaseline] = useState(BLANK_SIGNATURE);
  const dirty = stateSignature(tape, design) !== baseline;

  const refreshList = useCallback(async () => {
    try {
      const list = await listTapes();
      setTapes(list.tapes);
      setSkipped(list.skipped);
      setStorageUnavailable(false);
    } catch {
      setStorageUnavailable(true);
    }
  }, []);

  useEffect(() => {
    void refreshList();
    return () => loadController.current?.abort();
  }, [refreshList]);

  const save = useCallback(async () => {
    setSaving(true);
    try {
      const existing = tape.tapeId ? (await loadTape(tape.tapeId))?.tape : undefined;
      const mixtape = buildMixtape(tape, design, existing);
      const tracks = [...tape.sideA, ...tape.sideB.map((entry) => entry.track)];
      await saveTape(
        mixtape,
        tracks.filter((track) => !isPlaceholder(track)),
      );
      dispatch({ type: "markSaved", tapeId: mixtape.id });
      setBaseline(mixtapeSignature(mixtape));
      await refreshList();
      setStatus("Tape saved on this device.");
    } catch (error) {
      setStatus(
        error instanceof InvalidTapeError
          ? "This tape is too big to save. A side can hold at most 100 tracks."
          : "Couldn't save the tape on this device.",
      );
    } finally {
      setSaving(false);
    }
  }, [tape, design, dispatch, refreshList]);

  const load = useCallback(
    async (id: string) => {
      loadController.current?.abort();
      const controller = new AbortController();
      loadController.current = controller;

      try {
        const loaded = await loadTape(id);
        if (controller.signal.aborted) return;
        if (!loaded) {
          setStatus("That tape can't be opened.");
          return;
        }

        const cached = new Map(loaded.tracks.map((meta) => [meta.track_id, trackFromMeta(meta)]));
        const lookup = (trackId: string): Track => cached.get(trackId) ?? placeholderTrack(trackId);
        dispatch({
          type: "loadTape",
          tapeId: loaded.tape.id,
          format: loaded.tape.format,
          sideA: loaded.tape.side_a.map((entry) => lookup(entry.track_id)),
          sideB: loaded.tape.side_b.map((entry) => ({
            track: lookup(entry.track_id),
            explainability_note: entry.explainability_note,
          })),
        });
        designDispatch({ type: "load", design: loaded.tape.design });
        setBaseline(mixtapeSignature(loaded.tape));

        if (!isOnline()) {
          setStatus("You're offline. The tape is loaded from saved info, and playback is unavailable.");
          return;
        }

        setStatus("Tape loaded. Refreshing track links…");
        const ids = [...new Set([...loaded.tape.side_a, ...loaded.tape.side_b].map((e) => e.track_id))];
        const fresh = await resolveTracks(ids, { signal: controller.signal });
        if (controller.signal.aborted) return;

        dispatch({ type: "refreshTracks", tapeId: loaded.tape.id, tracks: fresh });
        const missing = ids.length - fresh.length;
        setStatus(
          missing > 0
            ? `Tape loaded. ${missing} ${missing === 1 ? "track" : "tracks"} couldn't be refreshed and ${missing === 1 ? "is" : "are"} marked unavailable.`
            : "Tape loaded.",
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        setStatus(
          error instanceof Error && error.name === "StorageUnavailableError"
            ? "Saved tapes aren't available on this device."
            : "That tape can't be opened.",
        );
      }
    },
    [dispatch, designDispatch],
  );

  const remove = useCallback(
    async (id: string) => {
      try {
        await deleteTape(id);
        dispatch({ type: "detachTape", tapeId: id });
        // The open tape is no longer in storage, so what is on screen is unsaved.
        if (id === tape.tapeId) setBaseline(BLANK_SIGNATURE);
        await refreshList();
        setStatus("Tape deleted.");
      } catch {
        setStatus("Couldn't delete the tape.");
      }
    },
    [dispatch, refreshList, tape.tapeId],
  );

  const startNew = useCallback(() => {
    // A load still refreshing links must not write into the new tape.
    loadController.current?.abort();
    dispatch({ type: "resetTape" });
    designDispatch({ type: "load", design: DEFAULT_TAPE_DESIGN });
    setBaseline(BLANK_SIGNATURE);
    setStatus("Started a new tape.");
  }, [dispatch, designDispatch]);

  return { tapes, skipped, status, storageUnavailable, saving, dirty, startNew, save, load, remove };
}
