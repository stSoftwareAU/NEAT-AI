/**
 * Fills in `draws`, `uuids` and `expected` in `cases.json` from today's
 * TypeScript (Issue #4475).
 *
 * The draws and UUIDs a case lists are played back first. Once they run out
 * the rest are made up, and any that are left over are dropped.
 *
 *   deno run -A test/fixtures/breed/crossover/record.ts && deno fmt test/fixtures/breed/crossover
 */
import {
  breed,
  CASES,
  readCrossoverCases,
} from "../../../breed/CrossoverCorpus.ts";
import { initWasmActivation } from "@wasm/mod.ts";

// The test shards load every file under `test/`, this one too.
if (import.meta.main) {
  await initWasmActivation();

  const cases = readCrossoverCases().map((crossover) => {
    const draws: number[] = [];
    const uuids: string[] = [];
    const expected = breed(crossover, {
      draw() {
        const next = crossover.draws?.[draws.length] ?? Math.random();
        draws.push(next);
        return next;
      },
      uuid() {
        const n = String(uuids.length + 1);
        const next = crossover.uuids?.[uuids.length] ??
          `00000000-0000-4000-8000-${n.padStart(12, "0")}`;
        uuids.push(next);
        return next;
      },
    });
    return { ...crossover, draws, uuids, expected };
  });

  // A neuron or a synapse to a line keeps the file readable.
  const json = JSON.stringify({ cases }, null, 2).replace(
    /\{[^{}[\]]*\}/g,
    (leaf) => leaf.replace(/\s*\n\s*/g, " "),
  );
  Deno.writeTextFileSync(CASES, `${json}\n`);
}
