import { config } from "./config";

export default function App() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-stone-900 p-6 text-stone-100">
      <h1 className="font-mono text-4xl font-bold tracking-tight text-amber-400">
        Mixtape Resurrection
      </h1>
      <p className="font-mono text-stone-400">Side A is loading. Press play soon.</p>
      <p className="font-mono text-xs text-stone-600">API: {config.apiBaseUrl}</p>
    </main>
  );
}
