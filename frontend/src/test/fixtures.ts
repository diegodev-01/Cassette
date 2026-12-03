import { DEFAULT_TAPE_DESIGN, type TapeDesign } from "../domain/design";
import type { Track } from "../types/track";

export function makeDesign(overrides: Partial<TapeDesign> = {}): TapeDesign {
  return { ...DEFAULT_TAPE_DESIGN, ...overrides };
}

export function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    track_id: "dz_3135556",
    source: "Deezer",
    source_badge: "via Deezer",
    title: "Harder, Better, Faster, Stronger",
    artist: "Daft Punk",
    album_art_url: "https://cdn-images.dzcdn.net/images/cover/x/250x250.jpg",
    duration_sec: 224,
    playback: { type: "preview", url: "https://cdnt-preview.dzcdn.net/p.mp3" },
    tags: [],
    audio_features: null,
    ...overrides,
  };
}
