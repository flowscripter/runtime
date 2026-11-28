import type { Session, SessionManager } from "@flowscripter/plugin-api";
import { createSession } from "./default-session.ts";
import { assertHandle } from "./registry.ts";

export interface InternalSessionManager extends SessionManager {
  /** Adopts an existing session under a handle. */
  adopt(handle: string, session: Session): void;
}

export function createSessionManager(): InternalSessionManager {
  const sessions = new Map<string, Session>();
  const adopt = (handle: string, session: Session) => {
    assertHandle(handle);
    if (sessions.has(handle)) {
      throw new Error(`Session already exists: ${handle}`);
    }
    sessions.set(handle, session);
  };
  return {
    adopt,
    getAll: () => Array.from(sessions),
    async create(handle) {
      const session = createSession();
      adopt(handle, session);
      return session;
    },
    async remove(handle) {
      return sessions.delete(handle);
    },
  };
}
