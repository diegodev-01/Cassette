import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useReducer } from "react";
import { describe, expect, it } from "vitest";
import { DEFAULT_TAPE_DESIGN, DESIGN_LIMITS, SHELL_STYLES, type TapeDesign } from "../../domain/design";
import { designReducer } from "../../state/designReducer";
import { INKS } from "../../themes/ink";
import { SHELL_THEMES } from "../../themes/shell";
import { TYPOGRAPHIES } from "../../themes/typography";
import { StudioPanel } from "./StudioPanel";

/** The cassette turns over in 650 ms. Waiting for it gets a longer limit than the 1 s default. */
const FLIP_WAIT = 4000;

/** The Studio on a real design reducer, with the design on screen so tests can read it. */
let latest: TapeDesign = DEFAULT_TAPE_DESIGN;

function Harness({ preview = true }: { preview?: boolean }) {
  const [design, dispatch] = useReducer(designReducer, DEFAULT_TAPE_DESIGN);
  latest = design;
  return <StudioPanel design={design} designDispatch={dispatch} preview={preview} />;
}

const section = (name: "Shell" | "Label" | "Text") => screen.getByRole("tab", { name });
const preview = () => within(screen.getByTestId("studio-preview"));
const previewCassette = () => screen.getByTestId("studio-preview").querySelector("svg[data-template]")!;

async function open(name: "Shell" | "Label" | "Text", user: ReturnType<typeof userEvent.setup>) {
  await user.click(section(name));
}

describe("StudioPanel: structure", () => {
  it("is a labelled region with three section tabs, starting on Shell", () => {
    render(<Harness />);
    expect(screen.getByRole("region", { name: "Studio" })).toBeInTheDocument();
    const list = screen.getByRole("tablist", { name: "Studio sections" });
    expect(within(list).getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Shell",
      "Label",
      "Text",
    ]);
    expect(section("Shell")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Shell" })).toBeInTheDocument();
  });

  it("has no Apply button: changes are live", () => {
    render(<Harness />);
    expect(screen.queryByRole("button", { name: /apply|save|done/i })).not.toBeInTheDocument();
  });

  it("shows the live preview when asked, and not otherwise", () => {
    const { unmount } = render(<Harness preview={false} />);
    expect(screen.queryByTestId("studio-preview")).not.toBeInTheDocument();
    unmount();
    render(<Harness />);
    expect(screen.getByTestId("studio-preview")).toBeInTheDocument();
    expect(preview().getByText("J-Card preview")).toBeInTheDocument();
  });

  it("switches sections with the arrow keys, Home and End", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    section("Shell").focus();
    await user.keyboard("{ArrowRight}");
    expect(section("Label")).toHaveFocus();
    expect(section("Label")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{End}");
    expect(section("Text")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowRight}");
    expect(section("Shell")).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{ArrowLeft}");
    expect(section("Text")).toHaveAttribute("aria-selected", "true");
  });

  it("keeps what was typed in a section when another one is open", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    await user.type(screen.getByRole("textbox", { name: "Spine text" }), "Summer");
    await open("Shell", user);
    await open("Text", user);
    expect(screen.getByRole("textbox", { name: "Spine text" })).toHaveValue("Summer");
  });
});

