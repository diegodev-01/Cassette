import { useState } from "react";
import { TrackSearch } from "./components/TrackSearch";
import type { Track } from "./types/track";

export default function App() {
  // Placeholder until the Side A state lands with the capacity feature.
  const [sideA, setSideA] = useState<Track[]>([]);

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 bg-stone-900 p-6 text-stone-100">
      <h1 className="font-mono text-4xl font-bold tracking-tight text-amber-400">
        Mixtape Resurrection
      </h1>
      <TrackSearch onAdd={(track) => setSideA((current) => [...current, track])} />
      <section aria-labelledby="side-a-heading">
        <h2 id="side-a-heading" className="font-mono text-lg font-bold text-amber-400">
          Side A
        </h2>
        <ul className="font-mono text-sm text-stone-300">
          {sideA.map((track, index) => (
            <li key={`${track.track_id}-${index}`}>{track.title}</li>
          ))}
        </ul>
      </section>
    </main>
  );
}
