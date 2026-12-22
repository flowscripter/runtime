import type { Session, SessionManager } from "@flowscripter/plugin-api";
import { assertHandle } from "./registry.ts";

export interface InternalSessionManager extends SessionManager {
  /** Adopts an existing session under a handle. */
  adopt(handle: string, session: Session): void;
}

export function createSessionManager(): InternalSessionManager {
  const sessions = new Map<string, Session>();
  return {
    adopt(handle, session) {
      assertHandle(handle);
      if (sessions.has(handle)) {
        throw new Error(`Session already exists: ${handle}`);
      }
      sessions.set(handle, session);
    },
    async *getAll() {
      // The snapshot is taken when iteration starts, so adoption during iteration is safe
      for (const handle of Array.from(sessions.keys())) {
        yield { handle, kind: "session" };
      }
    },
    get: async (handle) => sessions.get(handle),
  };
}
