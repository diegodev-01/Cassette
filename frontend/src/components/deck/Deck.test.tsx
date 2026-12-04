import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "../../domain/design";
import { flush, makeHarness, type PlayerHarness } from "../../test/fakeAudio";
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
    for (const text of ["A", "01", "00:05", "-03:15", "C-60", "PLAY"]) {
      expect(glass).toHaveTextContent(text);
    }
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
    expect(glass).toHaveTextContent("01");
    expect(summary()).toHaveTextContent("side A, track 1, C-60, stopped");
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
    expect(screen.getByText("Side B", { selector: "p" })).toBeInTheDocument();
    // Mid-turn, the button is enabled and answers at once.
    fireEvent.click(button("Flip to Side A"));
    expect(screen.getByText("Side A", { selector: "p" })).toBeInTheDocument();
    fireEvent.click(button("Flip to Side B"));
    expect(screen.getByText("Side B", { selector: "p" })).toBeInTheDocument();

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
