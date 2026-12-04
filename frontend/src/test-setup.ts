import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach } from "vitest";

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
