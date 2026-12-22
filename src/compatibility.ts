import type { PLUGIN_API_VERSION_KEY } from "@flowscripter/plugin-api";

// Value imports from @flowscripter/plugin-api would pull its CLI dependencies into browser
// bundles. The `typeof` annotation makes the typecheck fail if this drifts from plugin-api.
const API_VERSION_KEY: typeof PLUGIN_API_VERSION_KEY = "pluginApiVersion";

/** Returns `true` if `version` satisfies the semver `range`. */
export type SemverSatisfies = (version: string, range: string) => boolean;

export interface PluginApiCompatibility {
  readonly compatible: boolean;
  /** The `pluginApiVersion` range the plugin declares, if any. */
  readonly range?: string;
  /** Why the plugin is incompatible. */
  readonly reason?: string;
}

/**
 * Checks the plugin-api range a plugin declares as `pluginData.pluginApiVersion` against the
 * host's plugin-api version. A plugin that declares no range is incompatible.
 *
 * @param satisfies the semver check, for example from the npm subpath; passed in so this module
 *   stays runtime-agnostic.
 */
export function checkPluginApiCompatibility(
  hostPluginApiVersion: string,
  pluginData: ReadonlyMap<string, string> | undefined,
  satisfies: SemverSatisfies,
): PluginApiCompatibility {
  const range = pluginData?.get(API_VERSION_KEY);
  if (range === undefined || range.length === 0) {
    return {
      compatible: false,
      reason: `the plugin declares no ${API_VERSION_KEY}`,
    };
  }
  if (satisfies(hostPluginApiVersion, range)) {
    return { compatible: true, range };
  }
  return {
    compatible: false,
    range,
    reason: `the plugin needs plugin-api ${range}, the host has ${hostPluginApiVersion}`,
  };
}
