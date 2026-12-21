# runtime

[![version](https://raw.githubusercontent.com/flowscripter/runtime/badges/version.svg)](https://github.com/flowscripter/runtime/releases)
[![build](https://github.com/flowscripter/runtime/actions/workflows/release-bun-library.yml/badge.svg?branch=main)](https://github.com/flowscripter/runtime/actions/workflows/release-bun-library.yml?query=branch%3Amain+is%3Asuccess)
[![coverage](https://raw.githubusercontent.com/flowscripter/runtime/badges/coverage.svg)](https://github.com/flowscripter/runtime/blob/badges/coverage.md)
[![docs](https://raw.githubusercontent.com/flowscripter/runtime/badges/docs.svg)](https://flowscripter.github.io/runtime/index.html)
[![license](https://raw.githubusercontent.com/flowscripter/runtime/badges/license.svg)](https://github.com/flowscripter/runtime/blob/main/LICENSE)

> Flowscripter runtime library

Work in progress.

## Bun Module Usage

Add the module:

`bun add @flowscripter/runtime`

Use the module:

```typescript
import { createRuntime } from "@flowscripter/runtime";

const runtime = createRuntime({
  config: { logLevel: "info", components: { myComponent: { retries: 3 } } },
  logger, // optional: a plugin-api Logger
  output, // optional: a plugin-api Output
  onProgress: (event) => {},
  onMetric: (event) => {},
});

runtime.updateConfig({ logLevel: "debug" });
```

Load component plugins installed in a `node_modules` folder (Bun only):

```typescript
import { createNpmComponentPluginManager } from "@flowscripter/runtime/npm";

const components = createNpmComponentPluginManager({ runtime, nodeModulesPath });
await components.load();
components.list(); // handle, kind, componentName, componentVersion, pluginData, status
```

## Development

Install dependencies:

`bun install`

Build (produces `dist/` for Node.js and TypeScript consumers; Bun uses raw source directly):

`bun run build`

Test:

`bun test`

Format:

`bunx oxfmt`

Lint:

`bunx oxlint index.ts src/ tests/`

Generate HTML API Documentation:

`bunx typedoc index.ts`

## Documentation

### Overview

`createRuntime(options)` returns an independent runtime instance with no module-level state and no platform-specific imports, so it runs under Bun and in browsers. The [browser WASM spike](spikes/browser-wasm/) checks this in Chromium and Firefox with a component whose state lives in WASM. The host supplies an already parsed config object and the [`Logger`](https://flowscripter.github.io/plugin-api/interfaces/Logger.html), [`Output`](https://flowscripter.github.io/plugin-api/interfaces/Output.html), progress and metric sinks defined in `@flowscripter/plugin-api`.

- Log level comes from `config.logLevel` (`debug`, `info`, `warn`, `error`, `silent`; default `info`) and is applied by the runtime before the host logger is called.
- The runtime forwards only the arguments a caller passed to the host logger: omitted trailing `fields` and `cause` are not passed as `undefined`, so a variadic logger such as `console` prints just the message.
- `updateConfig` replaces the whole config. Listeners registered with `onConfigChange` receive the new and previous config, and only when something changed.
- Component config is returned opaque by `getComponentConfig(handle)`; each component validates its own config.
- Unknown top-level config keys are ignored with a single warning.
- Failures in host supplied loggers, outputs, callbacks and listeners never propagate to the caller.
- `runtime.context` is the [`RuntimeContext`](https://flowscripter.github.io/plugin-api/interfaces/RuntimeContext.html) passed to components. Each runtime owns in-memory defaults for the registry, datastore manager, session manager and session; nothing is shared between runtimes.
- The built-in in-memory datastore has the handle `memory` and the session has the handle `default`. A `session` option is adopted as the `default` session. `createMemorySession()` returns an in-memory [`Session`](https://flowscripter.github.io/plugin-api/interfaces/Session.html) whose entries the host adds and removes with `add(entry)` and `remove(entry)`.
- The context's [`SessionManager`](https://flowscripter.github.io/plugin-api/interfaces/SessionManager.html) only lists sessions; sessions are not created or removed through it.
- `registerComponent(handle, component, kind)` (`kind` is `datastore` or `dataModel`) and `unregisterComponent(handle)` feed the registry. Handles must be non-empty and unique; duplicates throw.
- `dispose()` returns a promise. Registered components are disposed in reverse registration order, errors from `dispose()` are logged and do not stop the others, then logging and output are silenced.

### Component Plugins

A component plugin provides [`FLOWSCRIPTER_DATASTORE`](https://flowscripter.github.io/plugin-api/variables/FLOWSCRIPTER_DATASTORE.html) or [`FLOWSCRIPTER_DATA_MODEL`](https://flowscripter.github.io/plugin-api/variables/FLOWSCRIPTER_DATA_MODEL.html) extensions whose factories return a [`ComponentFactory`](https://flowscripter.github.io/plugin-api/interfaces/ComponentFactory.html) from `@flowscripter/plugin-api`.

- `createComponentPluginManager({ runtime, pluginManager })` in the main entry is browser-safe and takes any dynamic-plugin-framework [`PluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/interfaces/PluginManager.html). It imports nothing at runtime from `@flowscripter/plugin-api` or `@flowscripter/dynamic-plugin-framework`, so browser bundles don't pull them in.
- `createNpmComponentPluginManager({ runtime, nodeModulesPath, remotes? })` in the Bun-only subpath `@flowscripter/runtime/npm` wraps an [`NpmPluginManager`](https://flowscripter.github.io/dynamic-plugin-framework/classes/NpmPluginManager.html) over `nodeModulesPath` (required, no default) with the `flowscripter-plugin` package.json namespace. Hosts pass the folder their command plugins are installed into.
- `load()` registers the datastore extension point, then the data model one, and loads each discovered component in turn: it instantiates the factory, resolves the config as `runtime.getComponentConfig(handle) ?? factory.defaultConfig`, calls `create(runtime.context, config)` and registers the result with `runtime.registerComponent(handle, component, kind)`. Any failure, including a [`ComponentConfigError`](https://flowscripter.github.io/plugin-api/classes/ComponentConfigError.html) or a duplicate handle, is logged and that component is skipped; a component that was created but could not be registered is disposed. `load()` runs once; later calls return the same promise.
- The handle, which is also the key in `config.components`, is the plugin ID (the npm package name) when the plugin has one component extension, and `<pluginId>#datastore` or `<pluginId>#dataModel` when it has more than one. A framework handle that isn't `<repositoryIndex>:<pluginId>:<extensionId>` is used as is.
- `list()` returns each discovered component, datastores first, with its handle, kind, framework `extensionHandle`, `componentName` and `componentVersion` (from the extension data), `pluginData`, and `status` `registered` or `skipped` with the `reason`.
- Not yet provided: the plugin-api compatibility check, shared module registration and `refresh()` after a plugin is installed (flowscripter/runtime#47).

### Class Diagram

A [`Runtime`](https://flowscripter.github.io/runtime/interfaces/Runtime.html) owns one [`RuntimeContext`](https://flowscripter.github.io/plugin-api/interfaces/RuntimeContext.html). The context's registry and datastore manager are views over the runtime's component registry, which starts with the in-memory datastore `memory`. The session manager starts with the session `default`, an in-memory session unless the host supplies one. Interfaces come from `@flowscripter/plugin-api`; [`MemoryDatastore`](https://flowscripter.github.io/runtime/interfaces/MemoryDatastore.html) and [`MemorySession`](https://flowscripter.github.io/runtime/interfaces/MemorySession.html) are exported, a [`ComponentPluginManager`](https://flowscripter.github.io/runtime/interfaces/ComponentPluginManager.html) registers plugin components with a [`Runtime`](https://flowscripter.github.io/runtime/interfaces/Runtime.html), `InternalSessionManager` and `ComponentRegistry` are internal to this module.

```mermaid
classDiagram
    class Runtime {
        +logger: Logger
        +output: Output
        +context: RuntimeContext
        +registerComponent(handle, component, kind)
        +unregisterComponent(handle) Promise~boolean~
        +updateConfig(config)
        +dispose() Promise~void~
    }
    class ComponentPluginManager {
        +load() Promise~void~
        +list() ComponentInfo[]
    }
    class RuntimeContext {
        +registry: Registry
        +datastoreManager: DatastoreManager
        +sessionManager: SessionManager
        +session: Session
    }
    class ComponentRegistry {
        +registry: Registry
        +datastoreManager: DatastoreManager
        +register(handle, component, kind)
        +unregister(handle)
        +drain()
    }
    class Registry {
        <<interface>>
        +getAllDatastores()
        +getAllDataModels()
    }
    class DatastoreManager {
        <<interface>>
        +getAll()
    }
    class SessionManager {
        <<interface>>
        +getAll()
    }
    class InternalSessionManager {
        +adopt(handle, session)
    }
    class Session {
        <<interface>>
        +graph: Graph
        +getAllDataEntries()
    }
    class MemorySession {
        +add(entry)
        +remove(entry) boolean
    }
    class FlowscripterComponent {
        <<interface>>
        +config
        +dispose()
    }
    class Datastore {
        <<interface>>
        +getAllDataEntries()
    }
    class DataModel {
        <<interface>>
    }
    class MemoryDatastore {
        +add(entry)
        +remove(entry) boolean
    }

    Runtime *-- RuntimeContext
    ComponentPluginManager --> Runtime : registerComponent
    Runtime *-- ComponentRegistry
    RuntimeContext --> Registry
    RuntimeContext --> DatastoreManager
    RuntimeContext --> SessionManager
    RuntimeContext --> Session : default
    ComponentRegistry --> Registry
    ComponentRegistry --> DatastoreManager
    ComponentRegistry o-- FlowscripterComponent
    SessionManager <|-- InternalSessionManager
    InternalSessionManager o-- Session
    Session <|-- MemorySession
    FlowscripterComponent <|-- Datastore
    FlowscripterComponent <|-- DataModel
    Datastore <|-- MemoryDatastore
    ComponentRegistry --> MemoryDatastore : memory
```

### API

Link to auto-generated API docs:

[API Documentation](https://flowscripter.github.io/runtime/index.html)

## Design Records

- [Architecture decision records](design/adr/) for decisions specific to this repo
- [Change specs and plans](design/changes/) from the agentic development workflow
- [Browser WASM spike](spikes/browser-wasm/): the runtime running in browsers with a WASM-backed component, with findings

## License

MIT © Flowscripter
