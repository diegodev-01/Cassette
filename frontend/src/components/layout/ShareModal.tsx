import type { RefObject } from "react";
import type { OnShared } from "../../api/telemetry";
import type { ShareableTape } from "../../share/payload";
import type { ContactForm } from "../../share/useContactForm";
import { SharePanel } from "../SharePanel";
import { Dialog } from "../ui/Dialog";

interface ShareModalProps {
  open: boolean;
  onClose: () => void;
  /** A full-height bottom sheet on mobile, a centred modal elsewhere. */
  mobile: boolean;
  tape: ShareableTape | null;
  contactForm: ContactForm;
  /** Called after a share action succeeded. */
  onShared?: OnShared;
  returnFocusRef: RefObject<HTMLElement | null>;
}

/** The Share experience. It opens from the header button, or from the bottom bar on mobile. */
export function ShareModal({ open, onClose, mobile, tape, contactForm, onShared, returnFocusRef }: ShareModalProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Share"
      description="Send this tape as a link, a QR code or an NFC tag."
      size="lg"
      variant={mobile ? "sheet" : "modal"}
      fullHeight={mobile}
      dismissible
      returnFocusRef={returnFocusRef}
    >
      <SharePanel tape={tape} contactForm={contactForm} onShared={onShared} />
    </Dialog>
  );
}
