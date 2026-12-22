import { runScenario } from "./scenario.ts";

const result = await runScenario();
(globalThis as { spikeResult?: unknown }).spikeResult = result;
document.getElementById("result")!.textContent = JSON.stringify(
  result,
  null,
  2,
);
