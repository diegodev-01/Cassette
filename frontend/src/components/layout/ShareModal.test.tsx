import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "../../api/resolve";
import * as searchApi from "../../api/search";
import App from "../../App";
import { DEFAULT_TAPE_DESIGN } from "../../domain/design";
import type { ShareableTape } from "../../share/payload";
import { useContactForm } from "../../share/useContactForm";
import { VIEWPORT, mockViewport } from "../../test/console";
import { makeTrack } from "../../test/fixtures";
import { ShareModal } from "./ShareModal";

vi.mock("../../api/search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/search")>()),
  searchTracks: vi.fn(),
}));
vi.mock("../../api/resolve", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/resolve")>()),
  resolveTracks: vi.fn(),
}));

const tape = (overrides: Partial<ShareableTape> = {}): ShareableTape => ({
  format: "C-60",
  side_a: [{ track_id: "dz_1" }, { track_id: "it_2" }],
  side_b: [],
  design: { ...DEFAULT_TAPE_DESIGN, j_card: { ...DEFAULT_TAPE_DESIGN.j_card, title: "Road trip" } },
  ...overrides,
});

/** Ten-digit ids that do not compress, so 100 of them are over the 1000-character cap. */
const manyTracks = (count: number): ShareableTape["side_a"] => {
  let state = 987;
  const digit = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 16) % 10;
  };
  return Array.from({ length: count }, () => ({
    track_id: `dz_${1 + (digit() % 9)}${Array.from({ length: 9 }, digit).join("")}`,
  }));
};

function Harness({ shareable, mobile = false }: { shareable: ShareableTape | null; mobile?: boolean }) {
  const [open, setOpen] = useState(false);
  const contactForm = useContactForm();
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={opener} type="button" onClick={() => setOpen(true)}>
        Open share
      </button>
      <ShareModal
        open={open}
        onClose={() => setOpen(false)}
        mobile={mobile}
        tape={shareable}
        contactForm={contactForm}
        returnFocusRef={opener}
      />
    </>
  );
}

const openButton = () => screen.getByRole("button", { name: "Open share" });
const dialog = () => screen.getByRole("dialog", { name: "Share" });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ShareModal", () => {
  it("is a modal named Share, with a description, the card, the link and the QR code", async () => {
    const user = userEvent.setup();
    render(<Harness shareable={tape()} />);
    await user.click(openButton());

    expect(dialog()).toHaveAttribute("aria-modal", "true");
    expect(dialog()).toHaveAccessibleDescription("Send this tape as a link, a QR code or an NFC tag.");
    expect(dialog().closest(".ui-dialog-layer")).toHaveAttribute("data-variant", "modal");
    const content = within(dialog());
    expect(content.getByRole("figure", { name: "Tape card" })).toHaveTextContent("Road trip");
    expect(content.getByLabelText("Share link")).toBeInTheDocument();
    expect(content.getByRole("img", { name: "QR code for this tape's share link" })).toBeInTheDocument();
  });

  it("shows the label template and both side notes on the tape card", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        shareable={tape({
          design: {
            ...DEFAULT_TAPE_DESIGN,
            label_template: "retro_stripe",
            center_sticker: { text: "Mix", typography: "printed", ink: "blue" },
            side_notes: { a: "Daytime", b: "Night drive" },
          },
        })}
      />,
    );
    await user.click(openButton());
    const card = within(within(dialog()).getByRole("figure", { name: "Tape card" }));

    // The small cassette is drawn on the chosen template, with the note of Side A on it.
    const svg = dialog().querySelector("figure[aria-label='Tape card'] svg[data-template]")!;
    expect(svg).toHaveAttribute("data-template", "retro_stripe");
    expect(svg.querySelectorAll("[data-decor='stripes'] rect")).toHaveLength(3);
    expect(svg.querySelector("text[data-label='side-note']")).toHaveTextContent("Daytime");
    // Both notes are also text on the card, so nobody has to see the drawing to read them.
    expect(card.getByText("A: Daytime")).toBeInTheDocument();
    expect(card.getByText("B: Night drive")).toBeInTheDocument();
  });

  it("leaves the notes out of the card when there are none", async () => {
    const user = userEvent.setup();
    render(<Harness shareable={tape()} />);
    await user.click(openButton());
    expect(within(dialog()).queryByTestId("card-notes")).not.toBeInTheDocument();
  });

  it("is a full-height sheet on mobile", async () => {
    const user = userEvent.setup();
    render(<Harness shareable={tape()} mobile />);
    await user.click(openButton());
    const layer = dialog().closest(".ui-dialog-layer");
    expect(layer).toHaveAttribute("data-variant", "sheet");
    expect(layer).toHaveAttribute("data-full", "true");
  });

  it("moves focus into the modal and keeps Tab and Shift+Tab inside it", async () => {
    const user = userEvent.setup();
    render(<Harness shareable={tape()} />);
    await user.click(openButton());
    expect(dialog().contains(document.activeElement)).toBe(true);

    for (let step = 0; step < 40; step += 1) {
      await user.tab();
      expect(dialog().contains(document.activeElement)).toBe(true);
    }
    for (let step = 0; step < 40; step += 1) {
      await user.tab({ shift: true });
      expect(dialog().contains(document.activeElement)).toBe(true);
    }
  });

  it("closes with Escape and gives focus back to the opener", async () => {
    const user = userEvent.setup();
    render(<Harness shareable={tape()} />);
    await user.click(openButton());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(openButton()).toHaveFocus();
  });

  it("closes on a click on the backdrop", async () => {
    const user = userEvent.setup();
    render(<Harness shareable={tape()} />);
    await user.click(openButton());
    await user.click(document.querySelector("[data-ui='dialog-backdrop']")!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(openButton()).toHaveFocus();
  });

  it("gives 'Copied!' inside the modal when the link is copied", async () => {
    const user = userEvent.setup();
    render(<Harness shareable={tape()} />);
    await user.click(openButton());
    await user.click(within(dialog()).getByRole("button", { name: "Copy link" }));
    expect(within(dialog()).getByRole("status")).toHaveTextContent("Copied!");
  });

  it("still opens when the tape is too big, with the reason and the actions disabled", async () => {
    const user = userEvent.setup();
    render(<Harness shareable={tape({ side_a: manyTracks(100) })} />);
    await user.click(openButton());

    const content = within(dialog());
    expect(content.getByRole("status")).toHaveTextContent(/too big to share as a link/);
    expect(content.getByRole("status")).toHaveTextContent(/Remove some tracks/);
    for (const name of ["Copy link", "Download QR (SVG)", "Download QR (PNG)"]) {
      expect(content.getByRole("button", { name })).toBeDisabled();
    }
    for (const name of ["Email", "WhatsApp", "Telegram", "X"]) {
      expect(content.getByRole("button", { name })).toBeDisabled();
    }
    // The contact form is still there, to take the contact out.
    expect(content.getByRole("textbox", { name: "Name" })).toBeEnabled();
  });

  it("asks for a track first when Side A is empty", async () => {
    const user = userEvent.setup();
    render(<Harness shareable={null} />);
    await user.click(openButton());
    expect(within(dialog()).getByText("Add a track to Side A to share the tape.")).toBeInTheDocument();
    expect(within(dialog()).queryByRole("figure", { name: "Tape card" })).not.toBeInTheDocument();
  });

  it("offers the NFC write only where Web NFC is supported", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness shareable={tape()} />);
    await user.click(openButton());
    expect(within(dialog()).queryByRole("button", { name: "Write to NFC tag" })).not.toBeInTheDocument();
    unmount();

    vi.stubGlobal("NDEFReader", class {});
    vi.stubGlobal("isSecureContext", true);
    render(<Harness shareable={tape()} />);
    await user.click(openButton());
    expect(within(dialog()).getByRole("button", { name: "Write to NFC tag" })).toBeInTheDocument();
  });
});

