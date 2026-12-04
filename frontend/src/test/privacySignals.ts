/**
 * Sets the browser privacy signals a test needs. jsdom has neither, so they are defined on the
 * `navigator` object and removed again by `clearPrivacySignals`.
 */
export function setPrivacySignals({
  gpc,
  dnt,
}: { gpc?: boolean; dnt?: "1" | "0" | null } = {}): void {
  if (gpc !== undefined) {
    Object.defineProperty(navigator, "globalPrivacyControl", { value: gpc, configurable: true });
  }
  if (dnt !== undefined) {
    Object.defineProperty(navigator, "doNotTrack", { value: dnt, configurable: true });
  }
}

export function clearPrivacySignals(): void {
  // Both are own properties set by `setPrivacySignals`. Deleting them restores jsdom's defaults.
  Reflect.deleteProperty(navigator, "globalPrivacyControl");
  Reflect.deleteProperty(navigator, "doNotTrack");
}
