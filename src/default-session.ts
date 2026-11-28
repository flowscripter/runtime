import type { Session } from "@flowscripter/plugin-api";
import { createDataCollection } from "./data.ts";

export function createSession(): Session {
  return { inputs: createDataCollection(), results: createDataCollection() };
}
