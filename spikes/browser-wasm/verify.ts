// Runs the scenario under Bun, then bundles index.html for the browser, serves it and runs the
// same scenario in headless Chromium, Firefox and WebKit. A browser that cannot launch on this
// host is reported as skipped. Chromium also runs the page under a Content-Security-Policy with
// and without 'wasm-unsafe-eval', which WASM compilation needs. Exits non-zero if any result
// differs from the expected one.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright";
import type { BrowserType } from "playwright";
import { runScenario } from "./src/scenario.ts";
import type { ScenarioResult } from "./src/scenario.ts";

const dir = import.meta.dir;
const outdir = join(dir, "dist");
const results: Record<string, ScenarioResult> = {};

results.bun = await runScenario();

rmSync(outdir, { recursive: true, force: true });
const build = await Bun.build({
  entrypoints: [join(dir, "index.html")],
  outdir,
  target: "browser",
  minify: true,
});
if (!build.success) {
  console.error(build.logs);
  process.exit(1);
}
for (const output of build.outputs) {
  console.log(
    `bundle: ${output.path.slice(outdir.length + 1)} ${output.size} bytes`,
  );
}

const CSP: Record<string, string> = {
  strict: "script-src 'self'",
  wasm: "script-src 'self' 'wasm-unsafe-eval'",
};

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    const file = Bun.file(
      join(outdir, url.pathname === "/" ? "index.html" : url.pathname),
    );
    if (!(await file.exists()))
      return new Response("not found", { status: 404 });
    const csp = CSP[url.searchParams.get("csp") ?? ""];
    return new Response(
      file,
      csp ? { headers: { "Content-Security-Policy": csp } } : {},
    );
  },
});

const expectations: Record<string, boolean> = { bun: true };
const runs: [string, BrowserType, string][] = [
  ["chromium", chromium, ""],
  ["chromium csp=strict", chromium, "?csp=strict"],
  ["chromium csp=wasm-unsafe-eval", chromium, "?csp=wasm"],
  ["firefox", firefox, ""],
  ["webkit", webkit, ""],
];

const skipped: string[] = [];
for (const [name, type, query] of runs) {
  let browser;
  try {
    browser = await type.launch();
  } catch (error) {
    const reason = String(error).match(
      /Host system is missing dependencies/,
    )?.[0];
    skipped.push(`${name}: ${reason ?? String(error).split("\n")[0]}`);
    continue;
  }
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(server.url.href + query);
    await page.waitForFunction(() => "spikeResult" in globalThis, undefined, {
      timeout: 15_000,
    });
    const result = (await page.evaluate(
      () => (globalThis as { spikeResult?: unknown }).spikeResult,
    )) as ScenarioResult;
    if (errors.length > 0)
      result.error = [result.error, ...errors].filter(Boolean).join("; ");
    results[name] = result;
    expectations[name] = !query.includes("strict");
    console.log(`${name} version ${browser.version()}`);
  } catch (error) {
    expectations[name] = true;
    results[name] = {
      ok: false,
      datastores: [],
      entries: [],
      freed: false,
      logs: [],
      error: String(error),
    };
  } finally {
    await browser.close();
  }
}
await server.stop();

let failed = false;
for (const [name, result] of Object.entries(results)) {
  const expected = expectations[name] ?? true;
  if (result.ok !== expected) failed = true;
  const entries = result.entries.map((e) => `${e.name}=${e.crc32}`).join(" ");
  console.log(
    `${result.ok === expected ? "PASS" : "FAIL"} ${name} (expected ${expected ? "ok" : "error"}): ${entries} freed=${result.freed}${result.error ? ` error=${result.error}` : ""}`,
  );
}
for (const skip of skipped) console.log(`SKIP ${skip}`);
process.exit(failed ? 1 : 0);
