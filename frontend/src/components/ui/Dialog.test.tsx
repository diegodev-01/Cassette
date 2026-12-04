import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog, DIALOG_TRANSITION_MS, type DialogProps } from "./Dialog";

type HarnessProps = Partial<Omit<DialogProps, "open" | "onClose" | "children">> & {
  withInitialFocus?: boolean;
  empty?: boolean;
};

function Harness({ withInitialFocus, empty, ...props }: HarnessProps) {
  const [open, setOpen] = useState(false);
  const second = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open dialog
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Settings"
        initialFocus={withInitialFocus ? second : undefined}
        {...props}
      >
        {!empty && (
          <>
            <button type="button">First</button>
            <button type="button" ref={second}>
              Second
            </button>
            <button type="button">Last</button>
          </>
        )}
      </Dialog>
    </>
  );
}

/** The outer dialog has a button that opens an inner confirm dialog. */
function Nested() {
  const [outer, setOuter] = useState(false);
  const [inner, setInner] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOuter(true)}>
        Open outer
      </button>
      <Dialog open={outer} onClose={() => setOuter(false)} title="Outer">
        <button type="button" onClick={() => setInner(true)}>
          Delete
        </button>
        <Dialog open={inner} onClose={() => setInner(false)} title="Sure?">
          <button type="button">Cancel</button>
          <button type="button">Confirm</button>
        </Dialog>
      </Dialog>
    </>
  );
}

function mockReducedMotion(reduced: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reduced && query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

const dialog = (name?: string) => screen.getByRole("dialog", name ? { name } : undefined);
const openButton = () => screen.getByRole("button", { name: "Open dialog" });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.style.overflow = "";
});

describe("Dialog structure", () => {
  it("renders nothing while closed", () => {
    render(<Harness />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("has the dialog role, aria-modal and a name from its title", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(openButton());

    const panel = dialog("Settings");
    expect(panel).toHaveAttribute("aria-modal", "true");
    expect(panel).not.toHaveAttribute("aria-describedby");
  });

  it("describes itself with its description when one is given", async () => {
    const user = userEvent.setup();
    render(<Harness description="Pick what you want." />);
    await user.click(openButton());
    expect(dialog()).toHaveAccessibleDescription("Pick what you want.");
  });

  it("renders in a portal on document.body, outside the app container", async () => {
    const user = userEvent.setup();
    const { container } = render(<Harness />);
    await user.click(openButton());
    expect(container.contains(dialog())).toBe(false);
    expect(document.body.contains(dialog())).toBe(true);
  });

  it.each(["modal", "sheet", "drawer"] as const)("marks the %s variant for CSS", async (variant) => {
    const user = userEvent.setup();
    render(<Harness variant={variant} />);
    await user.click(openButton());
    expect(dialog().closest(".ui-dialog-layer")).toHaveAttribute("data-variant", variant);
  });

  it("marks a full-height sheet only for the sheet variant", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness variant="sheet" fullHeight />);
    await user.click(openButton());
    expect(dialog().closest(".ui-dialog-layer")).toHaveAttribute("data-full", "true");
    unmount();

    render(<Harness variant="drawer" fullHeight />);
    await user.click(openButton());
    expect(dialog().closest(".ui-dialog-layer")).not.toHaveAttribute("data-full");
  });
});

