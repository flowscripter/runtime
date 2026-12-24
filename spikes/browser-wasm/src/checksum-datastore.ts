// eslint-disable-next-line typescript/triple-slash-reference -- ambient .wasm module type
/// <reference path="./wasm-module.d.ts" />
import {
  ComponentConfigError,
  FLOWSCRIPTER_DATASTORE,
} from "@flowscripter/plugin-api";
import type {
  ComponentFactory,
  DataEntry,
  DataModel,
  Datastore,
  DatastoreExtensionDescriptor,
} from "@flowscripter/plugin-api";
import init, { ChecksumStore } from "../pkg/flowscripter_spike_checksum.js";
import wasmPath from "../pkg/flowscripter_spike_checksum_bg.wasm";

export interface ChecksumConfig {
  /** Entries added when the datastore is created. */
  seed: Record<string, string>;
}

export interface ChecksumEntry extends DataEntry {
  readonly name: string;
  readonly crc32: number;
}

export interface ChecksumDatastore extends Datastore {
  add(name: string, bytes: Uint8Array): number;
}

export const CHECKSUM_MODEL_HANDLE = "checksum-model";
export const checksumModel: DataModel = { config: undefined };

// Under Bun the file loader gives an absolute path and under a bundle a path relative to the
// bundle, so resolving against import.meta.url gives a file: or http: URL that fetch handles.
async function loadWasm(): Promise<void> {
  const bytes = await fetch(new URL(wasmPath, import.meta.url)).then((r) =>
    r.arrayBuffer(),
  );
  await init({ module_or_path: bytes });
}

function isConfig(value: unknown): value is ChecksumConfig {
  if (typeof value !== "object" || value === null) return false;
  const seed = (value as { seed?: unknown }).seed;
  return (
    typeof seed === "object" &&
    seed !== null &&
    Object.values(seed).every((v) => typeof v === "string")
  );
}

export const checksumFactory: ComponentFactory<
  ChecksumConfig,
  ChecksumDatastore
> = {
  defaultConfig: { seed: {} },
  async create(context, config) {
    if (!isConfig(config)) {
      throw new ComponentConfigError("seed must map names to strings", {
        field: "seed",
      });
    }
    await loadWasm();
    const store = new ChecksumStore();
    const encoder = new TextEncoder();
    for (const [name, text] of Object.entries(config.seed)) {
      store.add(name, encoder.encode(text));
    }
    let freed = false;
    return {
      config,
      add: (name, bytes) => store.add(name, bytes),
      async *getAllDataEntries(): AsyncGenerator<ChecksumEntry> {
        const count = store.len();
        for (let i = 0; i < count; i++) {
          yield {
            modelHandle: CHECKSUM_MODEL_HANDLE,
            name: store.name(i),
            crc32: store.checksum(i),
          };
        }
      },
      async dispose() {
        if (!freed) store.free();
        freed = true;
      },
    };
  },
};

export const checksumExtension: DatastoreExtensionDescriptor = {
  extensionPoint: FLOWSCRIPTER_DATASTORE,
  factory: {
    create: async () => checksumFactory as ComponentFactory<unknown, Datastore>,
  },
};
