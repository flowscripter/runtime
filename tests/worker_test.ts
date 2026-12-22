import { describe, expect, mock, test } from "bun:test";
import type {
  ComponentFactory,
  Datastore,
  StructuredValue,
} from "@flowscripter/plugin-api";
import {
  createMemoryDatastore,
  createMemorySession,
  createRuntime,
} from "../index.ts";
import { connect } from "./fixtures/worker/channel.ts";
import plugin from "./fixtures/worker/plugin.ts";
import type { SummaryConfig } from "./fixtures/worker/plugin.ts";
import {
  reduceCause,
  remoteContext,
  remoteDatastore,
  serveContext,
} from "./fixtures/worker/proxy.ts";

const CONFIG: SummaryConfig = { label: "worker-test" };

function setup() {
  const logger = {
    debug: mock((_m: unknown, _f?: unknown) => {}),
    info: mock((_m: string, _f?: unknown) => {}),
    warn: mock((_m: string, _f?: unknown) => {}),
    error: mock((_m: string, _f?: unknown, _c?: unknown) => {}),
  };
  const written: Array<string | StructuredValue> = [];
  const runtime = createRuntime({
    config: { logLevel: "debug" },
    logger,
    output: { write: (value) => void written.push(value) },
  });
  const source = createMemoryDatastore();
  source.add({ modelHandle: "model" });
  source.add({ modelHandle: "unknown-model" });
  runtime.registerComponent("source", source, "datastore");
  runtime.registerComponent(
    "model",
    { config: { name: "Model" } },
    "dataModel",
  );
  return { runtime, logger, written };
}

// The error cause in a comparable form, the same for an in-process Error and its reduced copy
function describeCause(cause: unknown, seen = new Set<unknown>()): unknown {
  if (typeof cause !== "object" || cause === null || seen.has(cause))
    return undefined;
  seen.add(cause);
  const { name, message, stack } = cause as {
    name: string;
    message: string;
    stack?: unknown;
  };
  return {
    name,
    message,
    hasStack: typeof stack === "string",
    cause: describeCause((cause as { cause?: unknown }).cause, seen),
  };
}

async function observe(
  store: Datastore,
  { runtime, logger, written }: ReturnType<typeof setup>,
  done: () => Promise<void>,
) {
  const entries = await Array.fromAsync(store.getAllDataEntries());
  await store.dispose?.();
  await done();
  return {
    config: store.config,
    entries,
    written,
    debug: logger.debug.mock.calls.map(([message, fields]) => [
      typeof message === "function" ? (message as () => string)() : message,
      fields,
    ]),
    info: logger.info.mock.calls,
    error: logger.error.mock.calls.map(([message, fields, cause]) => [
      message,
      fields,
      describeCause(cause),
    ]),
    datastores: await Array.fromAsync(
      runtime.context.registry.getAllDatastores(),
    ),
  };
}

async function runInProcess() {
  const observed = setup();
  const factory =
    (await plugin.extensionDescriptors[0]!.factory.create()) as ComponentFactory<
      SummaryConfig,
      Datastore
    >;
  const store = await factory.create(observed.runtime.context, CONFIG);
  return observe(store, observed, async () => {});
}

async function runInWorker() {
  const observed = setup();
  const worker = new Worker(
    `${import.meta.dir}/fixtures/worker/host-worker.ts`,
  );
  try {
    const channel = connect(worker, serveContext(observed.runtime.context));
    const { config } = (await channel.call("plugin", undefined, "create", [
      CONFIG,
    ])) as {
      config: unknown;
    };
    const store = remoteDatastore(channel, "component", undefined, config);
    // logs are fire-and-forget, so a final round trip flushes them before the results are read
    return await observe(store, observed, async () => {
      await channel.call("component", undefined, "getAllDataEntries", []);
    });
  } finally {
    worker.terminate();
  }
}

// The same message protocol over a MessageChannel in this thread, so the proxy code the Worker runs
// is also measured by coverage
async function runOverChannel() {
  const observed = setup();
  const { port1, port2 } = new MessageChannel();
  port1.start();
  port2.start();
  try {
    const ref: { component?: Datastore } = {};
    const pluginSide = connect(port2, (_target, _handle, method, args) =>
      (
        ref.component as unknown as Record<
          string,
          (...args: unknown[]) => unknown
        >
      )[method]!(...args),
    );
    const factory =
      (await plugin.extensionDescriptors[0]!.factory.create()) as ComponentFactory<
        SummaryConfig,
        Datastore
      >;
    const hostSide = connect(port1, serveContext(observed.runtime.context));
    const component = await factory.create(remoteContext(pluginSide), CONFIG);
    ref.component = component;
    const store = remoteDatastore(
      hostSide,
      "component",
      undefined,
      component.config,
    );
    return await observe(store, observed, async () => {
      await hostSide.call("component", undefined, "getAllDataEntries", []);
    });
  } finally {
    port1.close();
    port2.close();
  }
}

