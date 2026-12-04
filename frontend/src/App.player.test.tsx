import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as searchApi from "./api/search";
import * as sideBApi from "./api/sideB";
import App from "./App";
import { selectTab } from "./test/console";
import { makeProfileMatch, makeSideBResponse, makeTrack } from "./test/fixtures";

vi.mock("./api/search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/search")>()),
  searchTracks: vi.fn(),
}));
vi.mock("./api/sideB", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/sideB")>()),
  recommendSideB: vi.fn(),
}));

const searchMock = vi.mocked(searchApi.searchTracks);
const recommendMock = vi.mocked(sideBApi.recommendSideB);

const track = (id: string, title = `Song ${id}`) =>
  makeTrack({ track_id: `dz_${id}`, title, duration_sec: 200 });

const player = () => screen.getByRole("region", { name: "Player" });

beforeEach(() => {
  searchMock.mockReset();
  recommendMock.mockReset();
});

describe("App: player", () => {
  it("shows the player for the tape, with no Side B at first", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(screen.getByText("Add a track to Side A to play it.")).toBeInTheDocument();

    searchMock.mockResolvedValue([track("1", "Around the World")]);
    await user.type(screen.getByRole("searchbox", { name: /search songs/i }), "query");
    await user.click(await screen.findByRole("button", { name: /add around the world to side a/i }));

    expect(player()).toHaveTextContent("Around the World");
    expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "No Side B" })).toHaveAttribute("aria-disabled", "true");
  });

  it("offers the flip once Side B is generated", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({
      side_b_tracks: [{ track: track("8", "Digital Love"), explainability_note: "Similar mood.", origin: "catalog" }],
      reason: null,
      profile_match: makeProfileMatch(),
    }));
    const user = userEvent.setup();
    render(<App />);
    searchMock.mockResolvedValue([track("1", "Around the World")]);
    await user.type(screen.getByRole("searchbox", { name: /search songs/i }), "query");
    await user.click(await screen.findByRole("button", { name: /add around the world to side a/i }));

    await selectTab("Side B", user);
    await user.click(screen.getByRole("button", { name: "Generate Side B" }));

    expect(await screen.findByRole("button", { name: "Flip to Side B" })).toHaveAttribute("aria-disabled", "false");
    await user.click(screen.getByRole("button", { name: "Flip to Side B" }));
    expect(player()).toHaveTextContent("Digital Love");
    expect(player()).toHaveTextContent("Side B");
  });
});

