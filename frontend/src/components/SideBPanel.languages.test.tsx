import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useReducer } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as sideBApi from "../api/sideB";
import { languageLabel } from "../domain/language";
import {
  SIDE_B_LANGUAGE_FALLBACK_MESSAGE,
  SIDE_B_LANGUAGE_HINT,
} from "../lib/sideBMessages";
import { initialTapeState, tapeReducer, type TapeState } from "../state/tapeReducer";
import { makeProfileMatch, makeSideBResponse, makeTrack } from "../test/fixtures";
import type { LanguageCode, ReplaceSideBResponse, SideBEntry } from "../types/sideB";
import { SideBPanel } from "./SideBPanel";

vi.mock("../api/sideB", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/sideB")>()),
  recommendSideB: vi.fn(),
  replaceSideBTrack: vi.fn(),
}));

const recommendMock = vi.mocked(sideBApi.recommendSideB);
const replaceMock = vi.mocked(sideBApi.replaceSideBTrack);

const track = (id: string) =>
  makeTrack({ track_id: `dz_${id}`, title: `Song ${id}`, artist: `Artist ${id}`, duration_sec: 200 });

const entry = (
  id: string,
  language: LanguageCode | null = null,
  origin: SideBEntry["origin"] = "live",
): SideBEntry => ({
  track: track(id),
  explainability_note: `Because of ${id}.`,
  origin,
  language,
});

function Harness({ initial = {} }: { initial?: Partial<TapeState> }) {
  const [state, dispatch] = useReducer(tapeReducer, { ...initialTapeState, ...initial });
  return (
    <>
      <output aria-label="selection">{state.sideBLanguages.join(",") || "any"}</output>
      <button onClick={() => dispatch({ type: "addTrack", track: track("9") })}>add track</button>
      <SideBPanel
        format={state.format}
        sideA={state.sideA}
        sideB={state.sideB}
        languages={state.sideBLanguages}
        onLanguagesChange={(languages) => dispatch({ type: "setSideBLanguages", languages })}
        onGenerated={(entries) => dispatch({ type: "setSideB", entries })}
        onReplaced={(index, trackId, replacement) =>
          dispatch({ type: "replaceSideBEntry", index, trackId, entry: replacement })
        }
        onClear={() => dispatch({ type: "clearSideB" })}
      />
    </>
  );
}

const withSideA = (...ids: string[]): Partial<TapeState> => ({ sideA: ids.map(track) });
const withSides = (a: string[], b: SideBEntry[], languages: LanguageCode[] = []): Partial<TapeState> => ({
  sideA: a.map(track),
  sideB: b,
  sideBLanguages: languages,
});

const button = (name: string) => screen.getByRole("button", { name });
const generate = () => button("Generate Side B");
const regenerate = () => button("Regenerate Side B");
const lastRecommend = () => recommendMock.mock.calls.at(-1)?.[0];
const lastReplace = () => replaceMock.mock.calls.at(-1)?.[0];
const respondWith = (...entries: SideBEntry[]) =>
  recommendMock.mockResolvedValueOnce(makeSideBResponse({ side_b_tracks: entries }));

async function choose(user: ReturnType<typeof userEvent.setup>, codes: LanguageCode[]) {
  const summary = screen.getByText(/^Languages: /);
  if (summary.closest("details")?.hasAttribute("open") !== true) await user.click(summary);
  for (const code of codes) {
    await user.click(screen.getByRole("checkbox", { name: languageLabel(code) }));
  }
}

const replacement = (id: string, language: LanguageCode | null = null): ReplaceSideBResponse => ({
  entry: entry(id, language),
  reason: null,
  profile_match: makeProfileMatch(),
  fallback_reason: "none",
});

beforeEach(() => {
  recommendMock.mockReset();
  replaceMock.mockReset();
});

const MODES: [string, LanguageCode[]][] = [
  ["a single language", ["es"]],
  ["several languages", ["en", "es"]],
  ["any language", []],
];

