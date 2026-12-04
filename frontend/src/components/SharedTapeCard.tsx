import { useState } from "react";
import { downloadBlob } from "../lib/download";
import type { SharedLink } from "../share/useSharedLink";
import { vCardBlob } from "../share/vcard";

export const INVALID_SHARE_MESSAGE = "This tape can't be opened.";

interface SharedTapeCardProps {
  link: SharedLink;
  /** Puts the tape on screen. `true` when it was opened (`false` if the user cancelled or it failed). */
  onOpen: () => Promise<boolean>;
  onDismiss: () => void;
}

const BUTTON = "ui-button ui-button-sm";

function trackCount(count: number): string {
  return `${count} ${count === 1 ? "track" : "tracks"}`;
}

/**
 * What the page was opened with: a card for a valid shared tape, or a notice for a link that
 * cannot be read. Everything from the payload is shown as text only.
 */
export function SharedTapeCard({ link, onOpen, onDismiss }: SharedTapeCardProps) {
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState(false);

  if (link.kind === "invalid") {
    return (
      <section
        role="alert"
        aria-label="Shared tape"
        className="ui-row flex flex-wrap items-center gap-3 border-danger p-3 font-mono"
      >
        <p className="flex-1 text-sm text-danger">{INVALID_SHARE_MESSAGE}</p>
        <button type="button" onClick={onDismiss} className={BUTTON}>
          Dismiss
        </button>
      </section>
    );
  }

  const { payload } = link;
  const contact = payload.c;
  const sideB = payload.b?.length ?? 0;

  const handleOpen = async () => {
    setBusy(true);
    try {
      if (await onOpen()) setOpened(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby="shared-heading"
      className="ui-row flex flex-col gap-3 border-accent p-3 font-mono"
    >
      <h2 id="shared-heading" className="text-lg font-bold text-accent">
        Shared tape
      </h2>
      <div>
        <p className="font-bold text-ink">{payload.d.j_card.title || "Untitled tape"}</p>
        <p className="text-sm text-ink-muted">
          {payload.format} · Side A: {trackCount(payload.a.length)} ·{" "}
          {sideB > 0 ? `Side B: ${trackCount(sideB)}` : "No Side B"}
        </p>
      </div>

      {contact && (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-bold text-ink-soft">Contact</h3>
          <dl className="text-sm text-ink-soft">
            <div className="flex gap-2">
              <dt className="text-ink-muted">Name</dt>
              <dd>{contact.fn}</dd>
            </div>
            {contact.email && (
              <div className="flex gap-2">
                <dt className="text-ink-muted">Email</dt>
                <dd>{contact.email}</dd>
              </div>
            )}
            {contact.tel && (
              <div className="flex gap-2">
                <dt className="text-ink-muted">Phone</dt>
                <dd>{contact.tel}</dd>
              </div>
            )}
          </dl>
          <button
            type="button"
            onClick={() => downloadBlob(vCardBlob(contact), "contact.vcf")}
            className={`${BUTTON} w-fit`}
          >
            Download contact (.vcf)
          </button>
        </div>
      )}

      {opened && (
        <p className="text-sm text-ink-soft">
          Tape opened. Use “Save tape” to keep it on this device.
        </p>
      )}

      <div className="flex flex-wrap gap-3">
        {!opened && (
          <button type="button" onClick={() => void handleOpen()} disabled={busy} className={BUTTON}>
            {busy ? "Opening…" : "Open"}
          </button>
        )}
        <button type="button" onClick={onDismiss} className={BUTTON}>
          Dismiss
        </button>
      </div>
    </section>
  );
}
