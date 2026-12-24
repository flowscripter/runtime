import { describe, expect, mock, test } from "bun:test";
import type {
  ExtensionInfo,
  PluginManager,
} from "@flowscripter/dynamic-plugin-framework";
import {
  COMPONENT_NAME_KEY,
  COMPONENT_VERSION_KEY,
  ComponentConfigError,
  FLOWSCRIPTER_DATA_MODEL,
  FLOWSCRIPTER_DATASTORE,
  PLUGIN_API_VERSION_KEY,
} from "@flowscripter/plugin-api";
import type { RuntimeContext } from "@flowscripter/plugin-api";
import {
  createComponentPluginManager,
  createRuntime,
  MEMORY_DATASTORE_HANDLE,
} from "../index.ts";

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
    getRegisteredExtensions: async (
      point: string,
    ): Promise<ReadonlyArray<ExtensionInfo>> =>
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
  const create = mock(async (_context: RuntimeContext, config: unknown) =>
    component(config),
  );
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

    expect(
      (await Array.fromAsync(runtime.context.registry.getAllDatastores())).map(
        ({ handle }) => handle,
      ),
    ).toEqual([MEMORY_DATASTORE_HANDLE, "@scope/store"]);
    expect(
      (await Array.fromAsync(runtime.context.registry.getAllDataModels())).map(
        ({ handle }) => handle,
      ),
    ).toEqual(["model-plugin"]);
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
        {
          extensionHandle: "0:both:1",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: factory(),
        },
      ]),
    });
    await manager.load();
    expect(manager.list().map((c) => c.handle)).toEqual([
      "both#datastore",
      "both#dataModel",
    ]);
    expect(
      (await Array.fromAsync(runtime.context.registry.getAllDataModels())).map(
        ({ handle }) => handle,
      ),
    ).toEqual(["both#dataModel"]);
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
        {
          extensionHandle: "opaque",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: factory(),
        },
      ]),
    });
    await manager.load();
    expect(manager.list().map((c) => c.handle)).toEqual([
      "https://x/p.js",
      "opaque",
    ]);
  });

  test("passes the runtime component config over the default config", async () => {
    const runtime = createRuntime({
      config: { components: { store: { size: 9 } } },
    });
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

  test("passes the component a copy of its config", async () => {
    const defaultConfig = { size: 1 };
    const runtime = createRuntime({
      config: { components: { store: { size: 9 } } },
    });
    const store = factory();
    const model = factory(defaultConfig);
    await createComponentPluginManager({
      runtime,
      pluginManager: stubPluginManager([
        {
          extensionHandle: "0:store:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: store,
        },
        {
          extensionHandle: "0:model:0",
          extensionPoint: FLOWSCRIPTER_DATA_MODEL,
          factory: model,
        },
      ]),
    }).load();
    expect(store.create.mock.calls[0]![1]).not.toBe(
      runtime.getComponentConfig("store"),
    );
    expect(model.create.mock.calls[0]![1]).toEqual(defaultConfig);
    expect(model.create.mock.calls[0]![1]).not.toBe(defaultConfig);
  });

  test("lists name, version and plugin data", async () => {
    const pluginData = new Map([["pluginApiVersion", "^3.0.0"]]);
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
              throw new ComponentConfigError("size must be positive", {
                field: "size",
              });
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
      [
        "not-a-factory",
        "skipped",
        "Extension factory did not return a ComponentFactory",
      ],
      [
        "missing",
        "skipped",
        "Extension factory did not return a ComponentFactory",
      ],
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
    expect(
      (await Array.fromAsync(runtime.context.registry.getAllDataModels())).map(
        ({ handle }) => handle,
      ),
    ).toEqual(["good"]);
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
      {
        extensionHandle: "0:store:0",
        extensionPoint: FLOWSCRIPTER_DATASTORE,
        factory: factory(),
      },
    ]);
    const manager = createComponentPluginManager({
      runtime: createRuntime(),
      pluginManager,
    });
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
    expect(manager.list()[0]).toMatchObject({
      status: "skipped",
      reason: "Runtime is disposed",
    });
  });

  test("leaves out incompatible plugins and warns once per plugin", async () => {
    const logger = makeLogger();
    const runtime = createRuntime({ logger });
    const compatible = factory();
    const incompatible = factory();
    const undeclared = factory();
    const manager = createComponentPluginManager({
      runtime,
      pluginManager: stubPluginManager([
        {
          extensionHandle: "0:good:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: compatible,
          pluginData: new Map([[PLUGIN_API_VERSION_KEY, "^2.0.0"]]),
        },
        {
          extensionHandle: "0:old:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: incompatible,
          pluginData: new Map([[PLUGIN_API_VERSION_KEY, "^1.0.0"]]),
        },
        {
          extensionHandle: "0:old:1",
          extensionPoint: FLOWSCRIPTER_DATA_MODEL,
          factory: incompatible,
          pluginData: new Map([[PLUGIN_API_VERSION_KEY, "^1.0.0"]]),
        },
        {
          extensionHandle: "0:bare:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: undeclared,
        },
      ]),
      pluginApiCheck: {
        hostPluginApiVersion: "2.2.2",
        satisfies: Bun.semver.satisfies,
      },
    });
    await manager.load();

    expect(
      manager.list().map(({ handle, status }) => [handle, status]),
    ).toEqual([
      ["good", "registered"],
      ["old#datastore", "incompatible"],
      ["bare", "incompatible"],
      ["old#dataModel", "incompatible"],
    ]);
    expect(manager.list()[1]!.reason).toBe(
      "the plugin needs plugin-api ^1.0.0, the host has 2.2.2",
    );
    expect(manager.list()[2]!.reason).toBe(
      "the plugin declares no pluginApiVersion",
    );
    expect(compatible.create).toHaveBeenCalledTimes(1);
    expect(incompatible.create).not.toHaveBeenCalled();
    expect(undeclared.create).not.toHaveBeenCalled();
    expect(
      logger.warn.mock.calls.map((call) => (call as unknown[])[1]),
    ).toEqual([
      {
        pluginId: "old",
        reason: "the plugin needs plugin-api ^1.0.0, the host has 2.2.2",
      },
      { pluginId: "bare", reason: "the plugin declares no pluginApiVersion" },
    ]);
  });

  test("refresh registers plugins added after load, once", async () => {
    const extensions: StubExtension[] = [
      {
        extensionHandle: "0:first:0",
        extensionPoint: FLOWSCRIPTER_DATASTORE,
        factory: factory(),
      },
    ];
    const pluginManager = stubPluginManager(extensions);
    const refresh = mock(pluginManager.refresh);
    const runtime = createRuntime();
    const manager = createComponentPluginManager({
      runtime,
      pluginManager: { ...pluginManager, refresh },
      pluginApiCheck: {
        hostPluginApiVersion: "2.2.2",
        satisfies: Bun.semver.satisfies,
      },
    });
    extensions[0]!.pluginData = new Map([[PLUGIN_API_VERSION_KEY, "^2.0.0"]]);
    await manager.load();

    const added = factory({ size: 2 });
    extensions.push(
      {
        extensionHandle: "0:added:0",
        extensionPoint: FLOWSCRIPTER_DATASTORE,
        factory: added,
        pluginData: new Map([[PLUGIN_API_VERSION_KEY, "^2.1.0"]]),
      },
      {
        extensionHandle: "0:too-new:0",
        extensionPoint: FLOWSCRIPTER_DATASTORE,
        factory: factory(),
        pluginData: new Map([[PLUGIN_API_VERSION_KEY, "^3.0.0"]]),
      },
    );
    await manager.refresh();
    await manager.refresh();

    expect(refresh).toHaveBeenCalledTimes(2);
    expect(
      manager.list().map(({ handle, status }) => [handle, status]),
    ).toEqual([
      ["first", "registered"],
      ["added", "registered"],
      ["too-new", "incompatible"],
    ]);
    expect(added.create).toHaveBeenCalledTimes(1);
    const handles = (
      await Array.fromAsync(runtime.context.registry.getAllDatastores())
    ).map(({ handle }) => handle);
    expect(handles).toContain("added");
    expect(handles).not.toContain("too-new");
  });

  test("refresh loads first when load was not called", async () => {
    const manager = createComponentPluginManager({
      runtime: createRuntime(),
      pluginManager: stubPluginManager([
        {
          extensionHandle: "0:store:0",
          extensionPoint: FLOWSCRIPTER_DATASTORE,
          factory: factory(),
        },
      ]),
    });
    await manager.refresh();
    expect(manager.list()).toMatchObject([
      { handle: "store", status: "registered" },
    ]);
  });

  test("main entry stays free of Bun and Node imports", async () => {
    const result = await Bun.build({
      entrypoints: [`${import.meta.dir}/../index.ts`],
      target: "browser",
      external: ["@flowscripter/*"],
    });
    expect(result.success).toBe(true);
    const code = await result.outputs[0]!.text();
    expect(code).not.toMatch(/from\s*["'](node:|bun)/);
    expect(code).not.toMatch(/@flowscripter\//);
  });
});