describe("StudioPanel: Shell section", () => {
  it("offers one swatch per finish, each a drawing of the cassette and not a colour box", () => {
    render(<Harness />);
    const group = screen.getByRole("group", { name: "Cassette shell" });
    const swatches = group.querySelectorAll("[data-swatch]");
    expect(swatches).toHaveLength(SHELL_STYLES.length);
    for (const id of SHELL_STYLES) {
      const swatch = group.querySelector(`[data-swatch="${id}"]`)!;
      // The real cassette drawing: a shell, a label, a tape window and two reels.
      expect(swatch.querySelector("svg [data-part='shell']"), id).not.toBeNull();
      expect(swatch.querySelector("svg [data-part='label']"), id).not.toBeNull();
      expect(swatch.querySelectorAll("svg [data-part='reel']"), id).toHaveLength(2);
      // The drawing is decorative.
      expect(swatch.querySelector("svg")!.closest("[aria-hidden='true']"), id).not.toBeNull();
    }
  });

  it("draws each swatch in its own finish", () => {
    render(<Harness />);
    const group = screen.getByRole("group", { name: "Cassette shell" });
    for (const id of SHELL_STYLES) {
      const body = group.querySelector(`[data-swatch="${id}"] [data-part='shell'] path`)!;
      expect(body.getAttribute("stroke"), id).toBe(SHELL_THEMES[id].finish.edge);
    }
  });

  it("names each swatch and describes its finish", () => {
    render(<Harness />);
    for (const id of SHELL_STYLES) {
      const radio = screen.getByRole("radio", { name: SHELL_THEMES[id].label });
      expect(radio).toHaveAccessibleDescription(SHELL_THEMES[id].description);
    }
    expect(screen.getByRole("radio", { name: "Clear plastic 90s" })).toHaveAccessibleDescription(
      "Clear smoky acrylic",
    );
  });

  it("picks a shell and the preview follows at once", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(preview().getByText(/Clear plastic 90s shell/)).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Gold Edition" }));
    expect(latest.shell).toBe("gold");
    expect(screen.getByRole("radio", { name: "Gold Edition" })).toBeChecked();
    expect(preview().getByText(/Gold Edition shell/)).toBeInTheDocument();
  });

  it("moves and selects with the arrow keys, one Tab stop for the group", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Harness />
        <button type="button">after</button>
      </>,
    );
    await user.click(section("Shell"));
    // Tab from the section tab: the preview side radios come first, then the tab panel's radios.
    const first = screen.getByRole("radio", { name: "Clear plastic 90s" });
    first.focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Matte black" })).toHaveFocus();
    expect(latest.shell).toBe("matte_black");
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("radio", { name: "Bone white" })).toBeChecked();
    expect(latest.shell).toBe("bone_white");
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "Clear plastic 90s" })).toBeChecked();
    await user.keyboard("{ArrowLeft}");
    // Wraps to the last finish.
    expect(screen.getByRole("radio", { name: "Gold Edition" })).toBeChecked();
    expect(latest.shell).toBe("gold");

    // The group is a single Tab stop: Tab leaves it for the next control.
    await user.tab();
    expect(screen.getByRole("radio", { name: "Gold Edition" })).not.toHaveFocus();
  });

  it("gives the checked swatch a visible mark that does not rely on colour alone", () => {
    render(<Harness />);
    const checked = screen.getByRole("radio", { name: "Clear plastic 90s" });
    expect(checked).toBeChecked();
    // The label holds the input, so `:has(:checked)` styles it. The name stays as text.
    expect(checked.closest("label")).toHaveTextContent("Clear plastic 90s");
  });
});

describe("StudioPanel: Label section", () => {
  it("offers the four templates with a small drawing of the real label", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Label", user);
    const group = screen.getByRole("group", { name: "Label template" });
    for (const id of ["classic_lined", "minimal", "retro_stripe", "typewriter_card"]) {
      const option = group.querySelector(`[data-template-option="${id}"]`)!;
      expect(option.querySelector(`svg[data-template="${id}"]`), id).not.toBeNull();
    }
    for (const name of ["Classic lined", "Minimal", "Retro stripe", "Typewriter card"]) {
      expect(screen.getByRole("radio", { name })).toBeInTheDocument();
    }
    expect(screen.getByRole("radio", { name: "Classic lined" })).toBeChecked();
  });

  it("draws the decoration of each template", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Label", user);
    const mini = (id: string) =>
      screen.getByRole("group", { name: "Label template" }).querySelector(`svg[data-template="${id}"]`)!;
    expect(mini("classic_lined").querySelector("[data-decor='lines']")).not.toBeNull();
    expect(mini("minimal").querySelector("[data-decor='hairline']")).not.toBeNull();
    expect(mini("retro_stripe").querySelectorAll("[data-decor='stripes'] rect")).toHaveLength(3);
    expect(mini("typewriter_card").querySelector("[data-decor='card']")).not.toBeNull();
  });

  it("changes the template, and the cassette and the J-Card preview follow", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Label", user);
    await user.click(screen.getByRole("radio", { name: "Retro stripe" }));
    expect(latest.label_template).toBe("retro_stripe");
    expect(previewCassette()).toHaveAttribute("data-template", "retro_stripe");
    expect(previewCassette().querySelectorAll("[data-decor='stripes'] rect")).toHaveLength(3);
    expect(screen.getByTestId("studio-preview").querySelector("figure[data-template]")).toHaveAttribute(
      "data-template",
      "retro_stripe",
    );
    expect(preview().getByText(/Retro stripe label/)).toBeInTheDocument();
  });

  it("moves and selects the template with the arrow keys", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Label", user);
    screen.getByRole("radio", { name: "Classic lined" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Minimal" })).toHaveFocus();
    expect(latest.label_template).toBe("minimal");
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("radio", { name: "Retro stripe" })).toBeChecked();
    await user.keyboard("{ArrowRight}");
    expect(latest.label_template).toBe("typewriter_card");
    await user.keyboard("{ArrowRight}");
    expect(latest.label_template).toBe("classic_lined");
  });

  it("has typography and ink controls for the J-Card, the sticker and the spine, each its own", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Label", user);
    for (const heading of ["J-Card", "Center sticker", "Spine"]) {
      const typography = screen.getByRole("group", { name: `${heading} typography` });
      expect(within(typography).getAllByRole("radio").map((r) => r.parentElement?.textContent)).toEqual([
        "Marker",
        "Typewriter",
        "Pencil",
        "Printed",
      ]);
      expect(within(screen.getByRole("group", { name: `${heading} ink` })).getAllByRole("radio")).toHaveLength(4);
    }
  });

  it("changes one label's typography and ink without touching the others", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Label", user);
    await user.click(within(screen.getByRole("group", { name: "Spine typography" })).getByRole("radio", { name: "Pencil" }));
    await user.click(within(screen.getByRole("group", { name: "Spine ink" })).getByRole("radio", { name: "Green" }));
    expect(latest.spine).toMatchObject({ typography: "pencil", ink: "green" });
    expect(latest.j_card).toMatchObject({ typography: "marker", ink: "black" });
    expect(latest.center_sticker).toMatchObject({ typography: "marker", ink: "black" });

    await user.click(within(screen.getByRole("group", { name: "J-Card typography" })).getByRole("radio", { name: "Printed" }));
    expect(latest.j_card.typography).toBe("printed");
    expect(latest.spine.typography).toBe("pencil");
  });

  it("shows the spine in its own typography and ink on the J-Card preview", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    await user.type(screen.getByRole("textbox", { name: "Spine text" }), "Summer");
    await open("Label", user);
    await user.click(within(screen.getByRole("group", { name: "Spine typography" })).getByRole("radio", { name: "Typewriter" }));
    await user.click(within(screen.getByRole("group", { name: "Spine ink" })).getByRole("radio", { name: "Red" }));
    const spine = preview().getByTestId("spine-text");
    expect(spine).toHaveTextContent("Summer");
    expect(spine).toHaveStyle({ fontFamily: TYPOGRAPHIES.typewriter.fontFamily, color: INKS.red.hex });
  });

  it("uses the printed typography on the sticker", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    await user.type(screen.getByRole("textbox", { name: "Sticker text" }), "Mix");
    await open("Label", user);
    await user.click(
      within(screen.getByRole("group", { name: "Center sticker typography" })).getByRole("radio", { name: "Printed" }),
    );
    expect(previewCassette().querySelector("text[data-label='sticker']")).toHaveStyle({
      fontFamily: TYPOGRAPHIES.printed.fontFamily,
    });
  });
});

