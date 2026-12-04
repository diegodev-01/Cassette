import { afterEach, describe, expect, it, vi } from "vitest";
import { config } from "../config";
import { makeTrack } from "../test/fixtures";
import { SearchUnavailableError, searchTracks } from "./search";

function mockFetch(impl: (...args: Parameters<typeof fetch>) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal("fetch", fn);
  return fn;
}

function jsonResponse(body: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("searchTracks", () => {
  it("calls GET /search with encoded q and limit and passes the signal", async () => {
    const fetchMock = mockFetch(async () => jsonResponse({ tracks: [] }));
    const controller = new AbortController();

    await searchTracks("daft punk & co", { limit: 10, signal: controller.signal });

    const [url, init] = fetchMock.mock.calls[0];
    const parsed = new URL(String(url));
    expect(`${parsed.origin}${parsed.pathname}`).toBe(`${config.apiBaseUrl}/search`);
    expect(parsed.searchParams.get("q")).toBe("daft punk & co");
    expect(parsed.searchParams.get("limit")).toBe("10");
    expect(init?.signal).toBe(controller.signal);
  });

  it("uses a default limit", async () => {
    const fetchMock = mockFetch(async () => jsonResponse({ tracks: [] }));
    await searchTracks("x");
    expect(String(fetchMock.mock.calls[0][0])).toContain("limit=20");
  });

  it("returns the tracks array from the response", async () => {
    const track = makeTrack();
    mockFetch(async () => jsonResponse({ tracks: [track] }));
    await expect(searchTracks("daft")).resolves.toEqual([track]);
  });

  it("throws SearchUnavailableError on non-2xx", async () => {
    mockFetch(async () => new Response("boom", { status: 500 }));
    await expect(searchTracks("daft")).rejects.toBeInstanceOf(SearchUnavailableError);
  });

  it("throws SearchUnavailableError on network failure", async () => {
    mockFetch(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(searchTracks("daft")).rejects.toBeInstanceOf(SearchUnavailableError);
  });

  it("throws SearchUnavailableError on a malformed body", async () => {
    mockFetch(async () => jsonResponse({ nope: true }));
    await expect(searchTracks("daft")).rejects.toBeInstanceOf(SearchUnavailableError);
  });

  it("rethrows the abort error when the request is aborted", async () => {
    const controller = new AbortController();
    mockFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );
    const promise = searchTracks("daft", { signal: controller.signal });
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
  });
});