describe("SideBPanel: the languages control", () => {
  it("sits in the Side B controls, collapsed, showing Any by default", () => {
    render(<Harness />);
    const summary = screen.getByText("Languages: Any");
    expect(summary.tagName).toBe("SUMMARY");
    expect(summary.closest("details")).not.toHaveAttribute("open");
    expect(screen.getByRole("group", { name: "Side B intent" })).toBeInTheDocument();
  });

  it("shows the selection kept in the tape state", () => {
    render(<Harness initial={{ sideBLanguages: ["en", "es"] }} />);
    expect(screen.getByText("Languages: English, Español")).toBeInTheDocument();
  });

  it("changing the selection updates the tape state without requesting anything", async () => {
    const user = userEvent.setup();
    render(<Harness initial={withSideA("1")} />);
    await choose(user, ["es"]);
    expect(screen.getByLabelText("selection")).toHaveTextContent("es");
    expect(screen.getByText("Languages: Español")).toBeInTheDocument();
    expect(recommendMock).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
  });
});

describe.each(MODES)("SideBPanel: requests with %s", (_name, codes) => {
  it("sends languages when generating", async () => {
    const user = userEvent.setup();
    respondWith(entry("2"));
    render(<Harness initial={withSideA("1")} />);
    await choose(user, codes);

    await user.click(generate());
    await screen.findByRole("list", { name: "Side B tracklist" });

    expect(lastRecommend()?.languages).toEqual(codes);
    expect(lastRecommend()).toMatchObject({ intent: "SAME_VIBE", max_side_sec: 1800 });
  });

  it("sends languages when regenerating", async () => {
    const user = userEvent.setup();
    render(<Harness initial={withSides(["1"], [entry("2"), entry("3")], codes)} />);
    respondWith(entry("4"));

    await user.click(regenerate());
    await screen.findByText("Song 4");

    expect(lastRecommend()?.languages).toEqual(codes);
    expect(lastRecommend()?.exclude_track_ids).toEqual(["dz_2", "dz_3"]);
  });

  it("sends languages when replacing a track", async () => {
    const user = userEvent.setup();
    replaceMock.mockResolvedValue(replacement("5"));
    render(<Harness initial={withSides(["1"], [entry("2"), entry("3")], codes)} />);

    await user.click(button("Replace Song 3"));
    await screen.findByText("Song 5");

    expect(lastReplace()?.languages).toEqual(codes);
    expect(lastReplace()).toMatchObject({ replace_index: 1 });
  });
});

describe("SideBPanel: the language change and the exclusion history", () => {
  it("forgets the history when the selection changes, like a new intent", async () => {
    const user = userEvent.setup();
    render(<Harness initial={withSides(["1"], [entry("2")])} />);

    respondWith(entry("3"));
    await user.click(regenerate());
    await screen.findByText("Song 3");
    respondWith(entry("4"));
    await user.click(regenerate());
    await screen.findByText("Song 4");
    // The history remembers the earlier Side B (dz_2) and the one on screen (dz_3).
    expect(lastRecommend()?.exclude_track_ids).toEqual(["dz_3", "dz_2"]);

    await choose(user, ["es"]);
    respondWith(entry("5"));
    await user.click(regenerate());
    await screen.findByText("Song 5");

    expect(lastRecommend()?.exclude_track_ids).toEqual(["dz_4"]);
    expect(lastRecommend()?.languages).toEqual(["es"]);
  });

  it("keeps the history when the selection does not change", async () => {
    const user = userEvent.setup();
    render(<Harness initial={withSides(["1"], [entry("2")], ["es"])} />);
    respondWith(entry("3"));
    await user.click(regenerate());
    await screen.findByText("Song 3");
    respondWith(entry("4"));
    await user.click(regenerate());
    await screen.findByText("Song 4");
    expect(lastRecommend()?.exclude_track_ids).toEqual(["dz_3", "dz_2"]);
  });

  it("forgets the history for the replace requests too", async () => {
    const user = userEvent.setup();
    replaceMock.mockResolvedValueOnce(replacement("5"));
    render(<Harness initial={withSides(["1"], [entry("2"), entry("3")])} />);
    await user.click(button("Replace Song 3"));
    await screen.findByText("Song 5");
    expect(lastReplace()?.exclude_track_ids).toEqual([]);

    replaceMock.mockResolvedValueOnce(replacement("6"));
    await user.click(button("Replace Song 5"));
    await screen.findByText("Song 6");
    // The replaced Song 3 is remembered.
    expect(lastReplace()?.exclude_track_ids).toEqual(["dz_3"]);

    await choose(user, ["ja"]);
    replaceMock.mockResolvedValueOnce(replacement("7"));
    await user.click(button("Replace Song 6"));
    await screen.findByText("Song 7");
    expect(lastReplace()?.exclude_track_ids).toEqual([]);
  });
});