describe("StudioPanel: Text section", () => {
  it("has a labelled field with a counter for every text", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    const limits: Record<string, number> = {
      "J-Card title": DESIGN_LIMITS.jCardTitle,
      "Sticker text": DESIGN_LIMITS.stickerText,
      "Spine text": DESIGN_LIMITS.spineText,
      "Side A note": DESIGN_LIMITS.sideNote,
      "Side B note": DESIGN_LIMITS.sideNote,
    };
    for (const [name, max] of Object.entries(limits)) {
      const field = screen.getByRole("textbox", { name });
      expect(field).toHaveAccessibleDescription(`0 / ${max} characters`);
    }
    expect(screen.getByRole("textbox", { name: "Dedication" })).toBeInTheDocument();
  });

  it("writes each text to the design", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    await user.type(screen.getByRole("textbox", { name: "J-Card title" }), "Road trip");
    await user.type(screen.getByRole("textbox", { name: "Sticker text" }), "Mix 1");
    await user.type(screen.getByRole("textbox", { name: "Spine text" }), "Spine");
    await user.type(screen.getByRole("textbox", { name: "Side A note" }), "Daytime");
    await user.type(screen.getByRole("textbox", { name: "Side B note" }), "Night");
    await user.type(screen.getByRole("textbox", { name: "Dedication" }), "For Ana");
    expect(latest.j_card.title).toBe("Road trip");
    expect(latest.center_sticker.text).toBe("Mix 1");
    expect(latest.spine.text).toBe("Spine");
    expect(latest.side_notes).toEqual({ a: "Daytime", b: "Night" });
    expect(latest.dedication).toBe("For Ana");
  });

  it("caps the spine and the notes at 24 characters and says so politely", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    for (const name of ["Spine text", "Side A note", "Side B note"]) {
      const field = screen.getByRole("textbox", { name });
      await user.type(field, "x".repeat(40));
      expect(field).toHaveValue("x".repeat(24));
      expect(field).toHaveAccessibleDescription("24 / 24 characters");
      const status = field.parentElement!.querySelector("[role='status']")!;
      expect(status).toHaveAttribute("aria-live", "polite");
      expect(status).toHaveTextContent("Limit of 24 characters reached");
    }
  });

  it("says nothing while the text is under its limit", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    const field = screen.getByRole("textbox", { name: "Side A note" });
    await user.type(field, "short");
    expect(field.parentElement!.querySelector("[role='status']")).toBeEmptyDOMElement();
  });

  it("counts an emoji as one character", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    const field = screen.getByRole("textbox", { name: "Side B note" });
    await user.type(field, "😀😀😀");
    expect(field).toHaveAccessibleDescription("3 / 24 characters");
  });

  it("keeps a note on one line", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    const field = screen.getByRole("textbox", { name: "Side A note" });
    await user.click(field);
    await user.paste("one\ntwo");
    // The browser strips line breaks from a single-line input before the reducer sees the value.
    // The reducer turns any that still arrive into spaces (see designReducer.test.ts).
    expect(latest.side_notes.a).not.toMatch(/[\r\n]/);
    expect(latest.side_notes.a).toBe("onetwo");
  });

  it("shows the sticker text and the spine on the live preview as they are typed", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    await user.type(screen.getByRole("textbox", { name: "Sticker text" }), "Side A");
    await user.type(screen.getByRole("textbox", { name: "Spine text" }), "My spine");
    expect(previewCassette().querySelector("text[data-label='sticker']")).toHaveTextContent("Side A");
    expect(preview().getByTestId("spine-text")).toHaveTextContent("My spine");
  });

  it("renders hostile text literally in every new field", async () => {
    const user = userEvent.setup();
    const { container } = render(<Harness />);
    await open("Text", user);
    const hostile = "<img src=x onerror=1>";
    await user.type(screen.getByRole("textbox", { name: "Spine text" }), hostile);
    await user.type(screen.getByRole("textbox", { name: "Side A note" }), hostile);
    expect(container.querySelector("img")).toBeNull();
    expect(preview().getByTestId("spine-text").textContent).toBe(hostile.slice(0, 24));
    expect(previewCassette().querySelector("text[data-label='side-note']")!.textContent).toBe(
      hostile.slice(0, 24),
    );
  });
});

