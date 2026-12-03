import { resolveTracks } from "../api/resolve";
import { localStorageHiss } from "./hissPreference";
import type { AudioContextLike, AudioLike, PlayerDeps } from "./types";

function createAudioContext(): AudioContextLike {
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) throw new Error("Web Audio is not available");
  return new Ctor();
}

/** The real browser objects. Tests pass their own `PlayerDeps` instead. */
export function browserPlayerDeps(): PlayerDeps {
  return {
    createAudio: (): AudioLike => new Audio(),
    createAudioContext,
    resolveTracks: (ids) => resolveTracks(ids),
    hiss: localStorageHiss(),
  };
}