describe("Share modal entry points", () => {
  const searchMock = vi.mocked(searchApi.searchTracks);
  const resolveMock = vi.mocked(resolveApi.resolveTracks);

  async function addTrack(user: ReturnType<typeof userEvent.setup>) {
    searchMock.mockResolvedValue([makeTrack({ track_id: "dz_1", title: "Around the World" })]);
    await user.type(screen.getByRole("searchbox", { name: /search songs/i }), "query");
    await user.click(await screen.findByRole("button", { name: /add around the world to side a/i }));
  }

  it("opens from the Share… button in the share bar, and gives focus back to it", async () => {
    resolveMock.mockResolvedValue([]);
    const user = userEvent.setup();
    render(<App />);
    await addTrack(user);

    const bar = within(screen.getByRole("region", { name: "Share bar" }));
    await user.click(bar.getByRole("button", { name: "Share…" }));

    const modal = within(await screen.findByRole("dialog", { name: "Share" }));
    expect(modal.getByRole("figure", { name: "Tape card" })).toHaveTextContent("Untitled tape");
    expect(modal.getByLabelText("Share link")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(bar.getByRole("button", { name: "Share…" })).toHaveFocus();
  });

  it("opens from the Share button in the bottom bar on mobile", async () => {
    resolveMock.mockResolvedValue([]);
    mockViewport(VIEWPORT.mobile);
    const user = userEvent.setup();
    render(<App />);
    await addTrack(user);

    const bar = within(screen.getByRole("navigation", { name: "Cassette" }));
    await user.click(bar.getByRole("button", { name: "Share" }));

    const modal = within(await screen.findByRole("dialog", { name: "Share" }));
    expect(modal.getByLabelText("Share link")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(bar.getByRole("button", { name: "Share" })).toHaveFocus();
  });

  it("keeps the contact typed in the modal after it is closed and opened again", async () => {
    resolveMock.mockResolvedValue([]);
    const user = userEvent.setup();
    render(<App />);
    await addTrack(user);
    await user.click(screen.getByRole("button", { name: "Share…" }));
    await user.type(await screen.findByRole("textbox", { name: "Name" }), "Ana");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Share…" }));
    expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Ana");
  });
});
