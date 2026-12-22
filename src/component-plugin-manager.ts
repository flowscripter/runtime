import type {
  ExtensionInfo,
  PluginManager,
} from "@flowscripter/dynamic-plugin-framework";
import type {
  COMPONENT_NAME_KEY,
  COMPONENT_VERSION_KEY,
  ComponentFactory,
  FLOWSCRIPTER_DATA_MODEL,
  FLOWSCRIPTER_DATASTORE,
  FlowscripterComponent,
} from "@flowscripter/plugin-api";
import { checkPluginApiCompatibility } from "./compatibility.ts";
import type { SemverSatisfies } from "./compatibility.ts";
import type { ComponentKind } from "./registry.ts";
import type { Runtime } from "./runtime.ts";

// Value imports from @flowscripter/plugin-api would pull its CLI dependencies into browser
// bundles. The `typeof` annotations make the typecheck fail if these drift from plugin-api.
const DATASTORE_EXTENSION_POINT: typeof FLOWSCRIPTER_DATASTORE =
  "FLOWSCRIPTER_DATASTORE";
const DATA_MODEL_EXTENSION_POINT: typeof FLOWSCRIPTER_DATA_MODEL =
  "FLOWSCRIPTER_DATA_MODEL";
const NAME_KEY: typeof COMPONENT_NAME_KEY = "componentName";
const VERSION_KEY: typeof COMPONENT_VERSION_KEY = "componentVersion";

const EXTENSION_POINTS: ReadonlyArray<[string, ComponentKind]> = [
  [DATASTORE_EXTENSION_POINT, "datastore"],
  [DATA_MODEL_EXTENSION_POINT, "dataModel"],
];

export interface ComponentPluginManagerOptions {
  runtime: Runtime;
  /** Any dynamic-plugin-framework `PluginManager`; the manager registers the component extension points on it. */
  pluginManager: PluginManager;
  /**
   * When set, a plugin whose `pluginData.pluginApiVersion` range the host's plugin-api version
   * does not satisfy is warned about, listed as `incompatible` and not instantiated.
   */
  pluginApiCheck?: PluginApiCheck;
}

export interface PluginApiCheck {
  /** The host's `@flowscripter/plugin-api` version. */
  hostPluginApiVersion: string;
  /** The semver check. The npm subpath passes the runtime's own. */
  satisfies: SemverSatisfies;
}

export type ComponentStatus = "registered" | "skipped" | "incompatible";

export interface ComponentInfo {
  /** Key in `config.components` and the handle the component is registered under in the runtime. */
  readonly handle: string;
  readonly kind: ComponentKind;
  /** The framework's opaque extension handle. */
  readonly extensionHandle: string;
  readonly componentName?: string;
  readonly componentVersion?: string;
  readonly pluginData?: ReadonlyMap<string, string>;
  readonly status: ComponentStatus;
  /** Why the component was skipped or is incompatible. */
  readonly reason?: string;
}

export interface ComponentPluginManager {
  /**
   * Discovers component extensions and registers each one with the runtime. A component whose
   * factory or `create` fails is logged and skipped. Later calls return the first call's promise.
   */
  load(): Promise<void>;
  /**
   * Scans again for plugins added since `load()` (calling it first if needed) and registers
   * their components. Plugins that were upgraded or removed keep their old version until the host
   * restarts.
   */
  refresh(): Promise<void>;
  /** Every component discovered so far, in discovery order: datastores first within each scan. */
  list(): ReadonlyArray<ComponentInfo>;
}

// Framework handles are `<repositoryIndex>:<pluginId>:<extensionId>`; the plugin ID may contain ':'.
function pluginIdOf(extensionHandle: string): string {
  const first = extensionHandle.indexOf(":");
  const last = extensionHandle.lastIndexOf(":");
  return first >= 0 && last > first + 1
    ? extensionHandle.slice(first + 1, last)
    : extensionHandle;
}

function isComponentFactory(
  value: unknown,
): value is ComponentFactory<unknown, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { create?: unknown }).create === "function"
  );
}

