import type { DataEntry, Session } from "@flowscripter/plugin-api";
import { iterate } from "./data.ts";

export interface MemorySession extends Session {
  add(entry: DataEntry): void;
  remove(entry: DataEntry): boolean;
}

/** In-memory session: `add` is idempotent per entry object; iteration is in insertion order. */
export function createMemorySession(): MemorySession {
  const entries = new Set<DataEntry>();
  return {
    getAllDataEntries: () => iterate(entries),
    add(entry) {
      entries.add(entry);
    },
    remove: (entry) => entries.delete(entry),
  };
}
