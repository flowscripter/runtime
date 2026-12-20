import { describe, expect, mock, test } from "bun:test";
import type { ExtensionInfo, PluginManager } from "@flowscripter/dynamic-plugin-framework";
import {
  COMPONENT_NAME_KEY,
  COMPONENT_VERSION_KEY,
  ComponentConfigError,
  FLOWSCRIPTER_DATA_MODEL,
  FLOWSCRIPTER_DATASTORE,
} from "@flowscripter/plugin-api";
import type { RuntimeContext } from "@flowscripter/plugin-api";
import { createComponentPluginManager, createRuntime, MEMORY_DATASTORE_HANDLE } from "../index.ts";

interface StubExtension {
  extensionHandle: string;
  extensionPoint: string;
  factory: unknown;
  extensionData?: ReadonlyMap<string, string>;
  pluginData?: ReadonlyMap<string, string>;
}

function stubPluginManager(extensions: StubExtension[]) {
  const registered: string[] = [];
  const manager = {
    registerExtensions: mock(async (point: string) => {
      registered.push(point);
    }),
    refresh: async () => {},
    getRegisteredExtensions: async (point: string): Promise<ReadonlyArray<ExtensionInfo>> =>
      extensions
        .filter((e) => e.extensionPoint === point && registered.includes(point))
        .map(({ extensionHandle, extensionData, pluginData }) => ({
          extensionHandle,
          extensionData,
          pluginData,
        })),
    instantiate: async (handle: string) => {
      const extension = extensions.find((e) => e.extensionHandle === handle);
      if (!extension) throw new Error(`unknown ${handle}`);
      return extension.factory;
    },
  } satisfies PluginManager;
  return manager;
}

function component(config: unknown, dispose?: () => void) {
  return { config, dispose };
}

function factory(defaultConfig?: unknown) {
  const create = mock(async (_context: RuntimeContext, config: unknown) => component(config));
  return { defaultConfig, create };
}

function makeLogger() {
  return {
    debug: mock(() => {}),
    info: mock(() => {}),
    warn: mock(() => {}),
    error: mock((_m: string, _f?: unknown, _c?: unknown) => {}),
  };
}

