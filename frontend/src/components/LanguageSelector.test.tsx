import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { LANGUAGES, languageLabel } from "../domain/language";
import type { LanguageCode } from "../types/sideB";
import { LanguageSelector } from "./LanguageSelector";

function Harness({
  initial = [],
  onChange,
}: {
  initial?: LanguageCode[];
  onChange?: (languages: LanguageCode[]) => void;
}) {
  const [selected, setSelected] = useState<LanguageCode[]>(initial);
  return (
    <LanguageSelector
      selected={selected}
      onChange={(languages) => {
        onChange?.(languages);
        setSelected(languages);
      }}
    />
  );
}

const group = () => screen.getByRole("group", { name: "Languages" });
const box = (name: string) => within(group()).getByRole("checkbox", { name });
const any = () => box("Any language");

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByText(/^Languages: /));
}

describe("LanguageSelector: structure", () => {
  it("is a collapsible details with a summary of the selection", () => {
    const { container } = render(<Harness />);
    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute("open");
    expect(details?.querySelector("summary")).toHaveTextContent("Languages: Any");
  });

  it("holds a fieldset with a Languages legend and native checkboxes", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open(user);
    expect(group().tagName).toBe("FIELDSET");
    expect(group().querySelector("legend")).toHaveTextContent("Languages");
    const boxes = within(group()).getAllByRole("checkbox");
    expect(boxes).toHaveLength(13);
    for (const checkbox of boxes) expect((checkbox as HTMLInputElement).type).toBe("checkbox");
  });

  it("offers Any language and the 12 languages with native names and the English name", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open(user);
    expect(box("Any language")).toBeInTheDocument();
    for (const { code } of LANGUAGES) expect(box(languageLabel(code))).toBeInTheDocument();
    expect(box("Español (Spanish)")).toBeInTheDocument();
    expect(box("Português (Portuguese)")).toBeInTheDocument();
    expect(box("English")).toBeInTheDocument();
  });

  it("defaults to Any language checked and nothing else", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open(user);
    expect(any()).toBeChecked();
    for (const { code } of LANGUAGES) expect(box(languageLabel(code))).not.toBeChecked();
  });
});

describe("LanguageSelector: the checkbox logic", () => {
  it("selecting a language unchecks Any and updates the summary", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open(user);

    await user.click(box("Español (Spanish)"));

    expect(box("Español (Spanish)")).toBeChecked();
    expect(any()).not.toBeChecked();
    expect(screen.getByText("Languages: Español")).toBeInTheDocument();
  });

  it("keeps several languages, listed in display order", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open(user);

    await user.click(box("Español (Spanish)"));
    await user.click(box("English"));

    expect(box("English")).toBeChecked();
    expect(box("Español (Spanish)")).toBeChecked();
    expect(any()).not.toBeChecked();
    expect(screen.getByText("Languages: English, Español")).toBeInTheDocument();
  });

  it("unchecking one of several keeps the rest and Any stays off", async () => {
    const user = userEvent.setup();
    render(<Harness initial={["en", "es"]} />);
    await open(user);

    await user.click(box("English"));

    expect(box("English")).not.toBeChecked();
    expect(box("Español (Spanish)")).toBeChecked();
    expect(any()).not.toBeChecked();
  });

  it("unchecking the last language checks Any again", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={["es"]} onChange={onChange} />);
    await open(user);

    await user.click(box("Español (Spanish)"));

    expect(box("Español (Spanish)")).not.toBeChecked();
    expect(any()).toBeChecked();
    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(screen.getByText("Languages: Any")).toBeInTheDocument();
  });

  it("checking Any clears every other language", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial={["en", "es", "ja"]} onChange={onChange} />);
    await open(user);

    await user.click(any());

    expect(any()).toBeChecked();
    for (const { code } of LANGUAGES) expect(box(languageLabel(code))).not.toBeChecked();
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it("does not let Any be unchecked while it is the only choice", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await open(user);

    await user.click(any());

    expect(any()).toBeChecked();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("can select all twelve languages", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await open(user);
    for (const { code } of LANGUAGES) await user.click(box(languageLabel(code)));
    expect(onChange).toHaveBeenLastCalledWith(LANGUAGES.map((language) => language.code));
    expect(any()).not.toBeChecked();
  });
});

describe("LanguageSelector: keyboard and screen readers", () => {
  it("opens with the keyboard and toggles a checkbox with Space", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await user.tab();
    expect(screen.getByText("Languages: Any")).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.tab(); // Any language
    await user.tab(); // English
    expect(box("English")).toHaveFocus();
    await user.keyboard(" ");

    expect(onChange).toHaveBeenCalledWith(["en"]);
    expect(box("English")).toBeChecked();
  });

  it("names each checkbox by its label and the group by its legend", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await open(user);
    expect(screen.getByRole("group", { name: "Languages" })).toBeInTheDocument();
    expect(screen.getByLabelText("Deutsch (German)")).toBe(box("Deutsch (German)"));
  });

  it("can point its group at a hint", async () => {
    const user = userEvent.setup();
    render(
      <>
        <p id="hint">Hint text</p>
        <LanguageSelector selected={[]} onChange={() => undefined} describedBy="hint" />
      </>,
    );
    await open(user);
    expect(group()).toHaveAccessibleDescription("Hint text");
  });
});