describe("SideBPanel: the language hint", () => {
  it("has no hint before the selection changes", () => {
    render(<Harness initial={withSides(["1"], [entry("2")])} />);
    expect(screen.queryByText(SIDE_B_LANGUAGE_HINT)).not.toBeInTheDocument();
  });

  it("has no hint without a Side B", async () => {
    const user = userEvent.setup();
    render(<Harness initial={withSideA("1")} />);
    await choose(user, ["fr"]);
    expect(screen.queryByText(SIDE_B_LANGUAGE_HINT)).not.toBeInTheDocument();
  });

  it("says the change applies next time, and does not regenerate", async () => {
    const user = userEvent.setup();
    render(<Harness initial={withSides(["1"], [entry("2")])} />);

    await choose(user, ["es"]);

    const hint = screen.getByText(SIDE_B_LANGUAGE_HINT);
    expect(hint).toHaveTextContent("Language change applies next time you generate.");
    expect(hint).toHaveAttribute("role", "status");
    expect(screen.getByRole("group", { name: "Languages" })).toHaveAccessibleDescription(
      SIDE_B_LANGUAGE_HINT,
    );
    expect(recommendMock).not.toHaveBeenCalled();
    expect(screen.getByText("Song 2")).toBeInTheDocument();
  });

  it("goes away when the selection is changed back, and after generating", async () => {
    const user = userEvent.setup();
    render(<Harness initial={withSides(["1"], [entry("2")])} />);
    await choose(user, ["es"]);
    expect(screen.getByText(SIDE_B_LANGUAGE_HINT)).toBeInTheDocument();

    await user.click(screen.getByRole("checkbox", { name: languageLabel("es") }));
    expect(screen.queryByText(SIDE_B_LANGUAGE_HINT)).not.toBeInTheDocument();

    await user.click(screen.getByRole("checkbox", { name: languageLabel("en") }));
    expect(screen.getByText(SIDE_B_LANGUAGE_HINT)).toBeInTheDocument();
    respondWith(entry("3"));
    await user.click(regenerate());
    await screen.findByText("Song 3");
    expect(screen.queryByText(SIDE_B_LANGUAGE_HINT)).not.toBeInTheDocument();
    expect(lastRecommend()?.languages).toEqual(["en"]);
  });

  it("goes away when Side B is cleared", async () => {
    const user = userEvent.setup();
    render(<Harness initial={withSides(["1"], [entry("2")])} />);
    await choose(user, ["es"]);
    await user.click(button("Clear Side B"));
    expect(screen.queryByText(SIDE_B_LANGUAGE_HINT)).not.toBeInTheDocument();
  });
});

