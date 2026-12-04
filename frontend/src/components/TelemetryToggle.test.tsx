import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readStoredTelemetry, writeStoredTelemetry } from "../storage/telemetryPreference";
import { clearPrivacySignals, setPrivacySignals } from "../test/privacySignals";
import { TelemetryToggle } from "./TelemetryToggle";

const DISCLOSURE =
  "Helps improve recommendations. We record track IDs and anonymous settings, never your IP, names, titles, or contact info.";

const toggle = () => screen.getByRole("checkbox", { name: "Share anonymous usage data" });

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  clearPrivacySignals();
});

describe("TelemetryToggle", () => {
  it("is a named checkbox, on by default, with the disclosure under it", () => {
    render(<TelemetryToggle />);
    expect(toggle()).toBeChecked();
    expect(toggle()).toBeEnabled();
    expect(screen.getByText(DISCLOSURE)).toBeInTheDocument();
    expect(toggle()).toHaveAccessibleDescription(DISCLOSURE);
  });

  it("turns off and on from the keyboard, and keeps the choice", async () => {
    const user = userEvent.setup();
    render(<TelemetryToggle />);

    await user.tab();
    expect(toggle()).toHaveFocus();
    await user.keyboard(" ");
    expect(toggle()).not.toBeChecked();
    expect(readStoredTelemetry()).toBe(false);
    expect(window.localStorage.getItem("mixtape:telemetry")).toBe("0");

    await user.keyboard(" ");
    expect(toggle()).toBeChecked();
    expect(readStoredTelemetry()).toBe(true);
  });

  it("starts off when the user turned it off earlier", () => {
    writeStoredTelemetry(false);
    render(<TelemetryToggle />);
    expect(toggle()).not.toBeChecked();
    expect(toggle()).toBeEnabled();
  });

  it.each([
    ["Global Privacy Control", { gpc: true }],
    ["Do Not Track", { dnt: "1" as const }],
  ])("shows off and disabled, with the reason, under %s", async (_name, signal) => {
    setPrivacySignals(signal);
    writeStoredTelemetry(true);
    const user = userEvent.setup();
    render(<TelemetryToggle />);

    expect(toggle()).not.toBeChecked();
    expect(toggle()).toBeDisabled();
    expect(screen.getByText("Your browser's privacy setting is on.")).toBeInTheDocument();
    expect(toggle()).toHaveAccessibleDescription(
      `${DISCLOSURE} Your browser's privacy setting is on.`,
    );

    await user.click(toggle());
    expect(toggle()).not.toBeChecked();
    expect(window.localStorage.getItem("mixtape:telemetry")).toBe("1");
  });

  it("shows no reason when the browser sends no signal", () => {
    render(<TelemetryToggle />);
    expect(screen.queryByText(/privacy setting is on/i)).not.toBeInTheDocument();
  });
});
