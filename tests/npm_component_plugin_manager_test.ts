import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { ComponentConfigError } from "@flowscripter/plugin-api";
import pluginApiPackage from "@flowscripter/plugin-api/package.json" with { type: "json" };
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntime } from "../index.ts";
import { createNpmComponentPluginManager } from "../npm.ts";

let nodeModulesPath: string;

async function writePlugin(name: string, namespace: unknown, source: string) {
  const dir = join(nodeModulesPath, name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      type: "module",
      main: "index.js",
      "flowscripter-plugin": namespace,
    }),
  );
  await writeFile(join(dir, "index.js"), source);
}

beforeAll(async () => {
  nodeModulesPath = await mkdtemp(join(tmpdir(), "runtime-npm-components-"));
  await writePlugin(
    "@test/store",
    {
      extensionPoints: ["FLOWSCRIPTER_DATASTORE"],
      pluginData: { pluginApiVersion: "^3.0.0" },
    },
    `export default {
  extensionDescriptors: [{
    extensionPoint: "FLOWSCRIPTER_DATASTORE",
    extensionData: new Map([["componentName", "Test Store"], ["componentVersion", "1.0.0"]]),
    factory: { create: async () => ({
      defaultConfig: { size: 1 },
      create: async (context, config) => ({ config, getAllDataEntries: async function* () {} }),
    }) },
  }],
};
`,
  );
  await writePlugin(
    "@test/old-store",
    {
      extensionPoints: ["FLOWSCRIPTER_DATASTORE"],
      pluginData: { pluginApiVersion: "^1.0.0" },
    },
    `export default {
  extensionDescriptors: [{
    extensionPoint: "FLOWSCRIPTER_DATASTORE",
    factory: { create: async () => { throw new Error("must not be instantiated"); } },
  }],
};
`,
  );
  await writePlugin(
    "not-a-plugin",
    undefined,
    `export default {};
`,
  );
});

afterAll(async () => {
  await rm(nodeModulesPath, { recursive: true, force: true });
});

describe("npm component plugin manager", () => {
  test("loads component plugins installed in nodeModulesPath", async () => {
    const runtime = createRuntime({
      config: { components: { "@test/store": { size: 5 } } },
    });
    const manager = createNpmComponentPluginManager({
      runtime,
      nodeModulesPath,
    });
    await manager.load();

    expect(
      manager.list().filter((c) => c.status !== "incompatible"),
    ).toMatchObject([
      {
        handle: "@test/store",
        kind: "datastore",
        componentName: "Test Store",
        componentVersion: "1.0.0",
        status: "registered",
      },
    ]);
    expect(
      manager
        .list()
        .find((c) => c.handle === "@test/store")!
        .pluginData?.get("pluginApiVersion"),
    ).toBe("^3.0.0");
    const store = await runtime.context.registry.getDatastore("@test/store");
    expect(store?.config).toEqual({ size: 5 });
  });

  test("leaves out a plugin built for another plugin-api version", async () => {
    const logger = { debug() {}, info() {}, warn: mock(() => {}), error() {} };
    const manager = createNpmComponentPluginManager({
      runtime: createRuntime({ logger }),
      nodeModulesPath,
    });
    await manager.load();

    expect(
      manager.list().find((c) => c.handle === "@test/old-store"),
    ).toMatchObject({
      status: "incompatible",
      reason: `the plugin needs plugin-api ^1.0.0, the host has ${pluginApiPackage.version}`,
    });
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  test("refresh registers a plugin added at runtime that uses the host's plugin-api", async () => {
    const folder = await mkdtemp(join(tmpdir(), "runtime-npm-refresh-"));
    try {
      const runtime = createRuntime();
      const manager = createNpmComponentPluginManager({
        runtime,
        nodeModulesPath: folder,
      });
      await manager.load();
      expect(manager.list()).toEqual([]);

      const dir = join(folder, "@test/added");
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "@test/added",
          version: "1.0.0",
          type: "module",
          main: "index.js",
          "flowscripter-plugin": {
            extensionPoints: ["FLOWSCRIPTER_DATASTORE"],
            pluginData: { pluginApiVersion: "^3.0.0" },
          },
        }),
      );
      // The folder has no copy of @flowscripter/plugin-api: the import resolves to the host's.
      await writeFile(
        join(dir, "index.js"),
        `import { ComponentConfigError } from "@flowscripter/plugin-api";
export default {
  extensionDescriptors: [{
    extensionPoint: "FLOWSCRIPTER_DATASTORE",
    factory: { create: async () => ({
      create: async () => ({ errorType: ComponentConfigError, getAllDataEntries: async function* () {} }),
    }) },
  }],
};
`,
      );
      await manager.refresh();

      expect(manager.list()).toMatchObject([
        { handle: "@test/added", status: "registered" },
      ]);
      const added = (await runtime.context.registry.getDatastore(
        "@test/added",
      )) as unknown as {
        errorType: unknown;
      };
      expect(added.errorType).toBe(ComponentConfigError);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  test("install refuses an incompatible plugin before installing", async () => {
    const manager = createNpmComponentPluginManager({
      runtime: createRuntime(),
      nodeModulesPath,
    });
    const descriptor = {
      pluginId: "@test/future",
      name: "@test/future",
      version: "1.0.0",
      extensionPoints: ["FLOWSCRIPTER_DATASTORE"],
      pluginData: new Map([["pluginApiVersion", "^9.0.0"]]),
    };
    await expect(manager.install(descriptor)).rejects.toThrow(
      `Cannot install @test/future: the plugin needs plugin-api ^9.0.0, the host has ${pluginApiPackage.version}`,
    );
  });

  test("an empty folder registers nothing", async () => {
    const empty = await mkdtemp(join(tmpdir(), "runtime-npm-empty-"));
    try {
      const manager = createNpmComponentPluginManager({
        runtime: createRuntime(),
        nodeModulesPath: empty,
      });
      await manager.load();
      expect(manager.list()).toEqual([]);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  test("requires nodeModulesPath", () => {
    expect(() =>
      createNpmComponentPluginManager({
        runtime: createRuntime(),
        nodeModulesPath: "",
      }),
    ).toThrow("nodeModulesPath must be a non-empty string");
  });
});
