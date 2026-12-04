/// <reference types="node" />
import { act, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "../../domain/design";
import { flush, makeHarness, type PlayerHarness } from "../../test/fakeAudio";
import { deckSide, vfd } from "../../test/deck";
import { makeTrack } from "../../test/fixtures";
import type { Track } from "../../types/track";
import { FLIP_DURATION_MS } from "../cassette/flip";
import { Player } from "../Player";
import { DeckDisplay } from "./DeckDisplay";
import { DeckLeds } from "./DeckLeds";

const track = (n: number) =>
  makeTrack({
    track_id: `dz_${n}`,
    title: `Song ${n}`,
    artist: `Artist ${n}`,
    duration_sec: 200,
    playback: { type: "stream", url: `https://old.test/${n}.mp3` },
  });

// jsdom does not evaluate CSS, so the rules that keep a long title from growing the deck are read from disk.
const deckCss = readFileSync(resolve(process.cwd(), "src/styles/deck.css"), "utf8");

const LIVE = "[aria-live], [role='status'], [role='alert'], [role='log'], [role='timer']";
const button = (name: string) => screen.getByRole("button", { name });

let h: PlayerHarness;

function renderDeck(sideA: Track[], sideB: Track[] = [], format: "C-60" | "C-90" | undefined = "C-60") {
  h = makeHarness([...sideA, ...sideB]);
  return render(
    <Player design={DEFAULT_TAPE_DESIGN} format={format} sideA={sideA} sideB={sideB} deps={h.deps} />,
  );
}

const summary = () => screen.getByTestId("deck-summary");

beforeEach(() => {
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("DeckDisplay", () => {
  const readout = {
    side: "A" as const,
    track: "01",
    elapsed: "00:05",
    remaining: "-03:15",
    format: "C-60",
    status: "PLAY" as const,
  };

  it("draws the readout on a glass that is hidden from assistive technology", () => {
    const { container } = render(<DeckDisplay readout={readout} />);
    const glass = container.querySelector(".vfd-glass")!;
    expect(glass).toHaveAttribute("aria-hidden", "true");
    for (const text of ["A", "00:05", "-03:15", "C-60", "PLAY"]) {
      expect(glass).toHaveTextContent(text);
    }
  });

  it("lights the A/B LED pair for the side on the deck", () => {
    const { container, rerender } = render(<DeckDisplay readout={readout} />);
    const lamps = () =>
      Array.from(container.querySelectorAll(".vfd-sides .deck-led")).map(
        (led) => `${led.textContent}:${led.getAttribute("data-lit")}`,
      );
    expect(lamps()).toEqual(["A:true", "B:false"]);
    rerender(<DeckDisplay readout={{ ...readout, side: "B" }} />);
    expect(lamps()).toEqual(["A:false", "B:true"]);
  });

  const info = {
    title: "Song One",
    artist: "Artist One",
    badge: "via Deezer",
    preview: true,
    trackCount: 5,
    sideElapsed: "03:12",
    sideRemaining: "-26:48",
  };

  it("shows the title, artist, badge, preview, track N of M and both times in the telemetry", () => {
    const { container } = render(<DeckDisplay readout={readout} info={info} />);
    const glass = container.querySelector(".vfd-glass")!;
    for (const text of ["Song One", "Artist One", "via Deezer", "30s preview", "Track 1 of 5"]) {
      expect(glass).toHaveTextContent(text);
    }
    expect(vfd("track-elapsed", container)).toBe("00:05");
    expect(vfd("track-remaining", container)).toBe("-03:15");
    expect(vfd("side-elapsed", container)).toBe("03:12");
    expect(vfd("side-remaining", container)).toBe("-26:48");
    expect(vfd("status", container)).toBe("PLAY");
    expect(summary()).toHaveTextContent("Track 1 of 5: Song One by Artist One, via Deezer, 30s preview.");
  });

  it("cuts a long title and artist with an ellipsis on one line, and keeps them in title and the summary", () => {
    const title = "A very long song title that would otherwise wrap onto several lines of the display";
    const artist = "An artist name that is also far too long to fit in the telemetry column of the deck";
    const { container } = render(<DeckDisplay readout={readout} info={{ ...info, title, artist }} />);
    const titleLine = container.querySelector(".vfd-title")!;
    const artistLine = container.querySelector(".vfd-artist")!;
    expect(titleLine).toHaveAttribute("title", title);
    expect(artistLine).toHaveAttribute("title", artist);
    expect(summary()).toHaveTextContent(title);
    expect(summary()).toHaveTextContent(artist);
    // The cut itself is CSS (`white-space: nowrap`, `text-overflow: ellipsis`), pinned here.
    expect(deckCss).toMatch(/\.vfd-title,\s*\.vfd-artist,\s*\.vfd-meta\s*\{[^}]*white-space: nowrap[^}]*text-overflow: ellipsis/);
  });

  it("is one compact line, track · side · time, below lg, with the same single summary", () => {
    const { container } = render(<DeckDisplay readout={readout} info={info} variant="line" />);
    const line = container.querySelector("[data-vfd='line']")!;
    expect(line).toHaveTextContent("#01/05 · SIDE A · 00:05 -03:15");
    expect(container.querySelector(".vfd-glass")).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector(".vfd-panel")).toBeNull();
    expect(screen.getAllByTestId("deck-summary")).toHaveLength(1);
    expect(container.querySelector(LIVE)).toBeNull();
  });

  it("gives the same information as plain text in an sr-only sentence", () => {
    render(<DeckDisplay readout={readout} />);
    expect(summary()).toHaveClass("sr-only");
    expect(summary()).toHaveTextContent(
      "Deck display: side A, track 1, C-60, playing, 00:05 elapsed, 03:15 remaining.",
    );
  });

  it("keeps the sentence out of every live region, so a tick of the clock is not announced", () => {
    const { container, rerender } = render(<DeckDisplay readout={readout} />);
    expect(container.querySelector(LIVE)).toBeNull();
    expect(summary().closest(LIVE)).toBeNull();

    rerender(<DeckDisplay readout={{ ...readout, elapsed: "00:06", remaining: "-03:14" }} />);
    expect(summary()).toHaveTextContent("00:06 elapsed");
    expect(container.querySelector(LIVE)).toBeNull();
    expect(summary()).not.toHaveAttribute("aria-live");
  });
});

describe("DeckLeds", () => {
  const lamps = (container: HTMLElement) =>
    Array.from(container.querySelectorAll<HTMLElement>(".deck-led")).map((led) => ({
      label: led.textContent,
      lit: led.getAttribute("data-lit"),
    }));

  it("is decorative: hidden from assistive technology", () => {
    const { container } = render(<DeckLeds running={false} side="A" offline={false} />);
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
  });

  it("leaves the A and B LEDs out when no side is given (the display shows the side)", () => {
    const { container } = render(<DeckLeds running={false} offline={false} />);
    expect(lamps(container).map((lamp) => lamp.label)).toEqual(["PWR", "PLAY", "OFFLINE"]);
  });

  it("lights power always, play while running, the side on the deck, and offline when offline", () => {
    const { container, rerender } = render(<DeckLeds running={false} side="A" offline={false} />);
    expect(lamps(container)).toEqual([
      { label: "PWR", lit: "true" },
      { label: "PLAY", lit: "false" },
      { label: "A", lit: "true" },
      { label: "B", lit: "false" },
      { label: "OFFLINE", lit: "false" },
    ]);

    rerender(<DeckLeds running side="B" offline />);
    expect(lamps(container)).toEqual([
      { label: "PWR", lit: "true" },
      { label: "PLAY", lit: "true" },
      { label: "A", lit: "false" },
      { label: "B", lit: "true" },
      { label: "OFFLINE", lit: "true" },
    ]);
  });

  it("labels every LED, so state is never told by colour alone", () => {
    const { container } = render(<DeckLeds running side="A" offline={false} />);
    for (const led of container.querySelectorAll(".deck-led")) {
      expect(led.textContent).not.toBe("");
      // Lit and unlit differ in a data attribute that styles a disc or an empty ring (see deck.css).
      expect(["true", "false"]).toContain(led.getAttribute("data-lit"));
    }
  });
});

describe("Deck", () => {
  it("shows side, track, format and a STOP status on a fresh tape, and hides the glass from AT", () => {
    const { container } = renderDeck([track(1), track(2)]);
    const glass = container.querySelector(".vfd-glass")!;
    expect(glass).toHaveAttribute("aria-hidden", "true");
    expect(glass).toHaveTextContent("STOP");
    expect(glass).toHaveTextContent("C-60");
    expect(glass).toHaveTextContent("Track 1 of 2");
    expect(summary()).toHaveTextContent("side A, track 1, C-60, stopped");
  });

  describe("time bar", () => {
    const bar = () => screen.getByRole("progressbar", { name: "Side progress" });

    it("is one thin strip inside the tape window, with elapsed and remaining at its ends", () => {
      const { container } = renderDeck([track(1), track(2)]);
      expect(screen.getAllByRole("progressbar")).toHaveLength(1);
      const timebar = bar().closest(".deck-timebar")!;
      expect(timebar.closest(".deck-window")).not.toBeNull();
      expect(timebar.closest(".deck")).not.toBeNull();
      expect(vfd("bar-elapsed", container)).toBe("00:00");
      expect(vfd("bar-remaining", container)).toBe("-06:40");
      expect(deckCss).toMatch(/\.deck-timebar-track\s*\{[^}]*height: 6px/);
    });

    it("has a numeric value and a text value that names the side, and tracks the playhead", async () => {
      const { container } = renderDeck([track(1), track(2)]);
      expect(bar()).toHaveAttribute("aria-valuemin", "0");
      expect(bar()).toHaveAttribute("aria-valuemax", "400");
      expect(bar()).toHaveAttribute("aria-valuenow", "0");
      expect(bar()).toHaveAttribute("aria-valuetext", "00:00 of 06:40, Side A");

      fireEvent.click(button("Play"));
      await act(flush);
      act(() => h.cors.canPlay(200));
      act(() => h.cors.tick(192));
      expect(bar()).toHaveAttribute("aria-valuenow", "192");
      expect(bar()).toHaveAttribute("aria-valuetext", "03:12 of 06:40, Side A");
      expect(vfd("bar-elapsed", container)).toBe("03:12");
      expect(vfd("bar-remaining", container)).toBe("-03:28");
      expect((bar().firstElementChild as HTMLElement).style.width).toBe("48%");
    });

    it("is not a live region and hides its digits from assistive technology", async () => {
      const { container } = renderDeck([track(1)]);
      expect(bar().closest(LIVE)).toBeNull();
      expect(bar()).not.toHaveAttribute("aria-live");
      for (const count of container.querySelectorAll(".deck-timebar-count")) {
        expect(count).toHaveAttribute("aria-hidden", "true");
      }
    });

    it("is the progress display with reduced motion too: the strip stays and the cassette draws no bar", async () => {
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query.includes("prefers-reduced-motion"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
      const { container } = renderDeck([track(1)]);
      fireEvent.click(button("Play"));
      await act(flush);
      act(() => h.cors.canPlay(200));
      act(() => h.cors.tick(100));
      expect(bar()).toHaveAttribute("aria-valuenow", "100");
      expect((bar().firstElementChild as HTMLElement).style.width).toBe("50%");
      expect(container.querySelector("[data-testid='reel-progress']")).toBeNull();
      vi.unstubAllGlobals();
    });
  });

  describe("below lg (compact)", () => {
    function renderCompact() {
      h = makeHarness([track(1), track(2)]);
      return render(
        <Player design={DEFAULT_TAPE_DESIGN} format="C-60" sideA={[track(1), track(2)]} deps={h.deps} compact />,
      );
    }

    it("shows one VFD line and one summary, with no telemetry column and no equalizer", () => {
      const { container } = renderCompact();
      expect(container.querySelector(".vfd-panel")).toBeNull();
      expect(container.querySelectorAll(".vfd-glass")).toHaveLength(1);
      expect(container.querySelector("[data-vfd='line']")).toHaveTextContent("#01/02 · SIDE A · 00:00 -03:20");
      expect(screen.getAllByTestId("deck-summary")).toHaveLength(1);
      expect(screen.queryByText("Decorative meter")).not.toBeInTheDocument();
    });

    it("shows the title and artist once as visible text, and keeps the controls", () => {
      renderCompact();
      expect(screen.getAllByText("Song 1")).toHaveLength(1);
      expect(screen.getAllByText("Artist 1")).toHaveLength(1);
      for (const name of ["Previous track", "Rewind", "Play", "Fast-forward", "Next track", "No Side B"]) {
        expect(button(name)).toBeInTheDocument();
      }
      expect(screen.getByRole("checkbox", { name: "Analog hiss" })).toBeInTheDocument();
      expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    });
  });

  describe("desktop telemetry", () => {
    it("has the cassette and the telemetry side by side, with the transport in one row under both", () => {
      const { container } = renderDeck([track(1), track(2)], [track(11)]);
      const main = container.querySelector(".deck-main")!;
      expect(main.querySelector(".deck-window")).not.toBeNull();
      expect(main.querySelector(".deck-telemetry")).not.toBeNull();
      const keywell = screen.getByRole("group", { name: "Transport" });
      expect(main.contains(keywell)).toBe(false);
      expect(keywell.parentElement).toBe(main.parentElement);
    });

    it("keeps the hiss toggle, the equalizer and the flip button in a row under the telemetry", () => {
      const { container } = renderDeck([track(1)]);
      const main = container.querySelector(".deck-main")!;
      const side = container.querySelector(".deck-side")!;
      const hiss = screen.getByRole("checkbox", { name: "Analog hiss" });
      for (const control of [hiss, screen.getByTestId("eq"), button("No Side B")]) {
        expect(main.contains(control)).toBe(true);
        expect(side.contains(control)).toBe(false);
      }
    });

    it("shows the status as PLAY, PAUSE and STOP in the telemetry", async () => {
      const { container } = renderDeck([track(1)]);
      expect(vfd("status", container)).toBe("STOP");
      fireEvent.click(button("Play"));
      await act(flush);
      act(() => h.cors.canPlay(200));
      expect(vfd("status", container)).toBe("PLAY");
      fireEvent.click(button("Pause"));
      expect(vfd("status", container)).toBe("PAUSE");
    });

    it("keeps one summary with the full title, and the title attribute on the cut line", () => {
      const long = makeTrack({
        track_id: "dz_9",
        title: "T".repeat(80),
        artist: "An artist whose name goes on and on and on and on",
        duration_sec: 200,
        playback: { type: "stream", url: "https://old.test/9.mp3" },
      });
      h = makeHarness([long]);
      render(<Player design={DEFAULT_TAPE_DESIGN} sideA={[long]} deps={h.deps} />);
      expect(screen.getAllByTestId("deck-summary")).toHaveLength(1);
      expect(summary()).toHaveTextContent("T".repeat(80));
      expect(document.querySelector(".vfd-title")).toHaveAttribute("title", "T".repeat(80));
    });
  });

  it("keeps every transport control reachable by its name, in a group", () => {
    renderDeck([track(1)]);
    expect(screen.getByRole("group", { name: "Transport" })).toBeInTheDocument();
    for (const name of ["Previous track", "Rewind", "Play", "Fast-forward", "Next track"]) {
      expect(button(name)).toBeInTheDocument();
      expect(button(name)).toHaveClass("deck-key");
    }
    expect(screen.queryByRole("button", { name: "Pause" })).not.toBeInTheDocument();
  });

  it("shows PLAY and latches the toggle through data-state, named Pause, while the tape runs", async () => {
    const { container } = renderDeck([track(1)]);
    expect(button("Play")).toHaveAttribute("data-state", "stopped");

    fireEvent.click(button("Play"));
    await act(flush);
    act(() => h.cors.canPlay(200));

    expect(button("Pause")).toHaveAttribute("data-state", "playing");
    expect(button("Pause")).not.toHaveAttribute("aria-pressed");
    expect(screen.queryByRole("button", { name: "Play" })).not.toBeInTheDocument();
    expect(container.querySelector(".vfd-glass")).toHaveTextContent("PLAY");
    expect(container.querySelector("[data-part='side-marker']")).toBeInTheDocument();
  });

  it("keeps the toggle latched as 'paused', named Play, while paused, and shows PAUSE", async () => {
    const { container } = renderDeck([track(1)]);
    fireEvent.click(button("Play"));
    await act(flush);
    act(() => h.cors.canPlay(200));

    fireEvent.click(button("Pause"));

    expect(button("Play")).toHaveAttribute("data-state", "paused");
    expect(button("Play")).not.toHaveAttribute("aria-pressed");
    expect(container.querySelector(".vfd-glass")).toHaveTextContent("PAUSE");
    expect(summary()).toHaveTextContent("paused");
  });

  it("latches Fast-forward while it is held, and shows FF", async () => {
    const { container } = renderDeck([track(1)]);
    fireEvent.click(button("Play"));
    await act(flush);
    act(() => h.cors.canPlay(200));

    fireEvent.pointerDown(button("Fast-forward"), { button: 0 });
    expect(button("Fast-forward")).toHaveAttribute("aria-pressed", "true");
    expect(container.querySelector(".vfd-glass")).toHaveTextContent("FF");

    fireEvent.pointerUp(button("Fast-forward"));
    expect(button("Fast-forward")).toHaveAttribute("aria-pressed", "false");
  });

  it("shows OFFLINE and lights the offline LED when there is no connection", () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    const { container } = renderDeck([track(1)]);
    expect(container.querySelector(".vfd-glass")).toHaveTextContent("OFFLINE");
    const led = Array.from(container.querySelectorAll(".deck-led")).find(
      (element) => element.textContent === "OFFLINE",
    );
    expect(led).toHaveAttribute("data-lit", "true");
    expect(button("Play")).toBeDisabled();
  });

  it("does not announce the clock: the summary and the display sit outside every live region", async () => {
    const { container } = renderDeck([track(1)]);
    fireEvent.click(button("Play"));
    await act(flush);
    act(() => h.cors.canPlay(200));

    const before = summary().textContent;
    act(() => h.cors.tick(5));
    expect(summary().textContent).not.toBe(before);
    expect(summary().closest(LIVE)).toBeNull();
    expect(container.querySelector(".deck-vfd")!.closest(LIVE)).toBeNull();
  });

  it("marks the side on the cassette label after a flip, and lights the matching LED", () => {
    vi.useFakeTimers();
    const { container } = renderDeck([track(1)], [track(11)]);
    const marker = () => container.querySelector("[data-part='side-marker']")!.textContent;
    expect(marker()).toBe("A");

    fireEvent.click(button("Flip to Side B"));
    // The deck is on Side B at once. The cassette finishes its turn after the animation.
    expect(button("Flip to Side A")).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(FLIP_DURATION_MS));

    expect(marker()).toBe("B");
    const lit = Array.from(container.querySelectorAll(".deck-led[data-lit='true']")).map(
      (element) => element.textContent,
    );
    expect(lit).toContain("B");
    expect(lit).not.toContain("A");
    expect(container.querySelector(".vfd-glass")).toHaveTextContent("B");
  });

  it("keeps the Flip button working while the cassette turns: the deck never waits for the animation", () => {
    vi.useFakeTimers();
    const { container } = renderDeck([track(1)], [track(11)]);

    fireEvent.click(button("Flip to Side B"));
    expect(deckSide()).toBe("B");
    // Mid-turn, the button is enabled and answers at once.
    fireEvent.click(button("Flip to Side A"));
    expect(deckSide()).toBe("A");
    fireEvent.click(button("Flip to Side B"));
    expect(deckSide()).toBe("B");

    act(() => void vi.advanceTimersByTime(FLIP_DURATION_MS * 3));
    expect(container.querySelector("[data-part='side-marker']")!.textContent).toBe("B");
    expect(container.querySelector("[data-testid='cassette-card']")).toHaveAttribute("data-flip", "idle");
  });

  it("hides the faceplate decoration from assistive technology", () => {
    const { container } = renderDeck([track(1)]);
    for (const element of container.querySelectorAll(".deck-screw, .deck-strip")) {
      expect(element).toHaveAttribute("aria-hidden", "true");
    }
  });
});
