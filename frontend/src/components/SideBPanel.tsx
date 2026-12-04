import { useEffect, useRef, useState } from "react";
import { recommendSideB } from "../api/sideB";
import { TAPE_FORMATS, type TapeFormat } from "../domain/tape";
import { MAX_TRACKS_PER_SIDE } from "../domain/trackId";
import { isPlaceholder } from "../domain/trackMeta";
import {
  INTENT_OPTIONS,
  SIDE_B_UNAVAILABLE_MESSAGE,
  fallbackMessage,
  profileMatchMessage,
  sideBReasonMessage,
} from "../lib/sideBMessages";
import type { FallbackReason, Intent, ProfileMatch, SideBEntry } from "../types/sideB";
import type { Track } from "../types/track";
import { CapacityBar } from "./CapacityBar";
import { SideBList } from "./SideBList";

interface SideBPanelProps {
  format: TapeFormat;
  sideA: readonly Track[];
  sideB: readonly SideBEntry[];
  /** Side A changed after Side B was generated. Shows a hint and never clears Side B. */
  sideBStale?: boolean;
  onGenerated: (entries: SideBEntry[]) => void;
  onClear: () => void;
}

type RequestState = { kind: "idle" } | { kind: "loading" } | { kind: "message"; text: string };

const BUTTON =
  "rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-amber-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 disabled:cursor-not-allowed disabled:border-stone-700 disabled:text-stone-600";

/** The profile behind the Side B that was generated here: shown only while that Side B is on screen. */
interface GeneratedProfile {
  entries: SideBEntry[];
  match: ProfileMatch;
  /** Why the catalog filled in part of these entries. */
  fallback: FallbackReason;
}

export const SIDE_B_STALE_MESSAGE = "Side A changed since Side B was generated — regenerate?";

export function SideBPanel({
  format,
  sideA,
  sideB,
  sideBStale = false,
  onGenerated,
  onClear,
}: SideBPanelProps) {
  const [intent, setIntent] = useState<Intent>("SAME_VIBE");
  const [request, setRequest] = useState<RequestState>({ kind: "idle" });
  const [generated, setGenerated] = useState<GeneratedProfile | null>(null);
  const controller = useRef<AbortController | null>(null);

  // Side A or the format changed, or the panel went away: an answer for the old input is stale.
  useEffect(() => {
    return () => {
      if (!controller.current) return;
      controller.current.abort();
      controller.current = null;
      setRequest((current) => (current.kind === "loading" ? { kind: "idle" } : current));
    };
  }, [sideA, format]);

  // Tracks that lost their metadata (placeholders) cannot describe the mood of Side A.
  const usable = sideA.filter((track) => !isPlaceholder(track)).slice(0, MAX_TRACKS_PER_SIDE);
  const loading = request.kind === "loading";
  const canGenerate = usable.length > 0 && !loading;
  // Tied to the entries it came from: a Side B loaded or replaced elsewhere has no profile note.
  const current = generated !== null && generated.entries === sideB ? generated : null;
  const profileNote = current !== null ? profileMatchMessage(current.match) : null;
  // Only explains catalog picks that are on screen: all-live results need no excuse.
  const fallbackNote =
    current !== null && sideB.some((entry) => entry.origin === "catalog")
      ? fallbackMessage(current.fallback)
      : null;

  const generate = async () => {
    if (!canGenerate) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setRequest({ kind: "loading" });

    try {
      const response = await recommendSideB(
        { side_a_tracks: usable, intent, max_side_sec: TAPE_FORMATS[format] },
        { signal: current.signal },
      );
      if (current.signal.aborted) return;
      controller.current = null;
      if (response.side_b_tracks.length === 0) {
        // An empty answer keeps the Side B the user already has.
        setRequest({ kind: "message", text: sideBReasonMessage(response.reason) });
        return;
      }
      setGenerated({
        entries: response.side_b_tracks,
        match: response.profile_match,
        fallback: response.fallback_reason,
      });
      onGenerated(response.side_b_tracks);
      setRequest({ kind: "idle" });
    } catch {
      // Aborted requests are stale. Anything else is shown as one neutral message.
      if (current.signal.aborted) return;
      controller.current = null;
      setRequest({ kind: "message", text: SIDE_B_UNAVAILABLE_MESSAGE });
    }
  };

  const clear = () => {
    controller.current?.abort();
    controller.current = null;
    setRequest({ kind: "idle" });
    setGenerated(null);
    onClear();
  };

  return (
    <section aria-labelledby="side-b-heading" className="flex flex-col gap-3">
      <h2 id="side-b-heading" className="font-mono text-lg font-bold text-amber-400">
        Side B
      </h2>
      <p className="font-mono text-sm text-stone-400">
        Optional. Let us pick a Side B that goes with your Side A.
      </p>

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
            <p id={`intent-hint-${option.value}`} className="ml-6 font-mono text-xs text-stone-500">
              {option.description}
            </p>
          </div>
        ))}
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void generate()}
          disabled={!canGenerate}
          aria-busy={loading}
          aria-describedby={usable.length === 0 ? "side-b-hint" : undefined}
          className={BUTTON}
        >
          Generate Side B
        </button>
        {sideB.length > 0 && (
          <button type="button" onClick={clear} className={BUTTON}>
            Clear Side B
          </button>
        )}
        {usable.length === 0 && (
          <p id="side-b-hint" className="font-mono text-xs text-stone-500">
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
          <CapacityBar format={format} tracks={sideB.map((entry) => entry.track)} label="Side B" />
          <SideBList entries={sideB} />
        </>
      )}
    </section>
  );
}
