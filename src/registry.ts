import type {
  ComponentHandle,
  ComponentKind as HandleKind,
  DataModel,
  Datastore,
  DatastoreManager,
  FlowscripterComponent,
  Registry,
} from "@flowscripter/plugin-api";

export function assertHandle(handle: unknown): asserts handle is string {
  if (typeof handle !== "string" || handle.length === 0) {
    throw new TypeError("Handle must be a non-empty string");
  }
}

/** The kinds of component a runtime registers; sessions are adopted separately. */
export type ComponentKind = Exclude<HandleKind, "session">;

const KINDS: ReadonlyArray<ComponentKind> = ["datastore", "dataModel"];

export interface ComponentRegistry {
  readonly registry: Registry;
  readonly datastoreManager: DatastoreManager;
  register(
    handle: string,
    component: FlowscripterComponent,
    kind: ComponentKind,
  ): void;
  /** Removes and returns the component, or undefined if the handle is unknown. */
  unregister(handle: string): FlowscripterComponent | undefined;
  /** Removes and returns all components in reverse registration order. */
  drain(): Array<[string, FlowscripterComponent]>;
}

export function createComponentRegistry(): ComponentRegistry {
  // Map preserves registration order; handles are unique across kinds
  const components = new Map<
    string,
    { kind: ComponentKind; component: FlowscripterComponent }
  >();

  // The snapshot is taken when iteration starts, so registration during iteration is safe
  async function* handles(
    kind: ComponentKind,
  ): AsyncGenerator<ComponentHandle> {
    const snapshot = Array.from(components).filter(
      ([, entry]) => entry.kind === kind,
    );
    for (const [handle] of snapshot) {
      yield { handle, kind };
    }
  }

  // Resolving a handle locally returns the component object itself, with no proxy
  const lookup = async <T>(
    kind: ComponentKind,
    handle: string,
  ): Promise<T | undefined> => {
    const entry = components.get(handle);
    return entry?.kind === kind ? (entry.component as T) : undefined;
  };

  return {
    registry: {
      getAllDatastores: () => handles("datastore"),
      getAllDataModels: () => handles("dataModel"),
      getDatastore: (handle) => lookup<Datastore>("datastore", handle),
      getDataModel: (handle) => lookup<DataModel>("dataModel", handle),
    },
    datastoreManager: {
      getAll: () => handles("datastore"),
      get: (handle) => lookup<Datastore>("datastore", handle),
    },
    register(handle, component, kind) {
      assertHandle(handle);
      if (!KINDS.includes(kind)) {
        throw new TypeError(
          `Unknown component kind: ${String(kind)} (expected ${KINDS.join(", ")})`,
        );
      }
      if (typeof component !== "object" || component === null) {
        throw new TypeError("Component must be an object");
      }
      if (components.has(handle)) {
        throw new Error(`Component already registered: ${handle}`);
      }
      components.set(handle, { kind, component });
    },
    unregister(handle) {
      const entry = components.get(handle);
      components.delete(handle);
      return entry?.component;
    },
    drain() {
      const all = Array.from(
        components,
        ([handle, entry]): [string, FlowscripterComponent] => [
          handle,
          entry.component,
        ],
      ).reverse();
      components.clear();
      return all;
    },
  };
}
