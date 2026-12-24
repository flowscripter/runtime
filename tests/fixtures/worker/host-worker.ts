import type { ComponentFactory, Datastore } from "@flowscripter/plugin-api";
import { connect } from "./channel.ts";
import plugin from "./plugin.ts";
import { remoteContext } from "./proxy.ts";

declare var self: Worker;

// Loads the plugin inside the Worker. The host calls target "plugin" to create the component and
// target "component" to call its methods; the plugin reaches the host through the remote context.
let component: Datastore | undefined;

const channel = connect(self, async (target, _handle, method, args) => {
  if (target === "plugin" && method === "create") {
    const factory =
      (await plugin.extensionDescriptors[0]!.factory.create()) as ComponentFactory<
        unknown,
        Datastore
      >;
    component = await factory.create(context, args[0] ?? factory.defaultConfig);
    return { config: component.config };
  }
  if (target === "component" && component) {
    return (
      component as unknown as Record<string, (...args: unknown[]) => unknown>
    )[method]!(...args);
  }
  throw new Error(`Unknown call: ${target}.${method}`);
});

const context = remoteContext(channel);