export function createComponentPluginManager(
  options: ComponentPluginManagerOptions,
): ComponentPluginManager {
  const { runtime, pluginManager } = options;
  const logger = runtime.logger;
  const components: ComponentInfo[] = [];
  let loading: Promise<void> | undefined;

  const loadOne = async (
    handle: string,
    kind: ComponentKind,
    extension: ExtensionInfo,
  ): Promise<string | undefined> => {
    let component: FlowscripterComponent | undefined;
    try {
      const factory = await pluginManager.instantiate(
        extension.extensionHandle,
      );
      if (!isComponentFactory(factory)) {
        throw new TypeError(
          "Extension factory did not return a ComponentFactory",
        );
      }
      const config =
        runtime.getComponentConfig(handle) ?? factory.defaultConfig;
      // The component gets its own copy, a snapshot that later config updates do not change
      component = (await factory.create(
        runtime.context,
        structuredClone(config),
      )) as FlowscripterComponent;
      runtime.registerComponent(handle, component, kind);
      return undefined;
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      const configError =
        cause instanceof Error && cause.name === "ComponentConfigError";
      logger.error(
        configError
          ? "Invalid component config, skipping"
          : "Component failed to load, skipping",
        { handle, kind, reason },
        cause,
      );
      try {
        await component?.dispose?.();
      } catch (disposeCause) {
        logger.error("Component dispose threw", { handle }, disposeCause);
      }
      return reason;
    }
  };

  const seen = new Set<string>();
  const warnedPlugins = new Set<string>();

  const incompatibility = (
    pluginId: string,
    extension: ExtensionInfo,
  ): string | undefined => {
    const check = options.pluginApiCheck;
    if (check === undefined) {
      return undefined;
    }
    const result = checkPluginApiCompatibility(
      check.hostPluginApiVersion,
      extension.pluginData,
      check.satisfies,
    );
    if (result.compatible) {
      return undefined;
    }
    if (!warnedPlugins.has(pluginId)) {
      warnedPlugins.add(pluginId);
      logger.warn("Incompatible plugin, skipping", {
        pluginId,
        reason: result.reason ?? "",
      });
    }
    return result.reason;
  };

  const loadNew = async () => {
    const discovered: Array<[ComponentKind, ExtensionInfo]> = [];
    for (const [extensionPoint, kind] of EXTENSION_POINTS) {
      for (const extension of await pluginManager.getRegisteredExtensions(
        extensionPoint,
      )) {
        if (!seen.has(extension.extensionHandle)) {
          seen.add(extension.extensionHandle);
          discovered.push([kind, extension]);
        }
      }
    }

    const perPlugin = new Map<string, number>();
    for (const [, extension] of discovered) {
      const pluginId = pluginIdOf(extension.extensionHandle);
      perPlugin.set(pluginId, (perPlugin.get(pluginId) ?? 0) + 1);
    }

    for (const [kind, extension] of discovered) {
      const pluginId = pluginIdOf(extension.extensionHandle);
      const handle =
        perPlugin.get(pluginId)! > 1 ? `${pluginId}#${kind}` : pluginId;
      const incompatible = incompatibility(pluginId, extension);
      const reason = incompatible ?? (await loadOne(handle, kind, extension));
      let status: ComponentStatus = "registered";
      if (incompatible !== undefined) {
        status = "incompatible";
      } else if (reason !== undefined) {
        status = "skipped";
      }
      components.push({
        handle,
        kind,
        extensionHandle: extension.extensionHandle,
        componentName: extension.extensionData?.get(NAME_KEY),
        componentVersion: extension.extensionData?.get(VERSION_KEY),
        pluginData: extension.pluginData,
        status,
        ...(reason === undefined ? {} : { reason }),
      });
    }
  };

  const run = async () => {
    for (const [extensionPoint] of EXTENSION_POINTS) {
      await pluginManager.registerExtensions(extensionPoint);
    }
    await loadNew();
  };

  let refreshing: Promise<void> = Promise.resolve();

  return {
    load() {
      loading ??= run();
      return loading;
    },
    refresh() {
      const next = refreshing.then(async () => {
        loading ??= run();
        await loading;
        await pluginManager.refresh();
        await loadNew();
      });
      refreshing = next.catch(() => {});
      return next;
    },
    list: () => components.slice(),
  };
}
