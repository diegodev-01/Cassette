import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "../domain/design";
import { makeMixtape, makeTrack } from "../test/fixtures";
import { StorageUnavailableError, openMixtapeDB } from "./db";
import { InvalidTapeError, deleteTape, listTapes, loadTape, saveTape } from "./tapes";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const ID_C = "33333333-3333-4333-8333-333333333333";

const track = (id: string, overrides = {}) =>
  makeTrack({ track_id: `dz_${id}`, title: `Song ${id}`, ...overrides });

/** Reads the raw store, bypassing every parser. */
async function raw(store: "tapes" | "track_meta"): Promise<Record<string, unknown>[]> {
  const db = await openMixtapeDB();
  try {
    return (await db.getAll(store)) as unknown as Record<string, unknown>[];
  } finally {
    db.close();
  }
}

async function putRaw(store: "tapes" | "track_meta", record: unknown) {
  const db = await openMixtapeDB();
  try {
    await db.put(store, record as never);
  } finally {
    db.close();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("database migration", () => {
  it("creates the stores and the updated_at index on first open", async () => {
    const db = await openMixtapeDB();
    try {
      expect(db.name).toBe("mixtape-resurrection");
      expect(db.version).toBe(1);
      expect([...db.objectStoreNames].sort()).toEqual(["tapes", "track_meta"]);

      const tx = db.transaction(["tapes", "track_meta"]);
      expect(tx.objectStore("tapes").keyPath).toBe("id");
      expect([...tx.objectStore("tapes").indexNames]).toEqual(["updated_at"]);
      expect(tx.objectStore("track_meta").keyPath).toBe("track_id");
      await tx.done;
    } finally {
      db.close();
    }
  });

  it("keeps existing data when the database is opened again", async () => {
    await saveTape(makeMixtape(), [track("1")]);
    const db = await openMixtapeDB();
    expect(await db.count("tapes")).toBe(1);
    db.close();
  });

  it("reports unavailable storage when there is no IndexedDB", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(openMixtapeDB()).rejects.toBeInstanceOf(StorageUnavailableError);
  });
});

describe("saveTape and loadTape", () => {
  it("round-trips a tape with its Side A and Side B metadata", async () => {
    const tape = makeMixtape({
      format: "C-90",
      side_a: [{ track_id: "dz_1" }, { track_id: "dz_2" }],
      side_b: [{ track_id: "dz_3", explainability_note: "Similar mood to your Side A.", origin: "catalog" }],
      design: { ...DEFAULT_TAPE_DESIGN, shell: "neon", dedication: "For you" },
    });
    await saveTape(tape, [track("1"), track("2"), track("3", { duration_sec: 301 })]);

    const loaded = await loadTape(tape.id);
    expect(loaded?.tape).toEqual(tape);
    expect(loaded?.tracks.map((t) => t.track_id).sort()).toEqual(["dz_1", "dz_2", "dz_3"]);
    expect(loaded?.tracks.find((t) => t.track_id === "dz_3")).toMatchObject({
      title: "Song 3",
      duration_sec: 301,
      source_badge: "via Deezer",
    });
  });

  it("keeps the origin of Side B entries through save and load", async () => {
    const tape = makeMixtape({
      side_b: [
        { track_id: "dz_3", explainability_note: "More from Artist 1.", origin: "live" },
        { track_id: "dz_4", explainability_note: "Similar mood.", origin: "catalog" },
      ],
    });
    await saveTape(tape, [track("1"), track("2"), track("3"), track("4")]);

    expect((await loadTape(tape.id))?.tape.side_b.map((e) => e.origin)).toEqual(["live", "catalog"]);
    expect((await listTapes()).tapes[0].side_b.map((e) => e.origin)).toEqual(["live", "catalog"]);
    const [stored] = await raw("tapes");
    expect((stored.side_b as { origin: string }[]).map((e) => e.origin)).toEqual(["live", "catalog"]);
  });

  it("loads a tape saved with the legacy discovery origin as live, without a database upgrade", async () => {
    await putRaw("tapes", {
      ...makeMixtape(),
      side_b: [{ track_id: "dz_3", explainability_note: "Fresh pick: more.", origin: "discovery" }],
    });

    expect((await loadTape(makeMixtape().id))?.tape.side_b.map((e) => e.origin)).toEqual(["live"]);
    expect((await listTapes()).tapes[0].side_b.map((e) => e.origin)).toEqual(["live"]);
    const db = await openMixtapeDB();
    expect(db.version).toBe(1);
    db.close();
  });

  it("loads a tape saved before origin existed, as catalog, without a database upgrade", async () => {
    await putRaw("tapes", {
      ...makeMixtape(),
      side_b: [{ track_id: "dz_3", explainability_note: "Similar mood to your Side A." }],
    });

    const loaded = await loadTape(makeMixtape().id);
    expect(loaded?.tape.side_b).toEqual([
      { track_id: "dz_3", explainability_note: "Similar mood to your Side A.", origin: "catalog" },
    ]);
    expect((await listTapes()).skipped).toBe(0);
    const db = await openMixtapeDB();
    expect(db.version).toBe(1);
    db.close();
  });

  it("upserts: saving the same id again replaces the tape", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2")]);
    await saveTape(makeMixtape({ side_a: [{ track_id: "dz_1" }], format: "C-90" }), [track("1")]);

    const tapes = await raw("tapes");
    expect(tapes).toHaveLength(1);
    const loaded = await loadTape(makeMixtape().id);
    expect(loaded?.tape.side_a).toEqual([{ track_id: "dz_1" }]);
    expect(loaded?.tape.format).toBe("C-90");
  });

  it("returns only the metadata the tape has, so callers can see what is missing", async () => {
    await saveTape(makeMixtape(), [track("1")]);
    const loaded = await loadTape(makeMixtape().id);
    expect(loaded?.tracks.map((t) => t.track_id)).toEqual(["dz_1"]);
  });

  it("does not cache tracks that are not on the tape", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2"), track("99")]);
    expect((await raw("track_meta")).map((r) => r.track_id).sort()).toEqual(["dz_1", "dz_2"]);
  });

  it("returns null for a missing tape", async () => {
    expect(await loadTape(ID_A)).toBeNull();
  });

  it("never persists playback: raw store contents carry no playback or URL", async () => {
    const tape = makeMixtape({
      side_b: [{ track_id: "dz_3", explainability_note: "note", origin: "catalog" }],
    });
    const tracks = [
      track("1"),
      track("2", { playback: { type: "stream", url: "https://stream.example/secret-token.mp3" } }),
      track("3"),
    ];
    await saveTape(tape, tracks);

    const metas = await raw("track_meta");
    expect(metas).toHaveLength(3);
    for (const meta of metas) expect(meta).not.toHaveProperty("playback");
    const dump = JSON.stringify([await raw("tapes"), metas]);
    expect(dump).not.toContain("playback");
    expect(dump).not.toContain("secret-token");
    expect(dump).not.toContain("cdnt-preview");
  });

  it("keeps audio_features in the cached metadata", async () => {
    const features = { energy: 0.7, valence: 0.3, tempo: 128 };
    await saveTape(makeMixtape(), [track("1", { audio_features: features }), track("2")]);
    const loaded = await loadTape(makeMixtape().id);
    expect(loaded?.tracks.find((t) => t.track_id === "dz_1")?.audio_features).toEqual(features);
  });

  it("refuses to save a tape that would not load again, and writes nothing", async () => {
    const tooMany = makeMixtape({
      side_a: Array.from({ length: 101 }, (_, i) => ({ track_id: `dz_${i + 1}` })),
    });
    await expect(saveTape(tooMany, [])).rejects.toBeInstanceOf(InvalidTapeError);
    expect(await raw("tapes")).toEqual([]);
  });

  it("skips metadata that cannot be stored and still saves the tape", async () => {
    // A zero duration is not valid metadata.
    await saveTape(makeMixtape(), [track("1"), track("2", { duration_sec: 0 })]);
    expect(await raw("tapes")).toHaveLength(1);
    expect((await raw("track_meta")).map((r) => r.track_id)).toEqual(["dz_1"]);
  });
});