describe("Dialog focus", () => {
  it("moves focus to the first focusable element of the body on open", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(openButton());
    expect(screen.getByRole("button", { name: "First" })).toHaveFocus();
  });

  it("moves focus to initialFocus when it is given", async () => {
    const user = userEvent.setup();
    render(<Harness withInitialFocus />);
    await user.click(openButton());
    expect(screen.getByRole("button", { name: "Second" })).toHaveFocus();
  });

  it("falls back to the close button when the body has nothing to focus", async () => {
    const user = userEvent.setup();
    render(<Harness empty />);
    await user.click(openButton());
    expect(within(dialog()).getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("traps Tab: from the last element it goes to the first", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(openButton());

    await user.tab();
    expect(screen.getByRole("button", { name: "Second" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Last" })).toHaveFocus();
    await user.tab();
    // Wraps to the first focusable element of the dialog, which is the close button.
    expect(within(dialog()).getByRole("button", { name: "Close" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "First" })).toHaveFocus();
    expect(openButton()).not.toHaveFocus();
  });

  it("traps Shift+Tab: from the first element it goes to the last", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(openButton());

    await user.tab({ shift: true });
    expect(within(dialog()).getByRole("button", { name: "Close" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Last" })).toHaveFocus();
    expect(openButton()).not.toHaveFocus();
  });

  it("keeps focus on the dialog when it has nothing else to focus", async () => {
    const user = userEvent.setup();
    render(<Harness empty />);
    await user.click(openButton());
    await user.tab();
    expect(within(dialog()).getByRole("button", { name: "Close" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(within(dialog()).getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("returns focus to the opener on close", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(openButton());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(openButton()).toHaveFocus();
  });

  it("returns focus to the opener after the close button too", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(openButton());
    await user.click(within(dialog()).getByRole("button", { name: "Close" }));
    expect(openButton()).toHaveFocus();
  });
});

describe("Dialog focus with radio groups", () => {
  // A radio group is one Tab stop (the checked radio), so the trap must count it as one. The
  // last radio in the DOM here is NOT the checked one, so it is never reached with Tab.
  function Radios() {
    const [open, setOpen] = useState(false);
    const [value, setValue] = useState("a");
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open dialog
        </button>
        <Dialog open={open} onClose={() => setOpen(false)} title="Pick">
          <button type="button">Before</button>
          {["a", "b", "c"].map((id) => (
            <label key={id}>
              <input type="radio" name="letters" checked={value === id} onChange={() => setValue(id)} />
              {id}
            </label>
          ))}
        </Dialog>
      </>
    );
  }

  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    render(<Radios />);
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    return screen.findByRole("dialog", { name: "Pick" });
  };

  it("wraps Tab from the group's checked radio back to the first control", async () => {
    const user = userEvent.setup();
    const dialog = await open(user);
    const inside = within(dialog);
    inside.getByRole("button", { name: "Before" }).focus();
    await user.tab();
    expect(inside.getByRole("radio", { name: "a" })).toHaveFocus();
    // "c" is the last element in the DOM, but "a" is the last Tab stop. Tab must wrap, not leave.
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    expect(inside.getByRole("button", { name: /close/i })).toHaveFocus();
  });

  it("wraps Shift+Tab from the first control to the group's checked radio", async () => {
    const user = userEvent.setup();
    const dialog = await open(user);
    const inside = within(dialog);
    inside.getByRole("button", { name: /close/i }).focus();
    await user.tab({ shift: true });
    expect(inside.getByRole("radio", { name: "a" })).toHaveFocus();
  });

  it("never lets focus leave the dialog however many times Tab is pressed", async () => {
    const user = userEvent.setup();
    const dialog = await open(user);
    for (let i = 0; i < 12; i += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    for (let i = 0; i < 12; i += 1) {
      await user.tab({ shift: true });
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });

  it("treats a group with nothing checked as one stop, on its first radio", async () => {
    const user = userEvent.setup();
    render(
      <Dialog open onClose={() => undefined} title="None">
        <input type="radio" name="g" aria-label="one" />
        <input type="radio" name="g" aria-label="two" />
      </Dialog>,
    );
    const dialog = await screen.findByRole("dialog", { name: "None" });
    const inside = within(dialog);
    expect(inside.getByRole("radio", { name: "one" })).toHaveFocus();
    // "two" is the last in the DOM but not a Tab stop: Tab from "one" must wrap, not leave.
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("Dialog closing", () => {
  it("closes on Escape", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(openButton());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("closes on a backdrop click when dismissible", async () => {
    const user = userEvent.setup();
    render(<Harness dismissible />);
    await user.click(openButton());
    await user.click(document.querySelector("[data-ui='dialog-backdrop']")!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("ignores a backdrop click when not dismissible", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(openButton());
    await user.click(document.querySelector("[data-ui='dialog-backdrop']")!);
    expect(dialog()).toBeInTheDocument();
  });

  it("does not close for a click inside the panel", async () => {
    const user = userEvent.setup();
    render(<Harness dismissible />);
    await user.click(openButton());
    await user.click(screen.getByRole("button", { name: "First" }));
    expect(dialog()).toBeInTheDocument();
  });

  it("closes with the close button", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(openButton());
    await user.click(within(dialog()).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

describe("Dialog background", () => {
  it("makes the app inert and locks scroll while open, and restores both on close", async () => {
    const user = userEvent.setup();
    const { container } = render(<Harness />);
    document.body.style.overflow = "scroll";
    expect(container).not.toHaveAttribute("inert");

    await user.click(openButton());
    expect(container).toHaveAttribute("inert");
    expect(document.body.style.overflow).toBe("hidden");
    // The dialog itself is not inert.
    expect(dialog().closest(".ui-dialog-layer")).not.toHaveAttribute("inert");

    await user.keyboard("{Escape}");
    expect(container).not.toHaveAttribute("inert");
    expect(document.body.style.overflow).toBe("scroll");
  });

  it("leaves an element marked data-inert-exempt live, such as the toast region", async () => {
    const user = userEvent.setup();
    const exempt = document.createElement("div");
    exempt.setAttribute("data-inert-exempt", "");
    document.body.appendChild(exempt);
    try {
      render(<Harness />);
      await user.click(openButton());
      expect(exempt).not.toHaveAttribute("inert");
    } finally {
      exempt.remove();
    }
  });

  it("does not remove an inert attribute it did not set", async () => {
    const user = userEvent.setup();
    const other = document.createElement("div");
    other.setAttribute("inert", "");
    document.body.appendChild(other);
    try {
      render(<Harness />);
      await user.click(openButton());
      await user.keyboard("{Escape}");
      expect(other).toHaveAttribute("inert");
    } finally {
      other.remove();
    }
  });

  it("restores the background when it is unmounted while open", async () => {
    const user = userEvent.setup();
    const { container, unmount } = render(<Harness />);
    await user.click(openButton());
    expect(container).toHaveAttribute("inert");
    unmount();
    expect(container).not.toHaveAttribute("inert");
    expect(document.body.style.overflow).toBe("");
  });
});

describe("Nested dialogs", () => {
  it("keeps only the top dialog live, and Escape closes one level at a time", async () => {
    const user = userEvent.setup();
    const { container } = render(<Nested />);
    await user.click(screen.getByRole("button", { name: "Open outer" }));
    const outer = dialog("Outer");
    const outerLayer = outer.closest(".ui-dialog-layer")!;
    expect(outerLayer).not.toHaveAttribute("inert");

    await user.click(within(outer).getByRole("button", { name: "Delete" }));
    const inner = dialog("Sure?");
    expect(inner.closest(".ui-dialog-layer")).not.toHaveAttribute("inert");
    expect(outerLayer).toHaveAttribute("inert");
    expect(container).toHaveAttribute("inert");
    expect(within(inner).getByRole("button", { name: "Cancel" })).toHaveFocus();

    // Escape closes the inner dialog only.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sure?" })).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "Outer" })).toBeInTheDocument();
    expect(outerLayer).not.toHaveAttribute("inert");
    expect(container).toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus();
    expect(document.body.style.overflow).toBe("hidden");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(container).not.toHaveAttribute("inert");
    expect(document.body.style.overflow).toBe("");
    expect(screen.getByRole("button", { name: "Open outer" })).toHaveFocus();
  });

  it("traps Tab inside the inner dialog only", async () => {
    const user = userEvent.setup();
    render(<Nested />);
    await user.click(screen.getByRole("button", { name: "Open outer" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    const inner = within(dialog("Sure?"));
    expect(inner.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.tab();
    expect(inner.getByRole("button", { name: "Confirm" })).toHaveFocus();
    await user.tab();
    expect(inner.getByRole("button", { name: "Close" })).toHaveFocus();
    await user.tab();
    expect(inner.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });
});

describe("Dialog motion", () => {
  it("animates with a transition class and unmounts after the transition", async () => {
    mockReducedMotion(false);
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(openButton());
    expect(dialog()).toHaveClass("ui-dialog-motion");
    expect(document.querySelector("[data-ui='dialog-backdrop']")).toHaveClass("ui-dialog-motion");
    expect(dialog().closest(".ui-dialog-layer")).toHaveAttribute("data-state", "open");

    await user.keyboard("{Escape}");
    // Still in the DOM for the close transition, marked closed and not interactive.
    const layer = dialog().closest(".ui-dialog-layer")!;
    expect(layer).toHaveAttribute("data-state", "closed");
    expect(dialog()).toHaveAttribute("inert");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument(), {
      timeout: DIALOG_TRANSITION_MS * 5,
    });
  });

  it("has no transition class and unmounts at once with prefers-reduced-motion", async () => {
    mockReducedMotion(true);
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(openButton());
    expect(dialog()).not.toHaveClass("ui-dialog-motion");
    expect(document.querySelector("[data-ui='dialog-backdrop']")).not.toHaveClass("ui-dialog-motion");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
