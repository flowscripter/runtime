import { describe, expect, mock, test } from "bun:test";
import type {
  DataEntry,
  FlowscripterComponent,
} from "@flowscripter/plugin-api";
import {
  createMemoryDatastore,
  createMemorySession,
  createRuntime,
  DEFAULT_SESSION_HANDLE,
  MEMORY_DATASTORE_HANDLE,
} from "../index.ts";
import { createSessionManager } from "../src/default-session-manager.ts";

const entry = (): DataEntry => ({ modelHandle: "model" });

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}

function makeLogger() {
  return {
    debug: mock((_m: string | (() => string), _f?: unknown) => {}),
    info: mock((_m: string, _f?: unknown) => {}),
    warn: mock((_m: string, _f?: unknown) => {}),
    error: mock((_m: string, _f?: unknown, _c?: unknown) => {}),
  };
}

describe("memory session", () => {
  test("add is idempotent, remove reports presence, order is insertion order", async () => {
    const session = createMemorySession();
    const a = entry();
    const b = entry();
    session.add(a);
    session.add(b);
    session.add(a);
    expect(await collect(session.getAllDataEntries())).toEqual([a, b]);
    expect(session.remove(a)).toBe(true);
    expect(session.remove(a)).toBe(false);
    expect(await collect(session.getAllDataEntries())).toEqual([b]);
  });

  test("iteration uses a snapshot taken when iteration starts", async () => {
    const session = createMemorySession();
    session.add(entry());
    const seen: DataEntry[] = [];
    for await (const item of session.getAllDataEntries()) {
      seen.push(item);
      session.add(entry());
      session.remove(item);
    }
    expect(seen).toHaveLength(1);
    expect(await collect(session.getAllDataEntries())).toHaveLength(1);
  });

  test("has no graph by default", () => {
    expect(createMemorySession().graph).toBeUndefined();
  });
});

describe("memory datastore", () => {
  test("snapshot iteration survives adds during iteration", async () => {
    const store = createMemoryDatastore();
    store.add(entry());
    store.add(entry());
    let count = 0;
    for await (const _ of store.getAllDataEntries()) {
      store.add(entry());
      count++;
    }
    expect(count).toBe(2);
    expect(await collect(store.getAllDataEntries())).toHaveLength(4);
  });

  test("add is idempotent and remove reports presence", async () => {
    const store = createMemoryDatastore();
    const e = entry();
    store.add(e);
    store.add(e);
    expect(await collect(store.getAllDataEntries())).toEqual([e]);
    expect(store.remove(e)).toBe(true);
    expect(store.remove(e)).toBe(false);
  });
});

describe("SessionManager", () => {
  test("default session and built-in datastore handles", async () => {
    const { registry, datastoreManager, sessionManager } =
      createRuntime().context;
    expect(
      (await Array.fromAsync(sessionManager.getAll())).map(
        ({ handle }) => handle,
      ),
    ).toEqual([DEFAULT_SESSION_HANDLE]);
    expect(
      (await Array.fromAsync(registry.getAllDatastores())).map(
        ({ handle }) => handle,
      ),
    ).toEqual([MEMORY_DATASTORE_HANDLE]);
    expect(
      (await Array.fromAsync(datastoreManager.getAll())).map(
        ({ handle }) => handle,
      ),
    ).toEqual([MEMORY_DATASTORE_HANDLE]);
    expect(await Array.fromAsync(registry.getAllDataModels())).toEqual([]);
  });

  test("public session manager exposes only getAll and get", () => {
    const { sessionManager } = createRuntime().context;
    expect("create" in sessionManager).toBe(false);
    expect("remove" in sessionManager).toBe(false);
  });

  test("adopt rejects duplicate and empty handles", async () => {
    const manager = createSessionManager();
    manager.adopt("a", createMemorySession());
    expect(() => manager.adopt("a", createMemorySession())).toThrow(
      /already exists/,
    );
    expect(() => manager.adopt("", createMemorySession())).toThrow(TypeError);
    expect(
      (await Array.fromAsync(manager.getAll())).map(({ handle }) => handle),
    ).toEqual(["a"]);
  });

  test("getAll yields session handles and get resolves them", async () => {
    const manager = createSessionManager();
    const session = createMemorySession();
    manager.adopt("x", session);
    expect(await Array.fromAsync(manager.getAll())).toEqual([
      { handle: "x", kind: "session" },
    ]);
    expect(await manager.get("x")).toBe(session);
    expect(await manager.get("missing")).toBeUndefined();
  });

  test("getAll snapshots when iteration starts", async () => {
    const manager = createSessionManager();
    manager.adopt("a", createMemorySession());
    const seen: string[] = [];
    for await (const { handle } of manager.getAll()) {
      seen.push(handle);
      if (handle === "a") manager.adopt("b", createMemorySession());
    }
    expect(seen).toEqual(["a"]);
    expect(await Array.fromAsync(manager.getAll())).toHaveLength(2);
  });
});

