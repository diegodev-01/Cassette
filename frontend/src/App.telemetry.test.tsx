import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "./App";
import { openLibrary } from "./test/console";
import { clearPrivacySignals, setPrivacySignals } from "./test/privacySignals";

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  clearPrivacySignals();
});

describe("App: the telemetry switch", () => {
  it("is in the Library drawer, on by default, with the disclosure", async () => {
    const user = userEvent.setup();
    render(<App />);
    const library = await openLibrary(user);

    expect(library.getByRole("checkbox", { name: "Share anonymous usage data" })).toBeChecked();
    expect(library.getByText(/we record track ids and anonymous settings/i)).toBeInTheDocument();
  });

  it("saves the choice, and the drawer shows it the next time", async () => {
    const user = userEvent.setup();
    const first = render(<App />);
    await user.click((await openLibrary(user)).getByRole("checkbox", { name: "Share anonymous usage data" }));
    expect(window.localStorage.getItem("mixtape:telemetry")).toBe("0");
    first.unmount();

    render(<App />);
    expect(
      (await openLibrary(user)).getByRole("checkbox", { name: "Share anonymous usage data" }),
    ).not.toBeChecked();
  });

  it("shows off and disabled in the drawer when the browser sends a privacy signal", async () => {
    setPrivacySignals({ gpc: true });
    const user = userEvent.setup();
    render(<App />);
    const library = await openLibrary(user);

    const toggle = library.getByRole("checkbox", { name: "Share anonymous usage data" });
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
    expect(library.getByText("Your browser's privacy setting is on.")).toBeInTheDocument();
  });
});
