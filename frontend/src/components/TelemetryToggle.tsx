import { useId, useState } from "react";
import {
  hasBrowserPrivacySignal,
  readStoredTelemetry,
  writeStoredTelemetry,
} from "../storage/telemetryPreference";

/**
 * The opt-out for anonymous usage data. It is on by default, so it always comes with the line that
 * says what is recorded. When the browser sends Global Privacy Control or Do Not Track, the switch
 * shows off and cannot be turned on, and says why.
 */
export function TelemetryToggle() {
  const [stored, setStored] = useState(readStoredTelemetry);
  const blocked = hasBrowserPrivacySignal();
  const disclosureId = useId();
  const blockedId = useId();

  return (
    <section aria-label="Privacy" className="flex flex-col gap-1 border-t border-line pt-3">
      <label
        className={`flex w-fit items-center gap-2 font-mono text-sm text-ink-soft ${
          blocked ? "cursor-not-allowed opacity-70" : "cursor-pointer"
        }`}
      >
        <input
          type="checkbox"
          checked={stored && !blocked}
          disabled={blocked}
          aria-describedby={blocked ? `${disclosureId} ${blockedId}` : disclosureId}
          onChange={(event) => {
            setStored(event.target.checked);
            writeStoredTelemetry(event.target.checked);
          }}
        />
        Share anonymous usage data
      </label>
      <p id={disclosureId} className="ml-6 font-mono text-xs text-ink-muted">
        Helps improve recommendations. We record track IDs and anonymous settings, never your IP,
        names, titles, or contact info.
      </p>
      {blocked && (
        <p id={blockedId} className="ml-6 font-mono text-xs text-ink-muted">
          Your browser's privacy setting is on.
        </p>
      )}
    </section>
  );
}
