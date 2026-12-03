import { useEffect, useState, useSyncExternalStore } from "react";
import type { Track } from "../types/track";
import { browserPlayerDeps } from "./browser";
import { PlayerEngine } from "./engine";
import type { PlayerDeps, PlayerState } from "./types";

export interface UsePlayerResult {
  engine: PlayerEngine;
  state: PlayerState;
}

/**
 * Owns a `PlayerEngine` for the component, plays `queue` and re-renders when the engine state
 * changes. The engine is released on unmount and can be reused (React StrictMode mounts twice).
 */
export function usePlayer(queue: readonly Track[], deps?: PlayerDeps): UsePlayerResult {
  const [engine] = useState(() => new PlayerEngine(deps ?? browserPlayerDeps()));
  const state = useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);

  useEffect(() => {
    engine.setQueue(queue);
  }, [engine, queue]);

  useEffect(() => () => engine.dispose(), [engine]);

  return { engine, state };
}
