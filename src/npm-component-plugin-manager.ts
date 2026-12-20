import {
  NpmPluginManager,
  NpmPluginRepository,
  type NpmjsPluginRepository,
} from "@flowscripter/dynamic-plugin-framework";
import { PACKAGE_JSON_NAMESPACE } from "@flowscripter/plugin-api";
import { createComponentPluginManager } from "./component-plugin-manager.ts";
import type { ComponentPluginManager } from "./component-plugin-manager.ts";
import type { Runtime } from "./runtime.ts";

export interface NpmComponentPluginManagerOptions {
  runtime: Runtime;
  /** The `node_modules` folder plugins are installed into. Required: there is no default. */
  nodeModulesPath: string;
  /** Marketplace repositories passed to the `NpmPluginManager`. */
  remotes?: NpmjsPluginRepository[];
}

/**
 * Bun-only: a {@link ComponentPluginManager} over an `NpmPluginManager` that discovers plugins
 * installed in `nodeModulesPath` whose `package.json` has a `flowscripter-plugin` section.
 */
export function createNpmComponentPluginManager(
  options: NpmComponentPluginManagerOptions,
): ComponentPluginManager {
  if (typeof options.nodeModulesPath !== "string" || options.nodeModulesPath.length === 0) {
    throw new TypeError("nodeModulesPath must be a non-empty string");
  }
  const local = new NpmPluginRepository({
    nodeModulesPath: options.nodeModulesPath,
    packageJsonNamespace: PACKAGE_JSON_NAMESPACE,
  });
  const pluginManager = new NpmPluginManager(options.remotes ?? [], local);
  return createComponentPluginManager({ runtime: options.runtime, pluginManager });
}