describe("component plugin manager", () => {
  test("registers datastores then data models under the plugin ID", async () => {
    const runtime = createRuntime();
    const datastore = factory({ size: 1 });
    const dataModel = factory();
    const manager = createComponentPluginManager({
      runtime,
      pluginManager: stubPluginManager([
        {
          extensionHandle: "0:model-plugin:0",
          extensionPoint: FLOWSCRIPTER_DATA_MODEL,
          factory: dataModel,
        },
        {
          extensionHandle: "0:@scope/store:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: datastore,
        },
      ]),
    });
    await manager.load();

    expect(Array.from(runtime.context.registry.getAllDatastores()).map(([h]) => h)).toEqual([
      MEMORY_DATASTORE_HANDLE,
      "@scope/store",
    ]);
    expect(Array.from(runtime.context.registry.getAllDataModels()).map(([h]) => h)).toEqual([
      "model-plugin",
    ]);
    expect(datastore.create).toHaveBeenCalledWith(runtime.context, { size: 1 });
    expect(manager.list().map((c) => [c.handle, c.kind, c.status])).toEqual([
      ["@scope/store", "datastore", "registered"],
      ["model-plugin", "dataModel", "registered"],
    ]);
  });

  test("suffixes the kind when a plugin provides both kinds", async () => {
    const runtime = createRuntime();
    const manager = createComponentPluginManager({
      runtime,
      pluginManager: stubPluginManager([
        {
          extensionHandle: "0:both:0",
          extensionPoint: FLOWSCRIPTER_DATA_MODEL,
          factory: factory(),
        },
        { extensionHandle: "0:both:1", extensionPoint: FLOWSCRIPTER_DATASTORE, factory: factory() },
      ]),
    });
    await manager.load();
    expect(manager.list().map((c) => c.handle)).toEqual(["both#datastore", "both#dataModel"]);
    expect(Array.from(runtime.context.registry.getAllDataModels()).map(([h]) => h)).toEqual([
      "both#dataModel",
    ]);
  });

  test("keeps a plugin ID containing ':' and falls back to an unparseable handle", async () => {
    const runtime = createRuntime();
    const manager = createComponentPluginManager({
      runtime,
      pluginManager: stubPluginManager([
        {
          extensionHandle: "1:https://x/p.js:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: factory(),
        },
        { extensionHandle: "opaque", extensionPoint: FLOWSCRIPTER_DATASTORE, factory: factory() },
      ]),
    });
    await manager.load();
    expect(manager.list().map((c) => c.handle)).toEqual(["https://x/p.js", "opaque"]);
  });

  test("passes the runtime component config over the default config", async () => {
    const runtime = createRuntime({ config: { components: { store: { size: 9 } } } });
    const datastore = factory({ size: 1 });
    await createComponentPluginManager({
      runtime,
      pluginManager: stubPluginManager([
        {
          extensionHandle: "0:store:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: datastore,
        },
      ]),
    }).load();
    expect(datastore.create).toHaveBeenCalledWith(runtime.context, { size: 9 });
  });

  test("lists name, version and plugin data", async () => {
    const pluginData = new Map([["pluginApiVersion", "^2.0.0"]]);
    const manager = createComponentPluginManager({
      runtime: createRuntime(),
      pluginManager: stubPluginManager([
        {
          extensionHandle: "0:store:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: factory(),
          extensionData: new Map([
            [COMPONENT_NAME_KEY, "Store"],
            [COMPONENT_VERSION_KEY, "1.2.3"],
          ]),
          pluginData,
        },
      ]),
    });
    expect(manager.list()).toEqual([]);
    await manager.load();
    expect(manager.list()).toEqual([
      {
        handle: "store",
        kind: "datastore",
        extensionHandle: "0:store:0",
        componentName: "Store",
        componentVersion: "1.2.3",
        pluginData,
        status: "registered",
      },
    ]);
  });

  test("logs and skips failing components and loads the others", async () => {
    const logger = makeLogger();
    const runtime = createRuntime({ logger });
    const dispose = mock(() => {});
    const manager = createComponentPluginManager({
      runtime,
      pluginManager: stubPluginManager([
        {
          extensionHandle: "0:bad-config:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: {
            create: async () => {
              throw new ComponentConfigError("size must be positive", { field: "size" });
            },
          },
        },
        {
          extensionHandle: "0:throws:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: {
            create: async () => {
              throw new Error("boom");
            },
          },
        },
        {
          extensionHandle: "0:not-a-factory:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: {},
        },
        {
          extensionHandle: "0:missing:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: undefined,
        },
        {
          extensionHandle: "0:memory:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: { create: async () => component(undefined, dispose) },
        },
        {
          extensionHandle: "0:good:0",
          extensionPoint: FLOWSCRIPTER_DATA_MODEL,
          factory: factory(),
        },
      ]),
    });
    await manager.load();

    expect(manager.list().map((c) => [c.handle, c.status, c.reason])).toEqual([
      ["bad-config", "skipped", "size must be positive"],
      ["throws", "skipped", "boom"],
      ["not-a-factory", "skipped", "Extension factory did not return a ComponentFactory"],
      ["missing", "skipped", "Extension factory did not return a ComponentFactory"],
      ["memory", "skipped", "Component already registered: memory"],
      ["good", "registered", undefined],
    ]);
    expect(logger.error.mock.calls.map(([message]) => message)).toEqual([
      "Invalid component config, skipping",
      "Component failed to load, skipping",
      "Component failed to load, skipping",
      "Component failed to load, skipping",
      "Component failed to load, skipping",
    ]);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(Array.from(runtime.context.registry.getAllDataModels()).map(([h]) => h)).toEqual([
      "good",
    ]);
  });

  test("logs a throwing dispose of a component that could not be registered", async () => {
    const logger = makeLogger();
    const runtime = createRuntime({ logger });
    await createComponentPluginManager({
      runtime,
      pluginManager: stubPluginManager([
        {
          extensionHandle: "0:memory:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: {
            create: async () =>
              component(undefined, () => {
                throw new Error("dispose failed");
              }),
          },
        },
      ]),
    }).load();
    expect(logger.error.mock.calls.map(([message]) => message)).toEqual([
      "Component failed to load, skipping",
      "Component dispose threw",
    ]);
  });

  test("load runs once", async () => {
    const pluginManager = stubPluginManager([
      { extensionHandle: "0:store:0", extensionPoint: FLOWSCRIPTER_DATASTORE, factory: factory() },
    ]);
    const manager = createComponentPluginManager({ runtime: createRuntime(), pluginManager });
    const first = manager.load();
    expect(manager.load()).toBe(first);
    await first;
    expect(pluginManager.registerExtensions).toHaveBeenCalledTimes(2);
    expect(manager.list()).toHaveLength(1);
  });

  test("skips components after the runtime is disposed", async () => {
    const runtime = createRuntime();
    await runtime.dispose();
    const manager = createComponentPluginManager({
      runtime,
      pluginManager: stubPluginManager([
        {
          extensionHandle: "0:store:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: factory(),
        },
      ]),
    });
    await manager.load();
    expect(manager.list()[0]).toMatchObject({ status: "skipped", reason: "Runtime is disposed" });
  });

  test("main entry stays free of Bun and Node imports", async () => {
    const result = await Bun.build({
      entrypoints: [new URL("../index.ts", import.meta.url).pathname],
      target: "browser",
      external: ["@flowscripter/*"],
    });
    expect(result.success).toBe(true);
    const code = await result.outputs[0]!.text();
    expect(code).not.toMatch(/from\s*["'](node:|bun)/);
    expect(code).not.toMatch(/@flowscripter\//);
  });
});
