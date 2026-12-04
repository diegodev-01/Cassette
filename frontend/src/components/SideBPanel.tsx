import { useEffect, useRef, useState } from "react";
import { recommendSideB, replaceSideBTrack } from "../api/sideB";
import { TAPE_FORMATS, type TapeFormat } from "../domain/tape";
import { MAX_TRACKS_PER_SIDE } from "../domain/trackId";
import { isPlaceholder } from "../domain/trackMeta";
import {
  INTENT_OPTIONS,
  SIDE_B_LANGUAGE_FALLBACK_MESSAGE,
  SIDE_B_LANGUAGE_HINT,
  SIDE_B_NO_REPLACEMENT_MESSAGE,
  SIDE_B_REPLACE_FAILED_MESSAGE,
  SIDE_B_UNAVAILABLE_MESSAGE,
  fallbackMessage,
  profileMatchMessage,
  sideBReasonMessage,
} from "../lib/sideBMessages";
import { exclusionList, rememberIds } from "../lib/sideBHistory";
import { useOnlineStatus } from "../player/useOnlineStatus";
import type { UsePlayerResult } from "../player/usePlayer";
import { languageTier } from "../domain/language";
import type {
  FallbackReason,
  Intent,
  LanguageCode,
  ProfileMatch,
  SideBEntry,
} from "../types/sideB";
import type { Track } from "../types/track";
import { CapacityBar } from "./CapacityBar";
import { LanguageSelector } from "./LanguageSelector";
import { SideBList } from "./SideBList";

interface SideBPanelProps {
  format: TapeFormat;
  sideA: readonly Track[];
  sideB: readonly SideBEntry[];
  /** Side A changed after Side B was generated. Shows a hint and never clears Side B. */
  sideBStale?: boolean;
  /** The player, to know which Side B track is playing and to reset Side B on a new one. */
  player?: UsePlayerResult;
  /** The languages Side B is restricted to. Empty means any language. */
  languages: readonly LanguageCode[];
  onLanguagesChange: (languages: LanguageCode[]) => void;
  onGenerated: (entries: SideBEntry[]) => void;
  /** One entry was swapped in place. `trackId` is the track that was at `index` before. */
  onReplaced: (index: number, trackId: string, entry: SideBEntry) => void;
  onClear: () => void;
  /** Shows the Side B capacity bar. Off when the Deck already shows it. */
  showCapacity?: boolean;
}

type RequestState = { kind: "idle" } | { kind: "loading" } | { kind: "message"; text: string };

const BUTTON =
  "rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-amber-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 disabled:cursor-not-allowed disabled:border-stone-700 disabled:text-stone-500";

/** The profile behind the Side B that was generated here: shown only while that Side B is on screen. */
interface GeneratedProfile {
  /** `track_id`s of the Side B it describes, in order, joined. */
  key: string;
  match: ProfileMatch;
  /** Why the catalog filled in part of these entries. */
  fallback: FallbackReason;
  /** Tracks outside the chosen languages were needed to fill the side. */
  languageFallback: boolean;
}

export const SIDE_B_STALE_MESSAGE = "Side A changed since Side B was generated — regenerate?";

const keyOf = (entries: readonly SideBEntry[]): string =>
  entries.map((entry) => entry.track.track_id).join("|");

/** The `track_id` of the Side B track playing now, or `null` (Side A, paused or stopped). */
function playingSideBId(player: UsePlayerResult | undefined): string | null {
  if (!player) return null;
  const { side, status, track } = player.state;
  return side === "B" && (status === "playing" || status === "loading") ? (track?.track_id ?? null) : null;
}

