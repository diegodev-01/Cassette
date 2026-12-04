import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Track } from "../types/track";
import { browserPlayerDeps } from "./browser";
import { PlayerEngine } from "./engine";
import type { PlayerDeps, PlayerState, TrackStartedInfo } from "./types";

export interface UsePlayerResult {
  engine: PlayerEngine;
  state: PlayerState;
}

/**
 * Owns a `PlayerEngine` for the component, gives it both sides of the tape and re-renders when
 * the engine state changes. The engine is released on unmount and can be reused (React
 * StrictMode mounts twice).
 */
export function usePlayer(
  sideA: readonly Track[],
  sideB: readonly Track[],
  deps?: PlayerDeps,
  onTrackStarted?: (info: TrackStartedInfo) => void,
): UsePlayerResult {
  // The engine is made once, so it calls the latest listener through a ref.
  const listener = useRef(onTrackStarted);
  listener.current = onTrackStarted;
  const [engine] = useState(() => {
    const base = deps ?? browserPlayerDeps();
    return new PlayerEngine({
      ...base,
      onTrackStarted: (info) => {
        base.onTrackStarted?.(info);
        listener.current?.(info);
      },
    });
  });
  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);

  useEffect(() => {
    engine.setSides(sideA, sideB);
  }, [engine, sideA, sideB]);

  useEffect(() => () => engine.dispose(), [engine]);

  // Leaving the page puts the AudioContext to sleep. A page restored while playing wakes it.
  useEffect(() => {
    const onHide = () => engine.suspendContext();
    const onShow = () => {
      if (engine.getState().status === "playing") engine.resumeContext();
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
    };
  }, [engine]);

  return { engine, state };
}