describe("component plugin behind a Worker boundary", () => {
  test("runs the same plugin in-process and in a Worker with the same results", async () => {
    const inProcess = await runInProcess();
    const inWorker = await runInWorker();

    expect(inProcess.entries).toEqual([
      { modelHandle: "model" },
      { modelHandle: "unknown-model" },
    ]);
    expect(inProcess.written).toEqual([
      {
        label: "worker-test",
        rows: [
          {
            store: "source",
            kind: "datastore",
            model: "model",
            modelConfig: { name: "Model" },
          },
          {
            store: "source",
            kind: "datastore",
            model: "unknown-model",
            modelConfig: null,
          },
        ],
      },
    ]);
    expect(inProcess.debug).toEqual([
      ["summarising for worker-test", undefined],
    ]);
    expect(inProcess.error).toEqual([
      [
        "lookup failed",
        { handle: "missing" },
        {
          name: "Error",
          message: "lookup failed",
          hasStack: true,
          cause: {
            name: "Error",
            message: "not registered",
            hasStack: true,
            cause: undefined,
          },
        },
      ],
    ]);
    expect(inProcess.info.map(([message]) => message)).toEqual([
      "summarised",
      "disposed",
    ]);
    expect(inWorker).toEqual(inProcess);
    expect(await runOverChannel()).toEqual(inProcess);
  });
});

describe("remote context over an in-thread channel", () => {
  test("every RuntimeContext member reaches the host context", async () => {
    const onProgress = mock((_e: unknown) => {});
    const onMetric = mock((_e: unknown) => {});
    const warn = mock((_m: string, _f?: unknown) => {});
    const session = createMemorySession();
    session.add({ modelHandle: "model" });
    const runtime = createRuntime({
      logger: { debug: () => {}, info: () => {}, warn, error: () => {} },
      onProgress,
      onMetric,
      session,
    });
    const source = createMemoryDatastore();
    source.add({ modelHandle: "model" });
    runtime.registerComponent("source", source, "datastore");

    const { port1, port2 } = new MessageChannel();
    port1.start();
    port2.start();
    try {
      connect(port1, serveContext(runtime.context));
      const channel = connect(port2, () => {
        throw new Error("the host makes no calls here");
      });
      const context = remoteContext(channel);

      expect(await Array.fromAsync(context.datastoreManager.getAll())).toEqual([
        { handle: "memory", kind: "datastore" },
        { handle: "source", kind: "datastore" },
      ]);
      const store = await context.datastoreManager.get("source");
      expect(await Array.fromAsync(store!.getAllDataEntries())).toEqual([
        { modelHandle: "model" },
      ]);
      expect(await context.datastoreManager.get("missing")).toBeUndefined();
      // the host's memory datastore has no dispose, so the call is rejected across the channel
      await expect(store!.dispose!()).rejects.toThrow();

      expect(await Array.fromAsync(context.sessionManager.getAll())).toEqual([
        { handle: "default", kind: "session" },
      ]);
      const remote = await context.sessionManager.get("default");
      expect(await Array.fromAsync(remote!.getAllDataEntries())).toEqual([
        { modelHandle: "model" },
      ]);
      expect(await context.sessionManager.get("missing")).toBeUndefined();
      expect(
        await Array.fromAsync(context.session.getAllDataEntries()),
      ).toEqual([{ modelHandle: "model" }]);

      context.logger.warn("careful", { n: 1 });
      context.reportProgress({ id: "1", operation: "o", state: "start" });
      context.reportMetric({ name: "m", value: 1 });
      await expect(channel.call("unknown", undefined, "x", [])).rejects.toThrow(
        "Unknown target: unknown",
      );
      expect(warn).toHaveBeenCalledWith("careful", { n: 1 });
      expect(onProgress).toHaveBeenCalledWith({
        id: "1",
        operation: "o",
        state: "start",
      });
      expect(onMetric).toHaveBeenCalledWith({ name: "m", value: 1 });
    } finally {
      port1.close();
      port2.close();
    }
  });
});

describe("reduceCause", () => {
  test("keeps name, message, stack and the cause chain, ending a cycle", () => {
    const inner = new Error("inner");
    const outer = new TypeError("outer", { cause: inner });
    inner.cause = outer;
    const reduced = reduceCause(outer) as Record<string, unknown>;
    expect(structuredClone(reduced)).toEqual(reduced);
    expect(reduced).toMatchObject({
      name: "TypeError",
      message: "outer",
      cause: { name: "Error", message: "inner", cause: undefined },
    });
    expect(typeof reduced.stack).toBe("string");
  });

  test("clones plain values and stringifies uncloneable ones", () => {
    expect(reduceCause({ a: 1 })).toEqual({ a: 1 });
    expect(reduceCause(() => 1)).toBe("() => 1");
  });
});
