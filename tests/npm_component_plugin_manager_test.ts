import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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
    { extensionPoints: ["FLOWSCRIPTER_DATASTORE"], pluginData: { pluginApiVersion: "^2.0.0" } },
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
    const runtime = createRuntime({ config: { components: { "@test/store": { size: 5 } } } });
    const manager = createNpmComponentPluginManager({ runtime, nodeModulesPath });
    await manager.load();

    expect(manager.list()).toMatchObject([
      {
        handle: "@test/store",
        kind: "datastore",
        componentName: "Test Store",
        componentVersion: "1.0.0",
        status: "registered",
      },
    ]);
    expect(manager.list()[0]!.pluginData?.get("pluginApiVersion")).toBe("^2.0.0");
    const store = Array.from(runtime.context.registry.getAllDatastores()).find(
      ([h]) => h === "@test/store",
    );
    expect(store?.[1].config).toEqual({ size: 5 });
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
      createNpmComponentPluginManager({ runtime: createRuntime(), nodeModulesPath: "" }),
    ).toThrow("nodeModulesPath must be a non-empty string");
  });
});
