import type { ExtensionInfo, PluginManager } from "@flowscripter/dynamic-plugin-framework";
import type {
  COMPONENT_NAME_KEY,
  COMPONENT_VERSION_KEY,
  ComponentFactory,
  FLOWSCRIPTER_DATA_MODEL,
  FLOWSCRIPTER_DATASTORE,
  FlowscripterComponent,
} from "@flowscripter/plugin-api";
import type { ComponentKind } from "./registry.ts";
import type { Runtime } from "./runtime.ts";

// Value imports from @flowscripter/plugin-api would pull its CLI dependencies into browser
// bundles. The `typeof` annotations make the typecheck fail if these drift from plugin-api.
const DATASTORE_EXTENSION_POINT: typeof FLOWSCRIPTER_DATASTORE = "FLOWSCRIPTER_DATASTORE";
const DATA_MODEL_EXTENSION_POINT: typeof FLOWSCRIPTER_DATA_MODEL = "FLOWSCRIPTER_DATA_MODEL";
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
}

export type ComponentStatus = "registered" | "skipped";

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
  /** Why the component was skipped. */
  readonly reason?: string;
}

export interface ComponentPluginManager {
  /**
   * Discovers component extensions and registers each one with the runtime. A component whose
   * factory or `create` fails is logged and skipped. Later calls return the first call's promise.
   */
  load(): Promise<void>;
  /** Every component discovered by `load()`, datastores first, in discovery order. */
  list(): ReadonlyArray<ComponentInfo>;
}

// Framework handles are `<repositoryIndex>:<pluginId>:<extensionId>`; the plugin ID may contain ':'.
function pluginIdOf(extensionHandle: string): string {
  const first = extensionHandle.indexOf(":");
  const last = extensionHandle.lastIndexOf(":");
  return first >= 0 && last > first + 1 ? extensionHandle.slice(first + 1, last) : extensionHandle;
}

function isComponentFactory(value: unknown): value is ComponentFactory<unknown, unknown> {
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
      const factory = await pluginManager.instantiate(extension.extensionHandle);
      if (!isComponentFactory(factory)) {
        throw new TypeError("Extension factory did not return a ComponentFactory");
      }
      const config = runtime.getComponentConfig(handle) ?? factory.defaultConfig;
      component = (await factory.create(runtime.context, config)) as FlowscripterComponent;
      runtime.registerComponent(handle, component, kind);
      return undefined;
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      const configError = cause instanceof Error && cause.name === "ComponentConfigError";
      logger.error(
        configError ? "Invalid component config, skipping" : "Component failed to load, skipping",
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

  const run = async () => {
    const discovered: Array<[ComponentKind, ExtensionInfo]> = [];
    for (const [extensionPoint, kind] of EXTENSION_POINTS) {
      await pluginManager.registerExtensions(extensionPoint);
      for (const extension of await pluginManager.getRegisteredExtensions(extensionPoint)) {
        discovered.push([kind, extension]);
      }
    }

    const perPlugin = new Map<string, number>();
    for (const [, extension] of discovered) {
      const pluginId = pluginIdOf(extension.extensionHandle);
      perPlugin.set(pluginId, (perPlugin.get(pluginId) ?? 0) + 1);
    }

    for (const [kind, extension] of discovered) {
      const pluginId = pluginIdOf(extension.extensionHandle);
      const handle = perPlugin.get(pluginId)! > 1 ? `${pluginId}#${kind}` : pluginId;
      const reason = await loadOne(handle, kind, extension);
      components.push({
        handle,
        kind,
        extensionHandle: extension.extensionHandle,
        componentName: extension.extensionData?.get(NAME_KEY),
        componentVersion: extension.extensionData?.get(VERSION_KEY),
        pluginData: extension.pluginData,
        status: reason === undefined ? "registered" : "skipped",
        ...(reason === undefined ? {} : { reason }),
      });
    }
  };

  return {
    load() {
      loading ??= run();
      return loading;
    },
    list: () => components.slice(),
  };
}
