import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Tabs } from "./Tabs";

const TABS = [
  { id: "a", label: "Side A", panel: <input aria-label="Search" /> },
  { id: "b", label: "Side B", panel: <p>Side B content</p> },
  { id: "studio", label: "Studio", panel: <p>Studio content</p> },
];

const tab = (name: string) => screen.getByRole("tab", { name });

describe("Tabs", () => {
  it("renders a tablist, tabs and tabpanels with the ARIA wiring", () => {
    render(<Tabs label="Workbench" tabs={TABS} />);

    expect(screen.getByRole("tablist", { name: "Workbench" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    for (const name of ["Side A", "Side B", "Studio"]) {
      const element = tab(name);
      const panelId = element.getAttribute("aria-controls")!;
      const panel = document.getElementById(panelId)!;
      expect(panel).toHaveAttribute("role", "tabpanel");
      expect(panel).toHaveAttribute("aria-labelledby", element.id);
    }
  });

  it("selects the first tab by default, or defaultValue", () => {
    const { unmount } = render(<Tabs label="Workbench" tabs={TABS} />);
    expect(tab("Side A")).toHaveAttribute("aria-selected", "true");
    expect(tab("Side B")).toHaveAttribute("aria-selected", "false");
    unmount();

    render(<Tabs label="Workbench" tabs={TABS} defaultValue="b" />);
    expect(tab("Side B")).toHaveAttribute("aria-selected", "true");
  });

  it("puts only the selected tab in the Tab order (roving tabindex)", () => {
    render(<Tabs label="Workbench" tabs={TABS} defaultValue="b" />);
    expect(tab("Side A")).toHaveAttribute("tabindex", "-1");
    expect(tab("Side B")).toHaveAttribute("tabindex", "0");
    expect(tab("Studio")).toHaveAttribute("tabindex", "-1");
  });

  it("keeps inactive panels mounted but hidden", () => {
    render(<Tabs label="Workbench" tabs={TABS} />);
    const panels = document.querySelectorAll("[role='tabpanel']");
    expect(panels).toHaveLength(3);
    expect(panels[0]).not.toHaveAttribute("hidden");
    expect(panels[1]).toHaveAttribute("hidden");
    expect(panels[2]).toHaveAttribute("hidden");
    expect(screen.getByText("Side B content")).toBeInTheDocument();
    // Hidden panels are out of the accessibility tree.
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
  });

  it("preserves the state of a panel while another tab is active", async () => {
    const user = userEvent.setup();
    render(<Tabs label="Workbench" tabs={TABS} />);
    await user.type(screen.getByRole("textbox", { name: "Search" }), "bowie");
    await user.click(tab("Side B"));
    expect(screen.queryByRole("textbox", { name: "Search" })).not.toBeInTheDocument();
    await user.click(tab("Side A"));
    expect(screen.getByRole("textbox", { name: "Search" })).toHaveValue("bowie");
  });

  it("selects a tab on click", async () => {
    const user = userEvent.setup();
    render(<Tabs label="Workbench" tabs={TABS} />);
    await user.click(tab("Studio"));
    expect(tab("Studio")).toHaveAttribute("aria-selected", "true");
    expect(tab("Side A")).toHaveAttribute("aria-selected", "false");
    expect(within(screen.getByRole("tabpanel")).getByText("Studio content")).toBeInTheDocument();
  });

  it("ArrowRight and ArrowLeft move focus and activate the tab, wrapping around", async () => {
    const user = userEvent.setup();
    render(<Tabs label="Workbench" tabs={TABS} />);
    tab("Side A").focus();

    await user.keyboard("{ArrowRight}");
    expect(tab("Side B")).toHaveFocus();
    expect(tab("Side B")).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(tab("Side A")).toHaveFocus();
    expect(tab("Side A")).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowLeft}");
    expect(tab("Studio")).toHaveFocus();
    expect(tab("Studio")).toHaveAttribute("aria-selected", "true");
  });

  it("Home and End go to the first and last tab", async () => {
    const user = userEvent.setup();
    render(<Tabs label="Workbench" tabs={TABS} defaultValue="b" />);
    tab("Side B").focus();

    await user.keyboard("{End}");
    expect(tab("Studio")).toHaveFocus();
    expect(tab("Studio")).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{Home}");
    expect(tab("Side A")).toHaveFocus();
    expect(tab("Side A")).toHaveAttribute("aria-selected", "true");
  });

  it("moves the Tab stop to the new tab, so Tab leaves the list into the panel", async () => {
    const user = userEvent.setup();
    render(<Tabs label="Workbench" tabs={TABS} />);
    tab("Side A").focus();
    await user.keyboard("{ArrowRight}");
    expect(tab("Side B")).toHaveAttribute("tabindex", "0");
    expect(tab("Side A")).toHaveAttribute("tabindex", "-1");
  });

  it("works as a controlled component and reports changes", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    function Controlled() {
      const [value, setValue] = useState("a");
      return (
        <>
          <button type="button" onClick={() => setValue("studio")}>
            Outside
          </button>
          <Tabs
            label="Workbench"
            tabs={TABS}
            value={value}
            onValueChange={(id) => {
              onValueChange(id);
              setValue(id);
            }}
          />
        </>
      );
    }
    render(<Controlled />);
    await user.click(screen.getByRole("button", { name: "Outside" }));
    expect(tab("Studio")).toHaveAttribute("aria-selected", "true");
    await user.click(tab("Side B"));
    expect(onValueChange).toHaveBeenCalledWith("b");
    expect(tab("Side B")).toHaveAttribute("aria-selected", "true");
  });

  it("can hide the tab list while the panels keep their labels", () => {
    render(<Tabs label="Workbench" tabs={TABS} showTabList={false} />);
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.getByRole("tabpanel", { name: "Side A" })).toBeInTheDocument();
  });
});