describe("registerComponent", () => {
  test("lists handles by kind and resolves them to the component objects", async () => {
    const runtime = createRuntime();
    const store = createMemoryDatastore();
    const model: FlowscripterComponent = { config: {} };
    runtime.registerComponent("ds", store, "datastore");
    runtime.registerComponent("dm", model, "dataModel");
    const { registry, datastoreManager } = runtime.context;
    runtime.registerComponent("ds2", createMemoryDatastore(), "datastore");
    expect(
      (await Array.fromAsync(datastoreManager.getAll())).map(
        ({ handle }) => handle,
      ),
    ).toEqual(["memory", "ds", "ds2"]);
    expect(await Array.fromAsync(registry.getAllDataModels())).toEqual([
      { handle: "dm", kind: "dataModel" },
    ]);
    expect(await registry.getDatastore("ds")).toBe(store);
    expect(await datastoreManager.get("ds")).toBe(store);
    expect(await registry.getDataModel("dm")).toBe(model);
    // a handle of the other kind, or an unknown one, resolves to undefined
    expect(await registry.getDatastore("dm")).toBeUndefined();
    expect(await registry.getDataModel("ds")).toBeUndefined();
    expect(await datastoreManager.get("missing")).toBeUndefined();
  });

  test("listing snapshots when iteration starts", async () => {
    const runtime = createRuntime();
    const seen: string[] = [];
    for await (const {
      handle,
    } of runtime.context.registry.getAllDatastores()) {
      seen.push(handle);
      if (handle === "memory")
        runtime.registerComponent("ds", createMemoryDatastore(), "datastore");
    }
    expect(seen).toEqual(["memory"]);
  });

  test("handles are structured-cloneable", async () => {
    const handles = await Array.fromAsync(
      createRuntime().context.registry.getAllDatastores(),
    );
    expect(structuredClone(handles)).toEqual(handles);
  });

  test("rejects duplicate, empty handles and unknown kinds", () => {
    const runtime = createRuntime();
    runtime.registerComponent("a", { config: 1 }, "dataModel");
    expect(() =>
      runtime.registerComponent("a", { config: 1 }, "dataModel"),
    ).toThrow(/already/);
    expect(() =>
      runtime.registerComponent("memory", { config: 1 }, "dataModel"),
    ).toThrow(/already/);
    expect(() =>
      runtime.registerComponent("", { config: 1 }, "dataModel"),
    ).toThrow(TypeError);
    expect(() =>
      runtime.registerComponent("b", { config: 1 }, "registry" as never),
    ).toThrow(/Unknown component kind/);
  });

  test("unregister calls dispose and reports unknown handles", async () => {
    const runtime = createRuntime();
    const dispose = mock(async () => {});
    runtime.registerComponent("a", { config: 1, dispose }, "dataModel");
    expect(await runtime.unregisterComponent("a")).toBe(true);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(await runtime.unregisterComponent("a")).toBe(false);
    expect(
      await Array.fromAsync(runtime.context.registry.getAllDataModels()),
    ).toEqual([]);
    runtime.registerComponent("a", { config: 1 }, "dataModel");
  });

  test("unregister logs a throwing dispose", async () => {
    const logger = makeLogger();
    const runtime = createRuntime({ logger });
    const boom = new Error("boom");
    runtime.registerComponent(
      "a",
      {
        config: 1,
        dispose: () => {
          throw boom;
        },
      },
      "dataModel",
    );
    expect(await runtime.unregisterComponent("a")).toBe(true);
    expect(logger.error).toHaveBeenCalledWith(
      "Component dispose threw",
      { handle: "a" },
      boom,
    );
  });
});

describe("dispose with components", () => {
  test("disposes in reverse registration order and isolates errors", async () => {
    const logger = makeLogger();
    const runtime = createRuntime({ logger });
    const order: string[] = [];
    const boom = new Error("boom");
    runtime.registerComponent(
      "a",
      { config: 1, dispose: async () => void order.push("a") },
      "dataModel",
    );
    runtime.registerComponent(
      "b",
      {
        config: 1,
        dispose: () => {
          order.push("b");
          throw boom;
        },
      },
      "dataModel",
    );
    runtime.registerComponent(
      "c",
      {
        config: 1,
        dispose: async () => {
          await Promise.resolve();
          order.push("c");
          throw boom;
        },
      },
      "dataModel",
    );
    await runtime.dispose();
    expect(order).toEqual(["c", "b", "a"]);
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      "Component dispose threw",
      { handle: "b" },
      boom,
    );
    expect(logger.error).toHaveBeenCalledWith(
      "Component dispose threw",
      { handle: "c" },
      boom,
    );
  });

  test("further registration throws, dispose is idempotent", async () => {
    const dispose = mock(async () => {});
    const runtime = createRuntime();
    runtime.registerComponent("a", { config: 1, dispose }, "dataModel");
    const first = runtime.dispose();
    expect(runtime.dispose()).toBe(first);
    await first;
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(() =>
      runtime.registerComponent("b", { config: 1 }, "dataModel"),
    ).toThrow(/disposed/);
    expect(await runtime.unregisterComponent("a")).toBe(false);
  });

  test("sinks stay open until async component disposal completes, then close", async () => {
    const logger = makeLogger();
    const runtime = createRuntime({ logger });
    runtime.registerComponent(
      "a",
      { config: 1, dispose: async () => {} },
      "dataModel",
    );
    const done = runtime.dispose();
    runtime.logger.error("during");
    await done;
    runtime.logger.error("after");
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});

describe("isolation of components", () => {
  test("two runtimes do not share registry, sessions or datastores", async () => {
    const session = createMemorySession();
    const a = createRuntime({ session });
    const b = createRuntime();
    a.registerComponent("x", { config: 1 }, "dataModel");
    session.add(entry());
    expect(
      await Array.fromAsync(b.context.registry.getAllDataModels()),
    ).toEqual([]);
    expect(
      await Array.fromAsync(b.context.sessionManager.getAll()),
    ).toHaveLength(1);
    expect(await collect(b.context.session.getAllDataEntries())).toEqual([]);
    expect(b.context.session).not.toBe(a.context.session);
    b.registerComponent("x", { config: 1 }, "dataModel");
  });
});
