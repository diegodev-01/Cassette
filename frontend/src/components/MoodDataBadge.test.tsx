import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeTrack } from "../test/fixtures";
import { MoodDataBadge } from "./MoodDataBadge";

const FEATURES = { energy: 0.5, valence: 0.4, tempo: 120 };

describe("MoodDataBadge", () => {
  it("shows the visible text and the accessible text when the track has audio_features", () => {
    render(<MoodDataBadge track={makeTrack({ audio_features: FEATURES })} />);
    expect(screen.getByText("Mood data")).toBeVisible();
    expect(screen.getByText("Has mood data")).toBeInTheDocument();
    expect(screen.getByText("Mood data")).toHaveAttribute("aria-hidden", "true");
  });

  it("shows when every feature is 0, which is still data", () => {
    render(<MoodDataBadge track={makeTrack({ audio_features: { energy: 0, valence: 0, tempo: 60 } })} />);
    expect(screen.getByText("Has mood data")).toBeInTheDocument();
  });

  it("shows nothing when audio_features is null", () => {
    const { container } = render(<MoodDataBadge track={makeTrack({ audio_features: null })} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows nothing when audio_features is missing from an old cached track", () => {
    const old = { ...makeTrack(), audio_features: undefined } as unknown as ReturnType<typeof makeTrack>;
    const { container } = render(<MoodDataBadge track={old} />);
    expect(container).toBeEmptyDOMElement();
  });
});
