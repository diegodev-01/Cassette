import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Mixtape } from "../domain/mixtape";
import type { TrackMeta } from "../domain/trackMeta";

export const DB_NAME = "mixtape-resurrection";
export const DB_VERSION = 1;

export const TAPES_STORE = "tapes";
export const TRACK_META_STORE = "track_meta";

export interface MixtapeDB extends DBSchema {
  tapes: {
    key: string;
    value: Mixtape;
    indexes: { updated_at: string };
  };
  track_meta: {
    key: string;
    value: TrackMeta;
  };
}

export type MixtapeDatabase = IDBPDatabase<MixtapeDB>;

/** The browser has no usable IndexedDB (for example some private modes). */
export class StorageUnavailableError extends Error {
  constructor(message = "Saved tapes are unavailable on this device") {
    super(message);
    this.name = "StorageUnavailableError";
  }
}

/**
 * Opens the database, creating or migrating it as needed. Callers close it when done.
 * Add a `case` per version below, each falling through to the next, so an old database
 * walks through every migration in order.
 */
export async function openMixtapeDB(): Promise<MixtapeDatabase> {
  if (typeof indexedDB === "undefined") throw new StorageUnavailableError();
  try {
    return await openDB<MixtapeDB>(DB_NAME, DB_VERSION, {
      upgrade(db, oldVersion) {
        switch (oldVersion) {
          case 0: {
            const tapes = db.createObjectStore(TAPES_STORE, { keyPath: "id" });
            tapes.createIndex("updated_at", "updated_at");
            db.createObjectStore(TRACK_META_STORE, { keyPath: "track_id" });
          }
        }
      },
    });
  } catch (error) {
    throw new StorageUnavailableError(
      error instanceof Error ? error.message : "Saved tapes are unavailable on this device",
    );
  }
}
