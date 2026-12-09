# Browser WASM Spike

Feasibility check for [#12](https://github.com/flowscripter/runtime/issues/12): the runtime loads a component that contains Rust compiled to WASM, in a browser. This is a spike, not part of the published package, and CI does not run it.

## Result

It works. The same runtime source and the same component run under Bun, headless Chromium 159 and headless Firefox 159, with no change to the runtime. WebKit was not checked because the local host lacks its system libraries (`verify.ts` reports it as skipped).

## What the Prototype Does

`src/checksum-datastore.ts` is a `Datastore` component whose state lives in WASM. The Rust crate in `crate/` keeps named byte buffers' CRC-32 values in a `ChecksumStore` struct, built with `wasm-pack --target web` like `template-bun-wasm-rust-library`. The component is exposed as a `DatastoreExtensionDescriptor`, so it has the same shape as a plugin-provided component.

`src/scenario.ts` runs the same steps in every environment:

1. Creates a runtime with component config `checksums: { seed: {...} }`.
2. Gets the `ComponentFactory` from the extension descriptor and creates the datastore from `runtime.getComponentConfig("checksums")`. The factory loads and instantiates the WASM module.
3. Registers it with `registerComponent("checksums", datastore, "datastore")` and adds an entry from JavaScript bytes.
4. Reads the entries back through `runtime.context.datastoreManager` and checks the CRC-32 values against reference values.
5. Calls `runtime.dispose()`, which calls the component's `dispose()`, which frees the Rust struct. A later call into the store throws, which shows the native memory was released.

## Findings

- **The runtime needs no change.** It has no Bun or Node imports, and the browser bundle has no `Bun.*` references. Importing values (`FLOWSCRIPTER_DATASTORE`, `ComponentConfigError`) from `@flowscripter/plugin-api` does not pull `dynamic-plugin-framework` code into the bundle. The minified bundle of runtime, plugin-api values, component and wasm-bindgen glue is about 41 KB, plus an 18 KB `.wasm` file.
- **WASM loading belongs to the component, and the component has to import the `.wasm` file itself.** `bun build --target browser` does not rewrite `new URL("x_bg.wasm", import.meta.url)`, which wasm-bindgen's default `init()` uses, and does not copy the file, so calling `init()` with no argument fails in a Bun bundle. Importing the `.wasm` file uses Bun's file loader: the bundler copies it as a hashed asset and the import becomes a path relative to the bundle. Under the Bun runtime the same import is an absolute path.
- **One loading path works in Bun and in browsers.** `fetch(new URL(wasmPath, import.meta.url))` gives a `file:` URL under Bun and an `http:` URL next to the bundle in a browser, and Bun's `fetch` reads `file:` URLs. The bytes are passed to `init({ module_or_path })`. This removes the `typeof Bun` branch that `template-bun-wasm-rust-library` uses today.
- **Async loading fits the existing API.** `ComponentFactory.create` is already async, so the WASM can be fetched and compiled there. Sync `initSync` is not needed.
- **`dispose()` is where native memory is released.** wasm-bindgen structs are not freed by garbage collection unless the glue is built with weak references, so a WASM-backed component should call `free()` in `dispose()`. The runtime already disposes components in reverse registration order, so this needs nothing new.
- **Hosts with a Content Security Policy must allow `'wasm-unsafe-eval'`.** With `script-src 'self'` Chromium refuses to compile the module, and the error surfaces as a rejected `factory.create`. With `script-src 'self' 'wasm-unsafe-eval'` it works. The browser host should document this and report a failed factory as a skipped component, which plugin-api already describes for config errors.
- **Not covered by the prototype:** WebKit, and loading the component from a plugin through a plugin manager. The next section answers the open questions from review.

## Follow-up Questions

### Loading a Component From a Plugin in the Browser

Checked with a throwaway probe (not kept in this folder): `@flowscripter/dynamic-plugin-framework` 2.3.12 bundled with `bun build --target browser` and run in headless Chromium, loading a URL-served plugin bundle.

- **The build fails as published.** `PluginLoader`, `UrlPluginSource` and `UrlListPluginRepository` use `import os from "node:os"`, and Bun's browser polyfill for `node:os` has no default export. The main entry point re-exports every repository and manager, so importing anything from it pulls these modules in.
- **With only that import changed** (`import * as os from "node:os"`), the bundle builds and `DefaultPluginManager` loads, registers and instantiates an extension from a URL plugin through both `UrlListPluginRepository` and `HttpManifestPluginRepository`. `loadPlugin` already imports the URL directly when `Bun` is absent. The bundle is about 97 KB unminified, including the `node:path` and `node:os` polyfills and `semver`.
- **Not browser-capable:** `HttpPluginManager.install` and `uninstall` write and delete bundle files with `node:fs/promises` and `Bun.write`, and `LocalFolderPluginRepository` keeps its manifest with `Bun.file`. `NpmPluginManager` and `NpmPluginRepository` shell out and read `node_modules`, which has no browser equivalent.
- **So, yes:** a browser host can use `HttpManifestPluginRepository` (a marketplace manifest) or `UrlListPluginRepository` (a fixed list) with `DefaultPluginManager` once the `node:os` import is fixed. For install and uninstall, `HttpPluginManager` needs a browser local repository: one that records the installed bundle URLs and manifest entries in browser storage (for example IndexedDB) and imports from the original URL, so the HTTP cache does the caching. Copying the bytes and importing them from a `blob:` URL would break the component's relative `.wasm` URL (see below). The dependency resolution in `HttpPluginManager` has no platform dependency and can be shared.
- **A WASM-backed plugin ships its `.wasm` next to the bundle.** `fetch(new URL(wasmPath, import.meta.url))` resolves against the plugin's own URL, so a browser fetches it from the plugin's origin. That origin needs CORS headers when it differs from the host page's. Under Bun, `loadPlugin` copies only the bundle file of a remote plugin into its cache folder, so the relative `.wasm` URL points into the cache folder, where the file is missing. This is from reading `PluginLoader`; the probe did not run it. A remote WASM plugin under Bun needs the loader to fetch the assets too, or the plugin to inline its `.wasm`.

Effect on "Browser Hosts" in dynamic-plugin-framework's `README/implementation-details.md`: the import map guidance still holds, and a WASM-backed plugin adds three points. `@flowscripter/plugin-api` must be in the import map when the plugin imports values from it (such as `ComponentConfigError`), otherwise the plugin has its own copy and `instanceof` checks fail. The host's CSP needs `'wasm-unsafe-eval'`. The `.wasm` asset is fetched relative to the plugin URL, so it must be served beside the bundle with CORS headers when cross-origin.

The README of dynamic-plugin-framework links an `example-host-webapp` repo that does not exist. `template-bun-webapp` exists and could be the base for one.

### WASM Threads and `SharedArrayBuffer`

Nothing in the org needs either today. Every WASM component and every `js` payload IO plugin (for example `io-plugin-http`, which uses `fetch`) works single-threaded on the page's thread or in a Worker. Where they would come in:

- **Zero-copy native payloads between plugins.** `NativePayload` is a raw pointer into process memory, which works under Bun FFI because all native libraries share one address space. In a browser each WASM module has its own linear memory, so a pointer from one module means nothing to another. Passing `native` payloads between two WASM plugins without copying needs one shared `WebAssembly.Memory` imported by both. Doing that across a Worker boundary needs it to be shared memory, backed by a `SharedArrayBuffer`. This is the main place pluggable-io-framework would meet them.
- **Blocking waits.** `io-plugin-filesystem-native`'s `WorkerWaker` parks a Worker in a blocking native call. The browser equivalent is `Atomics.wait` on a `SharedArrayBuffer` in a Worker, since the main thread may not block.
- **Parallel CPU work inside one component**, such as hashing or compressing large items across cores. That needs Rust built with the `atomics` and `bulk-memory` target features (nightly with `-Z build-std` today), a shared memory, and a thread pool such as `wasm-bindgen-rayon`, which starts Web Workers.

What using them involves: the page must be cross-origin isolated, by serving it with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` (or `credentialless`). Then every cross-origin resource, plugin bundles and `.wasm` included, must send CORS or `Cross-Origin-Resource-Policy` headers, and cross-origin popups and some embeds stop working. A host has to check `crossOriginIsolated` and fall back to copying, so the payload converters would need a copying path for non-isolated pages. Bun needs none of this, because `SharedArrayBuffer` is always available there. These are design notes, not measured here.

## Suggested Follow-ups

- Update `template-bun-wasm-rust-library` to the single `fetch(new URL(wasmPath, import.meta.url))` loading path, and to free wasm-bindgen structs in `dispose()` where it wraps them in a component.
- Make dynamic-plugin-framework's main entry point bundle for the browser (the `node:os` default import), add a browser local repository so `HttpPluginManager` can install and uninstall in a browser, and add a browser example host so the README link works.

## Running It

Needs Rust with the `wasm32-unknown-unknown` target, `wasm-pack` and Bun. From this folder:

```bash
bun install
bunx playwright install chromium firefox webkit
bun run verify
```

`bun run verify` builds the WASM into `pkg/`, runs the scenario under Bun, bundles `index.html` into `dist/`, serves it on a free port and runs the scenario in each browser. It prints `PASS`, `FAIL` or `SKIP` per run and exits non-zero on any failure. `crate/` has a Rust unit test for the CRC-32 (`cargo test` in `crate/`).