describe("StudioPanel: preview side", () => {
  it("starts on the A side, with the A note on the cassette", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    await user.type(screen.getByRole("textbox", { name: "Side A note" }), "Daytime");
    expect(screen.getByRole("radio", { name: "A side" })).toBeChecked();
    expect(previewCassette().querySelector("text[data-label='side-note']")).toHaveTextContent("Daytime");
    expect(previewCassette().querySelector("text[data-label='side-note']")).toHaveAttribute("data-side", "A");
  });

  it("switches to the B side with the toggle and shows the B note there", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    await user.type(screen.getByRole("textbox", { name: "Side A note" }), "Daytime");
    await user.type(screen.getByRole("textbox", { name: "Side B note" }), "Night drive");
    // Typing in the B note already brought the B side into view.
    await user.click(screen.getByRole("radio", { name: "A side" }));
    await waitFor(
      () => expect(previewCassette().querySelector("text[data-label='side-note']")).toHaveTextContent("Daytime"),
      { timeout: FLIP_WAIT },
    );
    // Let the turn finish before the next one starts.
    await waitFor(
      () => expect(screen.getByTestId("studio-preview").querySelector("[data-flip='running']")).toBeNull(),
      { timeout: FLIP_WAIT },
    );

    await user.click(screen.getByRole("radio", { name: "B side" }));
    expect(screen.getByRole("radio", { name: "B side" })).toBeChecked();
    // The cassette turns over: the B face (with the B note) shows at the end of the turn.
    // The turn takes 650 ms, so give it room on a busy machine.
    await waitFor(
      () => expect(previewCassette().querySelector("text[data-side='B']")).toHaveTextContent("Night drive"),
      { timeout: FLIP_WAIT },
    );
    await waitFor(
      () => expect(preview().getByText(/Side B note reads: Night drive/)).toBeInTheDocument(),
      { timeout: FLIP_WAIT },
    );
  });

  it("brings the B side into view when the Side B note gets focus, and the A side for the A note", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open("Text", user);
    await user.click(screen.getByRole("textbox", { name: "Side B note" }));
    expect(screen.getByRole("radio", { name: "B side" })).toBeChecked();
    await user.click(screen.getByRole("textbox", { name: "Side A note" }));
    expect(screen.getByRole("radio", { name: "A side" })).toBeChecked();
  });

  it("says the toggle only changes the preview", () => {
    render(<Harness />);
    const group = screen.getByRole("group", { name: "Preview side" });
    expect(group).toHaveAccessibleDescription("Preview only. Playback does not change.");
  });

  it("moves between the sides with the arrow keys", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    screen.getByRole("radio", { name: "A side" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "B side" })).toBeChecked();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "A side" })).toBeChecked();
  });
});