describe("persistent storage request", () => {
  it("asks once, on the first saved tape, and ignores the answer", async () => {
    const persist = vi.fn().mockResolvedValue(false);
    vi.stubGlobal("navigator", { ...navigator, storage: { persist } });

    await saveTape(makeMixtape({ id: ID_A }), [track("1")]);
    expect(persist).toHaveBeenCalledTimes(1);

    await saveTape(makeMixtape({ id: ID_B }), [track("1")]);
    await saveTape(makeMixtape({ id: ID_A }), [track("1")]);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("survives a missing or failing persist()", async () => {
    vi.stubGlobal("navigator", { ...navigator, storage: {} });
    await expect(saveTape(makeMixtape({ id: ID_A }), [track("1")])).resolves.toBeUndefined();

    await deleteTape(ID_A);
    vi.stubGlobal("navigator", {
      ...navigator,
      storage: { persist: () => Promise.reject(new Error("denied")) },
    });
    await expect(saveTape(makeMixtape({ id: ID_A }), [track("1")])).resolves.toBeUndefined();

    await deleteTape(ID_A);
    vi.stubGlobal("navigator", {
      ...navigator,
      storage: {
        persist: () => {
          throw new Error("sync failure");
        },
      },
    });
    await expect(saveTape(makeMixtape({ id: ID_A }), [track("1")])).resolves.toBeUndefined();
  });
});

describe("listTapes", () => {
  it("returns tapes newest first by updated_at", async () => {
    await saveTape(makeMixtape({ id: ID_A, updated_at: "2024-01-10T00:00:00.000Z" }), []);
    await saveTape(makeMixtape({ id: ID_B, updated_at: "2024-03-10T00:00:00.000Z" }), []);
    await saveTape(makeMixtape({ id: ID_C, updated_at: "2024-02-10T00:00:00.000Z" }), []);

    const { tapes, skipped } = await listTapes();
    expect(tapes.map((t) => t.id)).toEqual([ID_B, ID_C, ID_A]);
    expect(skipped).toBe(0);
  });

  it("sorts by instant, not by string, when timestamps use different offsets", async () => {
    await saveTape(makeMixtape({ id: ID_A, updated_at: "2024-01-10T10:00:00+05:00" }), []); // 05:00Z
    await saveTape(makeMixtape({ id: ID_B, updated_at: "2024-01-10T08:00:00.000Z" }), []);
    expect((await listTapes()).tapes.map((t) => t.id)).toEqual([ID_B, ID_A]);
  });

  it("returns an empty list for an empty database", async () => {
    expect(await listTapes()).toEqual({ tapes: [], skipped: 0 });
  });

  it("skips corrupted records and counts them", async () => {
    await saveTape(makeMixtape({ id: ID_A }), []);
    await putRaw("tapes", { id: "broken-1", schema_version: 1 });
    await putRaw("tapes", { id: "broken-2", schema_version: 99, format: "C-60" });
    await putRaw("tapes", { ...makeMixtape({ id: ID_B }), side_a: [{ track_id: "bad id" }] });

    const { tapes, skipped } = await listTapes();
    expect(tapes.map((t) => t.id)).toEqual([ID_A]);
    expect(skipped).toBe(3);
  });

  it("does not crash loading a corrupted tape: it returns null", async () => {
    await putRaw("tapes", { id: ID_A, schema_version: 99 });
    expect(await loadTape(ID_A)).toBeNull();
  });

  it("ignores corrupted track metadata and keeps the rest", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2")]);
    await putRaw("track_meta", { track_id: "dz_2", title: 5 });
    const loaded = await loadTape(makeMixtape().id);
    expect(loaded?.tracks.map((t) => t.track_id)).toEqual(["dz_1"]);
  });
});

describe("deleteTape", () => {
  it("removes only that tape and keeps the others", async () => {
    await saveTape(makeMixtape({ id: ID_A }), [track("1")]);
    await saveTape(makeMixtape({ id: ID_B }), [track("1")]);
    await deleteTape(ID_A);
    expect((await listTapes()).tapes.map((t) => t.id)).toEqual([ID_B]);
    expect(await loadTape(ID_B)).not.toBeNull();
  });

  it("is a no-op for an unknown id", async () => {
    await expect(deleteTape(ID_A)).resolves.toBeUndefined();
  });
});

describe("Side B languages in storage", () => {
  it("round-trips the selection and the entry languages", async () => {
    const tape = makeMixtape({
      id: ID_A,
      side_b: [{ track_id: "dz_3", explainability_note: "n", origin: "live", language: "es" }],
      side_b_languages: ["en", "es"],
    });
    await saveTape(tape, [track("1"), track("2"), track("3")]);
    const loaded = await loadTape(ID_A);
    expect(loaded?.tape.side_b_languages).toEqual(["en", "es"]);
    expect(loaded?.tape.side_b[0].language).toBe("es");
    expect((await listTapes()).tapes[0].side_b_languages).toEqual(["en", "es"]);
    expect((await raw("tapes"))[0].side_b_languages).toEqual(["en", "es"]);
  });

  it("loads a tape stored before the field existed, as any language, and saves it back unchanged", async () => {
    const old = makeMixtape({ id: ID_B });
    await putRaw("tapes", old);
    expect(Object.keys((await raw("tapes"))[0])).not.toContain("side_b_languages");

    const loaded = await loadTape(ID_B);
    expect(loaded?.tape.side_b_languages).toBeUndefined();
    expect(loaded?.tape.schema_version).toBe(1);

    await saveTape(loaded!.tape, [track("1"), track("2")]);
    expect((await raw("tapes"))[0]).not.toHaveProperty("side_b_languages");
  });

  it("keeps the database version: the field needs no migration", async () => {
    const db = await openMixtapeDB();
    try {
      expect(db.version).toBe(1);
    } finally {
      db.close();
    }
  });

  it("lists a tape with a corrupt selection, read as any language", async () => {
    await putRaw("tapes", { ...makeMixtape({ id: ID_C }), side_b_languages: ["xx"] });
    const { tapes, skipped } = await listTapes();
    expect(skipped).toBe(0);
    expect(tapes).toHaveLength(1);
    expect(tapes[0].side_b_languages).toBeUndefined();
  });
});

describe("tape design version in storage", () => {
  const v1Record = (id: string) => ({
    ...makeMixtape({ id }),
    design: {
      schema_version: 1,
      shell: "neon",
      j_card: { title: "Night drive", typography: "pencil", ink: "blue" },
      center_sticker: { text: "Side A", typography: "marker", ink: "black" },
      dedication: "For Ana",
    },
  });

  it("loads and lists a tape stored with a version 1 design, as version 2 with defaults", async () => {
    await putRaw("tapes", v1Record(ID_A));

    const loaded = await loadTape(ID_A);
    expect(loaded?.tape.design).toMatchObject({
      schema_version: 2,
      shell: "neon",
      label_template: "classic_lined",
      spine: { text: "", typography: "printed", ink: "black" },
      side_notes: { a: "", b: "" },
      dedication: "For Ana",
    });
    expect(loaded?.tape.design.j_card.title).toBe("Night drive");

    const listed = await listTapes();
    expect(listed.skipped).toBe(0);
    expect(listed.tapes[0].design.schema_version).toBe(2);
  });

  it("leaves the stored record alone on read, and writes version 2 when the tape is saved", async () => {
    await putRaw("tapes", v1Record(ID_A));
    const loaded = await loadTape(ID_A);
    expect(((await raw("tapes"))[0].design as { schema_version: number }).schema_version).toBe(1);

    await saveTape(loaded!.tape, []);
    const stored = (await raw("tapes"))[0].design as Record<string, unknown>;
    expect(stored.schema_version).toBe(2);
    expect(stored).toHaveProperty("spine");
    expect(stored).toHaveProperty("side_notes");
    expect(stored).toHaveProperty("label_template", "classic_lined");
  });

  it("persists every version 2 field through save and load", async () => {
    const tape = makeMixtape({
      id: ID_B,
      design: {
        ...DEFAULT_TAPE_DESIGN,
        shell: "matte_black",
        label_template: "typewriter_card",
        spine: { text: "Summer ’94", typography: "pencil", ink: "green" },
        side_notes: { a: "Daytime", b: "Night drive" },
      },
    });
    await saveTape(tape, []);
    expect((await loadTape(ID_B))?.tape.design).toEqual(tape.design);
    expect((await listTapes()).tapes[0].design).toEqual(tape.design);
  });

  it("keeps the database version: the design is a field inside the tape record, so no upgrade is needed", async () => {
    const db = await openMixtapeDB();
    try {
      expect(db.version).toBe(1);
    } finally {
      db.close();
    }
  });
});

