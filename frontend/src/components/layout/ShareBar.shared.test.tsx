import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "../../domain/design";
import type { ShareableTape } from "../../share/payload";
import { ShareBar } from "./ShareBar";

const tape: ShareableTape = {
  format: "C-60",
  side_a: [{ track_id: "dz_1" }],
  side_b: [],
  design: DEFAULT_TAPE_DESIGN,
};

function renderBar(onShared = vi.fn()) {
  render(
    <ShareBar
      tape={tape}
      baseUrl="https://mixtape.test/app/"
      mobile={false}
      onOpenShare={() => {}}
      onShared={onShared}
      shareButtonRef={createRef<HTMLButtonElement>()}
    />,
  );
  return onShared;
}

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
});

describe("ShareBar: onShared", () => {
  it("reports copy_bar once after the link was copied", async () => {
    const user = userEvent.setup();
    const onShared = renderBar();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    const copy = screen.getByRole("button", { name: "Copy link" });
    await waitFor(() => expect(copy).toBeEnabled());

    await user.click(copy);

    await waitFor(() => expect(onShared).toHaveBeenCalledTimes(1));
    expect(onShared).toHaveBeenCalledWith("copy_bar");
  });

  it("reports nothing when the copy fails", async () => {
    const user = userEvent.setup();
    const onShared = renderBar();
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    Object.defineProperty(document, "execCommand", { value: vi.fn(() => false), configurable: true });
    const copy = screen.getByRole("button", { name: "Copy link" });
    await waitFor(() => expect(copy).toBeEnabled());

    await user.click(copy);

    expect(await screen.findByText(/couldn't copy/i)).toBeInTheDocument();
    expect(onShared).not.toHaveBeenCalled();
  });

  it("copies without a listener", async () => {
    const user = userEvent.setup();
    render(
      <ShareBar
        tape={tape}
        baseUrl="https://mixtape.test/app/"
        mobile={false}
        onOpenShare={() => {}}
        shareButtonRef={createRef<HTMLButtonElement>()}
      />,
    );
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    const copy = screen.getByRole("button", { name: "Copy link" });
    await waitFor(() => expect(copy).toBeEnabled());
    await user.click(copy);
    expect(await screen.findByText("Copied!")).toBeInTheDocument();
  });
});
