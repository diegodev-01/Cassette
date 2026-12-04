import { useCallback, useEffect, useRef, useState, type Dispatch } from "react";
import { resolveTracks } from "../api/resolve";
import { DEFAULT_TAPE_DESIGN, type TapeDesign } from "../domain/design";
import type { Mixtape } from "../domain/mixtape";
import { isPlaceholder, isPlayable, placeholderTrack, trackFromMeta } from "../domain/trackMeta";
import { buildMixtape } from "../state/buildMixtape";
import type { DesignAction } from "../state/designReducer";
import { initialTapeState, type TapeAction, type TapeState } from "../state/tapeReducer";
import { readStoredSideBLanguages } from "../storage/languagePreference";
import { mixtapeSignature, stateSignature } from "../state/tapeSignature";
import type { SharePayloadV1 } from "../share/payload";
import {
  InvalidTapeError,
  deleteTape,
  listTapes,
  loadTape,
  loadTrackMetas,
  saveTape,
} from "../storage/tapes";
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
  /** Counts every status set, so the same message twice in a row is still a new event. */
  statusSeq: number;
  /** IndexedDB cannot be used in this browser. */
  storageUnavailable: boolean;
  saving: boolean;
  /** The tape differs from the last saved or loaded one (a blank tape has nothing to lose). */
  dirty: boolean;
  /** Replaces the tape, its design, Side B and `tapeId` with a blank tape. The caller confirms first. */
  startNew: () => void;
  save: () => Promise<void>;
  load: (id: string) => Promise<void>;
  /**
   * Puts a shared tape on screen as a new, unsaved tape (it has no `tapeId`, so "Save tape"
   * creates a record). Resolves its tracks, and tracks that cannot be resolved stay as
   * unavailable placeholders. `true` when the tape is on screen.
   */
  openShared: (payload: SharePayloadV1) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
}

const BLANK_SIGNATURE = stateSignature(initialTapeState, DEFAULT_TAPE_DESIGN);

function isPlayableTrack(track: Track | undefined): boolean {
  return track !== undefined && isPlayable(track);
}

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
  const [statusState, setStatusState] = useState<{ text: string; seq: number } | null>(null);
  const setStatus = useCallback(
    (text: string) => setStatusState((previous) => ({ text, seq: (previous?.seq ?? 0) + 1 })),
    [],
  );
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
  }, [tape, design, dispatch, refreshList, setStatus]);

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
            origin: entry.origin,
            language: entry.language ?? null,
          })),
          sideBLanguages: loaded.tape.side_b_languages ?? [],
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
    [dispatch, designDispatch, setStatus],
  );

  const openShared = useCallback(
    async (payload: SharePayloadV1): Promise<boolean> => {
      loadController.current?.abort();
      const controller = new AbortController();
      loadController.current = controller;
      setStatus("Opening the shared tape…");

      const ids = [...payload.a, ...(payload.b ?? [])];
      const online = isOnline();
      try {
        const found = new Map<string, Track>();
        if (online) {
          for (const track of await resolveTracks(ids, { signal: controller.signal })) {
            found.set(track.track_id, track);
          }
        }
        if (controller.signal.aborted) return false;

        // Tracks the backend did not return: use cached metadata when this device has it.
        const missing = ids.filter((id) => !found.has(id));
        if (missing.length > 0) {
          try {
            for (const meta of await loadTrackMetas(missing)) {
              found.set(meta.track_id, trackFromMeta(meta));
            }
          } catch {
            // No saved metadata on this device: those tracks become placeholders.
          }
        }
        if (controller.signal.aborted) return false;

        const lookup = (trackId: string): Track => found.get(trackId) ?? placeholderTrack(trackId);
        dispatch({
          type: "loadTape",
          tapeId: null,
          format: payload.format,
          sideA: payload.a.map(lookup),
          // Side B notes and origins are not shared, and neither is the language selection:
          // the shared tape starts with the one used last, like any new tape.
          sideB: (payload.b ?? []).map((trackId) => ({
            track: lookup(trackId),
            explainability_note: "",
            origin: "catalog" as const,
          })),
          sideBLanguages: readStoredSideBLanguages(),
        });
        designDispatch({ type: "load", design: payload.d });
        // The shared tape is not saved, so it counts as unsaved changes until the user saves it.
        setBaseline(BLANK_SIGNATURE);

        const unavailable = ids.filter((id) => !isPlayableTrack(found.get(id))).length;
        if (!online) {
          setStatus("You're offline. The shared tape is opened without audio. Save tape keeps it on this device.");
        } else if (unavailable > 0) {
          setStatus(
            `Shared tape opened. ${unavailable} ${unavailable === 1 ? "track" : "tracks"} couldn't be loaded and ${unavailable === 1 ? "is" : "are"} marked unavailable. Save tape keeps it on this device.`,
          );
        } else {
          setStatus("Shared tape opened. Save tape keeps it on this device.");
        }
        return true;
      } catch {
        if (controller.signal.aborted) return false;
        setStatus("That tape can't be opened.");
        return false;
      }
    },
    [dispatch, designDispatch, setStatus],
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
    [dispatch, refreshList, tape.tapeId, setStatus],
  );

  const startNew = useCallback(() => {
    // A load still refreshing links must not write into the new tape.
    loadController.current?.abort();
    // A new tape starts with the language selection used last.
    dispatch({ type: "resetTape", sideBLanguages: readStoredSideBLanguages() });
    designDispatch({ type: "load", design: DEFAULT_TAPE_DESIGN });
    setBaseline(BLANK_SIGNATURE);
    setStatus("Started a new tape.");
  }, [dispatch, designDispatch, setStatus]);

  return {
    tapes,
    skipped,
    status: statusState?.text ?? null,
    statusSeq: statusState?.seq ?? 0,
    storageUnavailable,
    saving,
    dirty,
    startNew,
    save,
    load,
    openShared,
    remove,
  };
}