describe("SideBPanel: the language fallback line", () => {
  it("shows one neutral line when the backend says tracks outside the pool were needed", async () => {
    const user = userEvent.setup();
    recommendMock.mockResolvedValueOnce(
      makeSideBResponse({
        side_b_tracks: [entry("2", "es"), entry("3", "fr")],
        language_fallback: true,
        language_mix: { in_pool: 1, unknown: 0, out_of_pool: 1 },
      }),
    );
    render(<Harness initial={withSideA("1")} />);
    await choose(user, ["es"]);
    await user.click(generate());
    await screen.findByRole("list", { name: "Side B tracklist" });

    expect(screen.getAllByText(SIDE_B_LANGUAGE_FALLBACK_MESSAGE)).toHaveLength(1);
    expect(SIDE_B_LANGUAGE_FALLBACK_MESSAGE).toBe(
      "Not enough tracks in your chosen languages, so a few others were added.",
    );
  });

  it("shows nothing when the pool was enough", async () => {
    const user = userEvent.setup();
    respondWith(entry("2", "es"));
    render(<Harness initial={withSideA("1")} />);
    await choose(user, ["es"]);
    await user.click(generate());
    await screen.findByRole("list", { name: "Side B tracklist" });
    expect(screen.queryByText(SIDE_B_LANGUAGE_FALLBACK_MESSAGE)).not.toBeInTheDocument();
  });

  it("stops saying it once the selection has changed, and comes back with the next Side B", async () => {
    const user = userEvent.setup();
    recommendMock.mockResolvedValueOnce(
      makeSideBResponse({ side_b_tracks: [entry("2", "fr")], language_fallback: true }),
    );
    render(<Harness initial={withSideA("1")} />);
    await choose(user, ["es"]);
    await user.click(generate());
    await screen.findByText(SIDE_B_LANGUAGE_FALLBACK_MESSAGE);

    await user.click(screen.getByRole("checkbox", { name: languageLabel("en") }));
    expect(screen.queryByText(SIDE_B_LANGUAGE_FALLBACK_MESSAGE)).not.toBeInTheDocument();

    recommendMock.mockResolvedValueOnce(
      makeSideBResponse({ side_b_tracks: [entry("3", "de")], language_fallback: true }),
    );
    await user.click(regenerate());
    expect(await screen.findByText(SIDE_B_LANGUAGE_FALLBACK_MESSAGE)).toBeInTheDocument();
  });

  it("appears when a replacement is outside the chosen languages", async () => {
    const user = userEvent.setup();
    respondWith(entry("2", "es"), entry("3", "es"));
    replaceMock.mockResolvedValue(replacement("4", "fr"));
    render(<Harness initial={withSideA("1")} />);
    await choose(user, ["es"]);
    await user.click(generate());
    await screen.findByRole("list", { name: "Side B tracklist" });
    expect(screen.queryByText(SIDE_B_LANGUAGE_FALLBACK_MESSAGE)).not.toBeInTheDocument();

    await user.click(button("Replace Song 3"));

    expect(await screen.findByText(SIDE_B_LANGUAGE_FALLBACK_MESSAGE)).toBeInTheDocument();
  });
});

describe("SideBPanel: language chips", () => {
  const rowOf = (title: string) =>
    within(screen.getByRole("list", { name: "Side B tracklist" }))
      .getByText(title)
      .closest("li") as HTMLElement;

  it("shows the detected language as a code, named by the full language", () => {
    render(
      <Harness initial={withSides(["1"], [entry("2", "es"), entry("3", "ja"), entry("4", null)])} />,
    );
    const spanish = within(rowOf("Song 2")).getByRole("img", { name: "Spanish" });
    expect(spanish).toHaveTextContent("ES");
    expect(within(rowOf("Song 3")).getByRole("img", { name: "Japanese" })).toHaveTextContent("JA");
    expect(within(rowOf("Song 4")).queryByText(/^[A-Z]{2}$/)).not.toBeInTheDocument();
  });

  it("marks tracks outside the selected languages as Other language", () => {
    render(
      <Harness
        initial={withSides(["1"], [entry("2", "es"), entry("3", "fr"), entry("4", null)], ["es"])}
      />,
    );
    expect(within(rowOf("Song 2")).queryByText("Other language")).not.toBeInTheDocument();
    expect(within(rowOf("Song 3")).getByText("Other language")).toBeInTheDocument();
    // The chip of an unknown language says nothing about it.
    expect(within(rowOf("Song 4")).queryByText("Other language")).not.toBeInTheDocument();
    // Both detected languages keep their own chip.
    expect(within(rowOf("Song 3")).getByRole("img", { name: "French" })).toBeInTheDocument();
  });

  it("marks nothing as Other language for any language, and for several languages", () => {
    render(<Harness initial={withSides(["1"], [entry("2", "es"), entry("3", "fr")])} />);
    expect(screen.queryByText("Other language")).not.toBeInTheDocument();
  });

  it("follows the selection on screen", async () => {
    const user = userEvent.setup();
    render(<Harness initial={withSides(["1"], [entry("2", "es"), entry("3", "fr")])} />);
    await choose(user, ["fr"]);
    expect(within(rowOf("Song 2")).getByText("Other language")).toBeInTheDocument();
    expect(within(rowOf("Song 3")).queryByText("Other language")).not.toBeInTheDocument();
  });
});