export function SideBPanel({
  format,
  sideA,
  sideB,
  sideBStale = false,
  player,
  languages,
  onLanguagesChange,
  onGenerated,
  onReplaced,
  onClear,
  showCapacity = true,
}: SideBPanelProps) {
  const [intent, setIntent] = useState<Intent>("SAME_VIBE");
  const [request, setRequest] = useState<RequestState>({ kind: "idle" });
  const [generated, setGenerated] = useState<GeneratedProfile | null>(null);
  /** The row being replaced. Only one replace runs at a time. */
  const [replacing, setReplacing] = useState<{ index: number; trackId: string } | null>(null);
  const [rowMessages, setRowMessages] = useState<Record<string, string>>({});
  const controller = useRef<AbortController | null>(null);
  const replaceController = useRef<AbortController | null>(null);
  /** Side B tracks shown before and since replaced, regenerated or cleared. Newest first. */
  const history = useRef<string[]>([]);
  const sideBRef = useRef(sideB);
  sideBRef.current = sideB;
  const languagesKey = languages.join(",");
  /** The language selection the Side B on screen was made with, or `null` while there is no Side B. */
  const [appliedLanguages, setAppliedLanguages] = useState<string | null>(null);

  // Side A or the format changed, or the panel went away: an answer for the old input is stale.
  useEffect(() => {
    return () => {
      if (controller.current) {
        controller.current.abort();
        controller.current = null;
        setRequest((current) => (current.kind === "loading" ? { kind: "idle" } : current));
      }
      if (replaceController.current) {
        replaceController.current.abort();
        replaceController.current = null;
        setReplacing(null);
      }
    };
  }, [sideA, format]);

  // Tracks that lost their metadata (placeholders) cannot describe the mood of Side A.
  const usable = sideA.filter((track) => !isPlaceholder(track)).slice(0, MAX_TRACKS_PER_SIDE);
  const sideAKey = usable.map((track) => track.track_id).join("|");

  // The history belongs to one Side A, one intent and one language selection: another one needs
  // fresh picks.
  useEffect(() => {
    history.current = [];
  }, [sideAKey, intent, languagesKey]);

  // A Side B that did not come from this panel (a loaded tape, or none) is taken as made with the
  // selection on screen: only a change after that is "next time you generate".
  const sideBKey = keyOf(sideB);
  useEffect(() => {
    if (generated?.key !== sideBKey) setAppliedLanguages(sideB.length > 0 ? languagesKey : null);
  }, [sideBKey]);

  const loading = request.kind === "loading";
  const busy = loading || replacing !== null;
  const canGenerate = usable.length > 0 && !busy;
  // Tied to the entries it came from: a Side B loaded or replaced elsewhere has no profile note.
  const current = generated !== null && generated.key === keyOf(sideB) ? generated : null;
  const profileNote = current !== null ? profileMatchMessage(current.match) : null;
  // Only explains catalog picks that are on screen: all-live results need no excuse.
  const fallbackNote =
    current !== null && sideB.some((entry) => entry.origin === "catalog")
      ? fallbackMessage(current.fallback)
      : null;
  // The selection changed after this Side B was made: it applies to the next one.
  const languagesChanged = sideB.length > 0 && appliedLanguages !== null && appliedLanguages !== languagesKey;
  const languageNote =
    current?.languageFallback && !languagesChanged ? SIDE_B_LANGUAGE_FALLBACK_MESSAGE : null;
  const online = useOnlineStatus();
  const playingId = playingSideBId(player);
  const playingIdRef = useRef(playingId);
  playingIdRef.current = playingId;

  /**
   * Builds a Side B. `regenerate` asks for tracks other than the ones on Side B now and the ones
   * shown earlier in this session. Either way, the new Side B replaces the old one, and if the
   * deck is on Side B it stops and goes back to track 0.
   */
  const generate = async (regenerate: boolean) => {
    if (!canGenerate) return;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setRequest({ kind: "loading" });

    const exclude = regenerate
      ? exclusionList(
          sideB.map((entry) => entry.track.track_id),
          history.current,
        )
      : undefined;

    try {
      const response = await recommendSideB(
        {
          side_a_tracks: usable,
          intent,
          max_side_sec: TAPE_FORMATS[format],
          languages: [...languages],
          ...(exclude ? { exclude_track_ids: exclude } : {}),
        },
        { signal: abort.signal },
      );
      if (abort.signal.aborted) return;
      controller.current = null;
      if (response.side_b_tracks.length === 0) {
        // An empty answer keeps the Side B the user already has.
        setRequest({ kind: "message", text: sideBReasonMessage(response.reason) });
        return;
      }
      history.current = rememberIds(
        history.current,
        sideBRef.current.map((entry) => entry.track.track_id),
      );
      setRowMessages({});
      setGenerated({
        key: keyOf(response.side_b_tracks),
        match: response.profile_match,
        fallback: response.fallback_reason,
        languageFallback: response.language_fallback,
      });
      setAppliedLanguages(languages.join(","));
      onGenerated(response.side_b_tracks);
      player?.engine.resetSideB();
      setRequest({ kind: "idle" });
    } catch {
      // Aborted requests are stale. Anything else is shown as one neutral message.
      if (abort.signal.aborted) return;
      controller.current = null;
      setRequest({ kind: "message", text: SIDE_B_UNAVAILABLE_MESSAGE });
    }
  };

  /** Swaps one track of Side B for another that fits the same intent. */
  const replace = async (index: number) => {
    if (busy || usable.length === 0) return;
    const target = sideB[index];
    if (!target || target.track.track_id === playingIdRef.current) return;
    const targetId = target.track.track_id;

    replaceController.current?.abort();
    const abort = new AbortController();
    replaceController.current = abort;
    setRowMessages(({ [targetId]: _cleared, ...rest }) => rest);
    setReplacing({ index, trackId: targetId });

    const finish = (message?: string) => {
      replaceController.current = null;
      setReplacing(null);
      if (message !== undefined) setRowMessages((messages) => ({ ...messages, [targetId]: message }));
    };

    try {
      const response = await replaceSideBTrack(
        {
          side_a_tracks: usable,
          intent,
          max_side_sec: TAPE_FORMATS[format],
          side_b_tracks: sideB.map((entry) => entry.track),
          replace_index: index,
          exclude_track_ids: history.current,
          languages: [...languages],
        },
        { signal: abort.signal },
      );
      if (abort.signal.aborted) return;

      const latest = sideBRef.current;
      // Side B changed while the request ran, or the track started to play: drop the answer.
      if (latest[index]?.track.track_id !== targetId || playingIdRef.current === targetId) {
        finish();
        return;
      }
      if (!response.entry) {
        finish(SIDE_B_NO_REPLACEMENT_MESSAGE);
        return;
      }

      const entry = response.entry;
      const next = latest.map((other, i) => (i === index ? entry : other));
      history.current = rememberIds(history.current, [targetId]);
      setGenerated((previous) => {
        const keepPrevious = previous !== null && previous.key === keyOf(latest);
        // A catalog replacement explains itself with this response's reason. A live one leaves
        // the earlier explanation for the catalog picks that remain.
        const fallback =
          entry.origin === "catalog" && response.fallback_reason !== "none"
            ? response.fallback_reason
            : keepPrevious
              ? previous.fallback
              : "none";
        return {
          key: keyOf(next),
          match: keepPrevious ? previous.match : response.profile_match,
          fallback,
          // A replacement outside the chosen languages is a fallback too.
          languageFallback:
            (keepPrevious && previous.languageFallback) ||
            languageTier(entry.language, languages) === "out",
        };
      });
      onReplaced(index, targetId, entry);
      finish();
    } catch {
      if (abort.signal.aborted) return;
      finish(SIDE_B_REPLACE_FAILED_MESSAGE);
    }
  };

  const clear = () => {
    controller.current?.abort();
    controller.current = null;
    replaceController.current?.abort();
    replaceController.current = null;
    history.current = rememberIds(
      history.current,
      sideB.map((entry) => entry.track.track_id),
    );
    setRequest({ kind: "idle" });
    setReplacing(null);
    setRowMessages({});
    setGenerated(null);
    onClear();
  };

  const playControls = player
    ? {
        unavailableIds: player.state.unavailableIds,
        offline: !online,
        // Called from the click handler, so the player starts inside the user gesture.
        onPlay: (index: number) => player.engine.playAt("B", index),
        onPause: () => player.engine.pause(),
      }
    : undefined;

  const replaceControls = {
    pendingId: replacing?.trackId ?? null,
    blocked: loading,
    onReplace: (index: number) => void replace(index),
  };

  return (
    <section aria-labelledby="side-b-heading" className="flex flex-col gap-3">
      <h2 id="side-b-heading" className="font-display text-xl text-amber-400">
        Side B
      </h2>
      <p className="font-mono text-sm text-stone-400">
        Optional. Let us pick a Side B that goes with your Side A.
      </p>

      <LanguageSelector
        selected={languages}
        onChange={onLanguagesChange}
        describedBy={languagesChanged ? "side-b-language-hint" : undefined}
      />
      {languagesChanged && (
        <p
          id="side-b-language-hint"
          role="status"
          className="font-mono text-xs text-stone-400"
        >
          {SIDE_B_LANGUAGE_HINT}
        </p>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="font-mono text-sm text-stone-400">Side B intent</legend>
        {INTENT_OPTIONS.map((option) => (
          <div key={option.value} className="flex flex-col gap-0.5">
            <label className="flex w-fit cursor-pointer items-center gap-2 font-mono text-sm text-stone-100 has-[:checked]:text-amber-300">
              <input
                type="radio"
                name="side-b-intent"
                value={option.value}
                checked={intent === option.value}
                aria-describedby={`intent-hint-${option.value}`}
                onChange={() => setIntent(option.value)}
              />
              {option.label}
            </label>
            <p id={`intent-hint-${option.value}`} className="ml-6 font-mono text-xs text-stone-400">
              {option.description}
            </p>
          </div>
        ))}
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void generate(false)}
          disabled={!canGenerate}
          aria-busy={loading}
          aria-describedby={usable.length === 0 ? "side-b-hint" : undefined}
          className={BUTTON}
        >
          Generate Side B
        </button>
        {sideB.length > 0 && (
          <button
            type="button"
            onClick={() => void generate(true)}
            disabled={!canGenerate}
            aria-busy={loading}
            className={BUTTON}
          >
            Regenerate Side B
          </button>
        )}
        {sideB.length > 0 && (
          <button type="button" onClick={clear} className={BUTTON}>
            Clear Side B
          </button>
        )}
        {usable.length === 0 && (
          <p id="side-b-hint" className="font-mono text-xs text-stone-400">
            Add a track to Side A to generate a Side B.
          </p>
        )}
      </div>

      <div role="status" aria-live="polite" className="font-mono text-sm text-stone-400">
        {loading && "Generating Side B…"}
        {request.kind === "message" && request.text}
        {sideBStale && <p className="text-amber-300">{SIDE_B_STALE_MESSAGE}</p>}
      </div>

      {sideB.length > 0 && (
        <>
          {profileNote !== null && (
            <p className="font-mono text-xs text-stone-400">{profileNote}</p>
          )}
          {fallbackNote !== null && (
            <p className="font-mono text-xs text-stone-400">{fallbackNote}</p>
          )}
          {languageNote !== null && (
            <p className="font-mono text-xs text-stone-400">{languageNote}</p>
          )}
          {showCapacity && (
            <CapacityBar format={format} tracks={sideB.map((entry) => entry.track)} label="Side B" />
          )}
          <SideBList
            entries={sideB}
            playingId={playingId}
            play={playControls}
            replace={replaceControls}
            rowMessages={rowMessages}
            languages={languages}
          />
        </>
      )}
    </section>
  );
}