describe("Tabs indicator", () => {
  const indicator = () => screen.getByTestId("tab-indicator");

  function stubMotion(reduce: boolean) {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: reduce, addEventListener: () => {}, removeEventListener: () => {} })),
    );
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is off by default", () => {
    render(<Tabs label="Workbench" tabs={TABS} />);
    expect(screen.queryByTestId("tab-indicator")).not.toBeInTheDocument();
  });

  it("is one decorative bar, as wide as one tab, under the selected tab", () => {
    stubMotion(false);
    render(<Tabs label="Workbench" tabs={TABS} indicator defaultValue="b" />);
    expect(indicator()).toHaveAttribute("aria-hidden", "true");
    expect(indicator().style.width).toBe(`${100 / 3}%`);
    expect(indicator().style.transform).toBe("translateX(100%)");
    // It is not a tab, and not a tab stop.
    expect(screen.getAllByRole("tab")).toHaveLength(3);
  });

  it("slides with a transform to the tab that is selected", async () => {
    stubMotion(false);
    const user = userEvent.setup();
    render(<Tabs label="Workbench" tabs={TABS} indicator />);
    expect(indicator().style.transform).toBe("translateX(0%)");

    await user.click(tab("Studio"));
    expect(indicator().style.transform).toBe("translateX(200%)");

    tab("Studio").focus();
    await user.keyboard("{ArrowLeft}");
    expect(indicator().style.transform).toBe("translateX(100%)");
  });

  it("is the same element after a change, so the slide is a transition and not a redraw", async () => {
    stubMotion(false);
    const user = userEvent.setup();
    render(<Tabs label="Workbench" tabs={TABS} indicator />);
    const before = indicator();
    await user.click(tab("Side B"));
    expect(indicator()).toBe(before);
  });

  it("carries the transition class, and drops it with prefers-reduced-motion", () => {
    stubMotion(false);
    const { unmount } = render(<Tabs label="Workbench" tabs={TABS} indicator />);
    expect(indicator()).toHaveClass("ui-tab-indicator", "ui-tab-indicator-motion");
    unmount();

    stubMotion(true);
    render(<Tabs label="Workbench" tabs={TABS} indicator />);
    expect(indicator()).toHaveClass("ui-tab-indicator");
    expect(indicator()).not.toHaveClass("ui-tab-indicator-motion");
  });

  it("is left out when the tab list is hidden", () => {
    render(<Tabs label="Workbench" tabs={TABS} indicator showTabList={false} />);
    expect(screen.queryByTestId("tab-indicator")).not.toBeInTheDocument();
  });
});
