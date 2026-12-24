import {
  NpmPluginManager,
  NpmPluginRepository,
  registerSharedModules,
  type NpmjsPluginRepository,
  type VersionedPluginDescriptor,
} from "@flowscripter/dynamic-plugin-framework";
import * as pluginApi from "@flowscripter/plugin-api";
import pluginApiPackage from "@flowscripter/plugin-api/package.json" with { type: "json" };
import { checkPluginApiCompatibility } from "./compatibility.ts";
import { createComponentPluginManager } from "./component-plugin-manager.ts";
import type { ComponentPluginManager } from "./component-plugin-manager.ts";
import type { Runtime } from "./runtime.ts";

export interface NpmComponentPluginManagerOptions {
  runtime: Runtime;
  /** The `node_modules` folder plugins are installed into. Required: there is no default. */
  nodeModulesPath: string;
  /** Marketplace repositories passed to the `NpmPluginManager`. */
  remotes?: NpmjsPluginRepository[];
  /**
   * The host's `@flowscripter/plugin-api` version that plugins are checked against. Defaults to
   * the version of the `@flowscripter/plugin-api` package the host resolves.
   */
  hostPluginApiVersion?: string;
}

export interface NpmComponentPluginManager extends ComponentPluginManager {
  /**
   * Installs a plugin from the remotes into `nodeModulesPath`, then calls `refresh()` so its
   * components can be used straight away.
   *
   * @throws *Error* before installing anything if the descriptor's `pluginData` shows the plugin
   *   is incompatible with the host's plugin-api version.
   */
  install(
    descriptor: Readonly<VersionedPluginDescriptor>,
    options?: { includeDependencies?: boolean },
  ): Promise<void>;
}

/**
 * Bun-only: a {@link ComponentPluginManager} over an `NpmPluginManager` that discovers plugins
 * installed in `nodeModulesPath` whose `package.json` has a `flowscripter-plugin` section.
 *
 * It registers the host's `@flowscripter/plugin-api` as a shared module, so plugins built with
 * it as an external use the host's single copy, and leaves out plugins whose
 * `pluginData.pluginApiVersion` range the host's plugin-api version does not satisfy.
 */
export function createNpmComponentPluginManager(
  options: NpmComponentPluginManagerOptions,
): NpmComponentPluginManager {
  if (
    typeof options.nodeModulesPath !== "string" ||
    options.nodeModulesPath.length === 0
  ) {
    throw new TypeError("nodeModulesPath must be a non-empty string");
  }
  const hostPluginApiVersion =
    options.hostPluginApiVersion ?? pluginApiPackage.version;
  registerSharedModules({
    "@flowscripter/plugin-api": {
      version: pluginApiPackage.version,
      exports: pluginApi,
    },
  });
  const local = new NpmPluginRepository({
    nodeModulesPath: options.nodeModulesPath,
    packageJsonNamespace: pluginApi.PACKAGE_JSON_NAMESPACE,
  });
  const pluginManager = new NpmPluginManager(options.remotes ?? [], local);
  const satisfies = (version: string, range: string) =>
    Bun.semver.satisfies(version, range);
  const manager = createComponentPluginManager({
    runtime: options.runtime,
    pluginManager,
    pluginApiCheck: { hostPluginApiVersion, satisfies },
  });
  return {
    ...manager,
    async install(descriptor, installOptions) {
      const result = checkPluginApiCompatibility(
        hostPluginApiVersion,
        descriptor.pluginData,
        satisfies,
      );
      if (!result.compatible) {
        throw new Error(
          `Cannot install ${descriptor.pluginId}: ${result.reason}`,
        );
      }
      await pluginManager.install(descriptor, installOptions);
      await manager.refresh();
    },
  };
}
