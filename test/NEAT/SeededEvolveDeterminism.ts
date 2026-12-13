/**
 * A seeded, single-threaded evolveDataSet run is reproducible (Issue #4261).
 */

import { assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { resetGlobalRandomNumberGeneratorForTesting } from "@utils/RandomNumberGenerator.ts";

const XOR_SET = [
  { input: Float32Array.from([0, 0]), output: Float32Array.from([0]) },
  { input: Float32Array.from([0, 1]), output: Float32Array.from([1]) },
  { input: Float32Array.from([1, 0]), output: Float32Array.from([1]) },
  { input: Float32Array.from([1, 1]), output: Float32Array.from([0]) },
];

Deno.test({
  name: "evolveDataSet with a fixed seed and threads 1 gives the same champion",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    // A single seed only diverged on some runs before the fix, so several seeds make the regression reliably visible.
    for (const seed of [4242, 1, 2, 3, 5, 8]) {
      const startJson = JSON.stringify(new Creature(2, 1).exportJSON());

      const run = async () => {
        try {
          const c = Creature.fromJSON(JSON.parse(startJson));
          const r = await c.evolveDataSet(XOR_SET, {
            seed,
            populationSize: 12,
            iterations: 25,
            targetError: 0,
            threads: 1,
            // Background training merges by wall-clock completion, which the seed cannot control (Issue #4261).
            trainPerGen: 0,
            costOfGrowth: 0,
          });
          const json = c.exportJSON();
          return {
            error: r.error,
            neurons: json.neurons.map((
              n,
            ) => [n.type, n.squash, n.bias, n.uuid]),
            synapses: json.synapses.map((
              s,
            ) => [s.fromUUID, s.toUUID, s.weight, s.type]),
          };
        } finally {
          resetGlobalRandomNumberGeneratorForTesting();
        }
      };

      // deno-lint-ignore no-await-in-loop
      const first = await run();
      // deno-lint-ignore no-await-in-loop
      const second = await run();
      assertEquals(first, second, `seed ${seed} diverged between runs`);
    }
  },
});
