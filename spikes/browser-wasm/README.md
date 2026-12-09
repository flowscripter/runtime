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
- **Not covered:** installing a component from a plugin at runtime in the browser (the plugin manager is not browser-ready), WASM threads or `SharedArrayBuffer` (they need cross-origin isolation headers), and WebKit.

## Suggested Follow-ups

- Update `template-bun-wasm-rust-library` to the single `fetch(new URL(wasmPath, import.meta.url))` loading path, and to free wasm-bindgen structs in `dispose()` where it wraps them in a component.
- Decide how a browser host discovers components, since dynamic installation is out of scope here.

## Running It

Needs Rust with the `wasm32-unknown-unknown` target, `wasm-pack` and Bun. From this folder:

```bash
bun install
bunx playwright install chromium firefox webkit
bun run verify
```

`bun run verify` builds the WASM into `pkg/`, runs the scenario under Bun, bundles `index.html` into `dist/`, serves it on a free port and runs the scenario in each browser. It prints `PASS`, `FAIL` or `SKIP` per run and exits non-zero on any failure. `crate/` has a Rust unit test for the CRC-32 (`cargo test` in `crate/`).
