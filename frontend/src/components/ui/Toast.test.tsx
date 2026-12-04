import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "./Dialog";
import { TOAST_DURATION_MS, ToastProvider, useToast, type ToastOptions } from "./Toast";

function Notifier({ text, options }: { text: string; options?: ToastOptions }) {
  const toast = useToast();
  return (
    <button type="button" onClick={() => toast?.notify(text, options)}>
      Notify {text}
    </button>
  );
}

const region = () => screen.getByRole("status", { name: "Notifications" });

afterEach(() => {
  vi.useRealTimers();
});

describe("ToastProvider", () => {
  it("renders one polite status region from the first render, even with no toast", () => {
    render(
      <ToastProvider>
        <p>app</p>
      </ToastProvider>,
    );
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(region()).toHaveAttribute("aria-live", "polite");
    expect(region()).toBeEmptyDOMElement();
    expect(document.querySelectorAll("[data-ui='toast-region']")).toHaveLength(1);
  });

  it("puts the region in document.body, outside the app container", () => {
    const { container } = render(
      <ToastProvider>
        <p>app</p>
      </ToastProvider>,
    );
    expect(container.contains(region())).toBe(false);
    expect(document.body.contains(region())).toBe(true);
  });

  it("shows a message in the same region, and never as an alert", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Notifier text="Saved" />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Notify Saved" }));
    expect(region()).toHaveTextContent("Saved");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("replaces a toast that has the same key, and stacks the others", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Notifier text="Loading" options={{ key: "library" }} />
        <Notifier text="Loaded" options={{ key: "library" }} />
        <Notifier text="Other" />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Notify Loading" }));
    await user.click(screen.getByRole("button", { name: "Notify Other" }));
    await user.click(screen.getByRole("button", { name: "Notify Loaded" }));
    expect(region()).not.toHaveTextContent("Loading");
    expect(region()).toHaveTextContent("Loaded");
    expect(region()).toHaveTextContent("Other");
  });

  it("announces the same message again as a new element", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Notifier text="Saved" options={{ key: "library" }} />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Notify Saved" }));
    const first = region().firstElementChild;
    await user.click(screen.getByRole("button", { name: "Notify Saved" }));
    expect(region().children).toHaveLength(1);
    expect(region().firstElementChild).not.toBe(first);
  });

  it("keeps at most three toasts", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        {["a", "b", "c", "d"].map((text) => (
          <Notifier key={text} text={text} />
        ))}
      </ToastProvider>,
    );
    for (const text of ["a", "b", "c", "d"]) {
      await user.click(screen.getByRole("button", { name: `Notify ${text}` }));
    }
    expect(region().children).toHaveLength(3);
    expect(region()).not.toHaveTextContent("a");
    expect(region()).toHaveTextContent("d");
  });

  it("dismisses a toast after its time", () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <Notifier text="Saved" />
      </ToastProvider>,
    );
    act(() => screen.getByRole("button", { name: "Notify Saved" }).click());
    expect(region()).toHaveTextContent("Saved");
    act(() => void vi.advanceTimersByTime(TOAST_DURATION_MS + 1));
    expect(region()).toBeEmptyDOMElement();
  });

  it("stays live while a dialog is open, so a notice raised in the dialog is read", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Dialog open onClose={() => undefined} title="Library">
          <Notifier text="Deleted" />
        </Dialog>
      </ToastProvider>,
    );
    const host = document.querySelector("[data-ui='toast-region']")!;
    expect(host).not.toHaveAttribute("inert");
    await user.click(screen.getByRole("button", { name: "Notify Deleted" }));
    expect(region()).toHaveTextContent("Deleted");
  });

  it("is null outside a provider, so a component can fall back to its own notice", () => {
    let api: ReturnType<typeof useToast> | undefined;
    function Probe() {
      api = useToast();
      return null;
    }
    render(<Probe />);
    expect(api).toBeNull();
  });
});

describe("Toast motion", () => {
  function stubMotion(reduce: boolean) {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: reduce, addEventListener: () => {}, removeEventListener: () => {} })),
    );
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("gives a toast the slide-in class", async () => {
    stubMotion(false);
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Notifier text="Saved" />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Notify Saved" }));
    expect(screen.getByText("Saved")).toHaveClass("ui-toast", "ui-toast-motion");
  });

  it("leaves the slide-in class off with prefers-reduced-motion", async () => {
    stubMotion(true);
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Notifier text="Saved" />
      </ToastProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Notify Saved" }));
    expect(screen.getByText("Saved")).toHaveClass("ui-toast");
    expect(screen.getByText("Saved")).not.toHaveClass("ui-toast-motion");
  });
});
