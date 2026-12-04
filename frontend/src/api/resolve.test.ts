import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTrack } from "../test/fixtures";
import type { Track } from "../types/track";
import { RESOLVE_CHUNK_SIZE, resolveTracks } from "./resolve";

const fetchMock = vi.fn();

const idsFor = (count: number) => Array.from({ length: count }, (_, i) => `dz_${i + 1}`);
const trackFor = (id: string): Track => makeTrack({ track_id: id, title: `Song ${id}` });

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Answers every request with the requested IDs it was given, in request order. */
function echoBackend() {
  fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
    const { track_ids } = JSON.parse(init.body as string) as { track_ids: string[] };
    return jsonResponse({ tracks: track_ids.map(trackFor) });
  });
}

const requestBodies = () =>
  fetchMock.mock.calls.map(([, init]) => (JSON.parse((init as RequestInit).body as string) as { track_ids: string[] }).track_ids);

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe("resolveTracks", () => {
  it("posts JSON to /tracks/resolve", async () => {
    echoBackend();
    await resolveTracks(["dz_1", "it_2"]);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:8000/tracks/resolve");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body)).toEqual({ track_ids: ["dz_1", "it_2"] });
  });

  it("splits requests into chunks of 50, and returns tracks in request order", async () => {
    echoBackend();
    const ids = idsFor(120);

    const tracks = await resolveTracks(ids);

    expect(RESOLVE_CHUNK_SIZE).toBe(50);
    expect(requestBodies().map((chunk) => chunk.length)).toEqual([50, 50, 20]);
    expect(requestBodies().flat()).toEqual(ids);
    expect(tracks.map((t) => t.track_id)).toEqual(ids);
  });

  it("sends a single request for exactly 50 ids", async () => {
    echoBackend();
    await resolveTracks(idsFor(50));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("restores request order even when the backend answers in another order", async () => {
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const { track_ids } = JSON.parse(init.body as string) as { track_ids: string[] };
      return jsonResponse({ tracks: [...track_ids].reverse().map(trackFor) });
    });
    const tracks = await resolveTracks(["dz_3", "dz_1", "dz_2"]);
    expect(tracks.map((t) => t.track_id)).toEqual(["dz_3", "dz_1", "dz_2"]);
  });

  it("leaves out ids the backend omits and ignores tracks that were not requested", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ tracks: [trackFor("dz_2"), trackFor("dz_999")] }),
    );
    const tracks = await resolveTracks(["dz_1", "dz_2"]);
    expect(tracks.map((t) => t.track_id)).toEqual(["dz_2"]);
  });

  it("stamps playback.resolvedAt with the time of the answer", async () => {
    echoBackend();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-05-01T10:00:00Z"));
    try {
      const tracks = await resolveTracks(["dz_1", "it_2"]);
      expect(tracks.map((t) => t.playback.resolvedAt)).toEqual([
        Date.parse("2024-05-01T10:00:00Z"),
        Date.parse("2024-05-01T10:00:00Z"),
      ]);
      expect(tracks[0].playback.url).toBe(trackFor("dz_1").playback.url);
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes duplicate ids and does not send invalid ones", async () => {
    echoBackend();
    const tracks = await resolveTracks(["dz_1", "dz_1", "bad id", "it_2"]);
    expect(requestBodies()).toEqual([["dz_1", "it_2"]]);
    expect(tracks.map((t) => t.track_id)).toEqual(["dz_1", "it_2"]);
  });

  it("makes no request for an empty list", async () => {
    expect(await resolveTracks([])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns [] when the backend is unreachable", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(resolveTracks(["dz_1"])).resolves.toEqual([]);
  });

  it("returns [] for a non-2xx answer or an unexpected body", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail: "boom" }, 500));
    await expect(resolveTracks(["dz_1"])).resolves.toEqual([]);
    fetchMock.mockResolvedValueOnce(jsonResponse({ nope: true }));
    await expect(resolveTracks(["dz_1"])).resolves.toEqual([]);
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 200 }));
    await expect(resolveTracks(["dz_1"])).resolves.toEqual([]);
  });

  it("drops malformed tracks from a good answer", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ tracks: [trackFor("dz_1"), { track_id: "dz_2" }, null] }));
    const tracks = await resolveTracks(["dz_1", "dz_2"]);
    expect(tracks.map((t) => t.track_id)).toEqual(["dz_1"]);
  });

  it("keeps the tracks of chunks that succeeded when another chunk fails", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ tracks: idsFor(50).map(trackFor) }))
      .mockResolvedValueOnce(jsonResponse({}, 503));
    const tracks = await resolveTracks(idsFor(60));
    expect(tracks).toHaveLength(50);
  });

  it("passes the signal to fetch and rejects with AbortError when aborted", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      controller.abort();
      throw init.signal?.reason;
    });
    await expect(resolveTracks(["dz_1"], { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
  });

  it("does not send the next chunk once aborted", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const { track_ids } = JSON.parse(init.body as string) as { track_ids: string[] };
      controller.abort();
      return jsonResponse({ tracks: track_ids.map(trackFor) });
    });
    await expect(resolveTracks(idsFor(60), { signal: controller.signal })).rejects.toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
