/**
 * Fills in `expected` in `cases.json` from today's TypeScript (Issue #4493).
 *
 *   deno run -A test/fixtures/evolution/completed-results/record.ts && deno fmt test/fixtures/evolution
 */
import {
  CASES,
  mergeResults,
  readCompletedResults,
} from "../../../evolution/CompletedResults.ts";
import { initWasmActivation } from "@wasm/mod.ts";

// The test shards load every file under `test/`, this one too.
if (import.meta.main) {
  await initWasmActivation();

  const cases = readCompletedResults().map((given) => ({
    ...given,
    expected: mergeResults(given),
  }));

  // A neuron or a synapse to a line keeps the file readable.
  const json = JSON.stringify({ cases }, null, 2).replace(
    /\{[^{}[\]]*\}/g,
    (leaf) => leaf.replace(/\s*\n\s*/g, " "),
  );
  Deno.writeTextFileSync(CASES, `${json}\n`);
}
