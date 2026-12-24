import type {
  ComponentHandle,
  DataEntry,
  DataModel,
  Datastore,
  Logger,
  Output,
  RuntimeContext,
  Session,
} from "@flowscripter/plugin-api";
import type { Channel, Handler } from "./channel.ts";

/**
 * Reduces a log cause to a structured-cloneable form on the plugin side: an `Error` becomes its
 * `name`, `message`, `stack` and reduced `cause`, and a cycle in the cause chain ends it.
 */
export function reduceCause(
  cause: unknown,
  seen = new Set<unknown>(),
): unknown {
  if (cause instanceof Error) {
    if (seen.has(cause)) return undefined;
    seen.add(cause);
    const { name, message, stack } = cause;
    return { name, message, stack, cause: reduceCause(cause.cause, seen) };
  }
  try {
    return structuredClone(cause);
  } catch {
    return String(cause);
  }
}

/** A Datastore on this side whose calls go over the channel to the component on the other side. */
export function remoteDatastore(
  channel: Channel,
  target: string,
  handle: string | undefined,
  config: unknown,
): Datastore {
  return {
    config,
    getAllDataEntries: () =>
      channel.iterate(
        target,
        handle,
        "getAllDataEntries",
        [],
      ) as AsyncIterable<DataEntry>,
    dispose: async () => {
      await channel.call(target, handle, "dispose", []);
    },
  };
}

function remoteSession(
  channel: Channel,
  handle: string | undefined,
  graph: unknown,
): Session {
  return {
    ...(graph === undefined ? {} : { graph: graph as Session["graph"] }),
    getAllDataEntries: () =>
      channel.iterate(
        "session",
        handle,
        "getAllDataEntries",
        [],
      ) as AsyncIterable<DataEntry>,
  };
}

/** The RuntimeContext a plugin sees inside the Worker, built from messages to the host. */
export function remoteContext(channel: Channel): RuntimeContext {
  const list = (target: string, method: string) =>
    channel.iterate(
      target,
      undefined,
      method,
      [],
    ) as AsyncIterable<ComponentHandle>;
  const find = (target: string, method: string, handle: string) =>
    channel.call(target, undefined, method, [handle]) as Promise<
      { config: unknown } | undefined
    >;
  const getDatastore = async (target: string, handle: string) => {
    const found = await find(
      target,
      target === "registry" ? "getDatastore" : "get",
      handle,
    );
    return found && remoteDatastore(channel, "datastore", handle, found.config);
  };

  const logger: Logger = {
    debug: (message, fields) =>
      channel.send("logger", "debug", [
        typeof message === "function" ? message() : message,
        fields,
      ]),
    info: (message, fields) =>
      channel.send("logger", "info", [message, fields]),
    warn: (message, fields) =>
      channel.send("logger", "warn", [message, fields]),
    error: (message, fields, cause) =>
      channel.send("logger", "error", [message, fields, reduceCause(cause)]),
  };
  const output: Output = {
    write: (value) => channel.send("output", "write", [value]),
  };

  return {
    logger,
    output,
    reportProgress: (event) =>
      channel.send("context", "reportProgress", [event]),
    reportMetric: (event) => channel.send("context", "reportMetric", [event]),
    registry: {
      getAllDatastores: () => list("registry", "getAllDatastores"),
      getAllDataModels: () => list("registry", "getAllDataModels"),
      getDatastore: (handle) => getDatastore("registry", handle),
      getDataModel: async (handle): Promise<DataModel | undefined> => {
        const found = await find("registry", "getDataModel", handle);
        return found && { config: found.config };
      },
    },
    datastoreManager: {
      getAll: () => list("datastoreManager", "getAll"),
      get: (handle) => getDatastore("datastoreManager", handle),
    },
    sessionManager: {
      getAll: () => list("sessionManager", "getAll"),
      get: async (handle) => {
        const found = (await channel.call("sessionManager", undefined, "get", [
          handle,
        ])) as { graph: unknown } | undefined;
        return found && remoteSession(channel, handle, found.graph);
      },
    },
    session: remoteSession(channel, undefined, undefined),
  };
}

/** Answers the plugin's calls on the host side from an in-process RuntimeContext. */
export function serveContext(context: RuntimeContext): Handler {
  const { registry, datastoreManager, sessionManager } = context;
  // A component never crosses; the plugin gets a copy of its config and addresses it by handle.
  const describe = (component: { config: unknown } | undefined) =>
    component && { config: structuredClone(component.config) };
  const call = (object: object, method: string, args: unknown[]) =>
    (object as Record<string, (...args: unknown[]) => unknown>)[method]!(
      ...args,
    );

  return async (target, handle, method, args) => {
    switch (target) {
      case "logger":
      case "output":
        return call(context[target], method, args);
      case "context":
        return call(context, method, args);
      case "registry":
        if (method === "getDatastore" || method === "getDataModel") {
          return describe(await registry[method](args[0] as string));
        }
        return call(registry, method, args);
      case "datastoreManager":
        if (method === "get")
          return describe(await datastoreManager.get(args[0] as string));
        return call(datastoreManager, method, args);
      case "sessionManager": {
        if (method !== "get") return call(sessionManager, method, args);
        const session = await sessionManager.get(args[0] as string);
        return session && { graph: session.graph };
      }
      case "datastore":
        return call((await registry.getDatastore(handle!))!, method, args);
      case "session":
        return call(
          handle === undefined
            ? context.session
            : (await sessionManager.get(handle))!,
          method,
          args,
        );
      default:
        throw new Error(`Unknown target: ${target}`);
    }
  };
}
