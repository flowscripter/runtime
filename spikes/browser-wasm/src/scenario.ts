import { createRuntime } from "../../../index.ts";
import type { ChecksumDatastore, ChecksumEntry } from "./checksum-datastore.ts";
import { checksumExtension } from "./checksum-datastore.ts";

export interface ScenarioResult {
  ok: boolean;
  datastores: string[];
  entries: { name: string; crc32: string }[];
  /** True when the native store was freed by `runtime.dispose()`, so further calls throw. */
  freed: boolean;
  logs: string[];
  error?: string;
}

const EXPECTED: Record<string, string> = {
  check: "cbf43926",
  empty: "00000000",
  added: "0d4a1185",
};

export async function runScenario(): Promise<ScenarioResult> {
  const logs: string[] = [];
  const log = (level: string) => (message: string) =>
    logs.push(`${level}: ${message}`);
  const runtime = createRuntime({
    config: {
      logLevel: "debug",
      components: { checksums: { seed: { check: "123456789", empty: "" } } },
    },
    logger: {
      debug: log("debug"),
      info: log("info"),
      warn: log("warn"),
      error: log("error"),
    },
  });
  const result: ScenarioResult = {
    ok: false,
    datastores: [],
    entries: [],
    freed: false,
    logs,
  };
  try {
    const factory = await checksumExtension.factory.create();
    const config =
      runtime.getComponentConfig("checksums") ?? factory.defaultConfig;
    const datastore = (await factory.create(
      runtime.context,
      config,
    )) as ChecksumDatastore;
    runtime.registerComponent("checksums", datastore, "datastore");
    datastore.add("added", new TextEncoder().encode("hello world"));

    const { datastoreManager } = runtime.context;
    result.datastores = (await Array.fromAsync(datastoreManager.getAll())).map(
      ({ handle }) => handle,
    );
    for await (const entry of (await datastoreManager.get(
      "checksums",
    ))!.getAllDataEntries()) {
      const { name, crc32 } = entry as ChecksumEntry;
      result.entries.push({
        name,
        crc32: (crc32 >>> 0).toString(16).padStart(8, "0"),
      });
    }
    runtime.logger.info(`entries: ${result.entries.length}`);
    await runtime.dispose();
    try {
      datastore.add("late", new Uint8Array());
    } catch {
      result.freed = true;
    }
    result.ok =
      result.freed &&
      result.datastores.includes("checksums") &&
      result.entries.length === Object.keys(EXPECTED).length &&
      result.entries.every((e) => EXPECTED[e.name] === e.crc32);
  } catch (error) {
    result.error =
      error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error);
  }
  return result;
}
