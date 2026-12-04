import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, vi } from "vitest";
import * as telemetry from "./api/telemetry";

// No test posts to /telemetry. App tests stub the global `fetch` and queue answers for it, and an
// extra POST would take one. The telemetry tests call `vi.unmock("./telemetry")` for the real one.
vi.mock("./api/telemetry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/telemetry")>()),
  reportEvent: vi.fn(),
  reportTrackPlayed: vi.fn(),
  reportTapeShared: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(telemetry.reportEvent).mockClear();
  vi.mocked(telemetry.reportTrackPlayed).mockClear();
  vi.mocked(telemetry.reportTapeShared).mockClear();
});

// A fresh, empty IndexedDB for every test.
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

// jsdom has no PointerEvent. Without it, testing-library sends a plain Event and drops `button`.
if (typeof globalThis.PointerEvent === "undefined") {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
    }
  }
  globalThis.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
}

// `findBy*` and `waitFor` wait 1 s by default. The App tests render the whole console in jsdom,
// and with every test file running in parallel that is too tight (a save that takes 2 s alone can
// take 4 s). This only changes how long a missing element is waited for, not what is asserted.
configure({ asyncUtilTimeout: 5000 });
