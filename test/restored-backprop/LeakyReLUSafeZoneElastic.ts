/**
 * Restored from test/propagate/LeakyReLUSafeZoneElastic.ts, deleted with the
 * TypeScript trainer in 65b1766 (Issue #4241, step 1 of the two-step move).
 * It now runs on the Rust trainer through the public `trainDir`; one
 * `propagate` + `propagateUpdate` in the original is one epoch here.
 *
 * The original asserted the direct weight's exact new value (−9) under
 * `generations: 0`. The Rust trainer does not take `generations` (it always
 * uses 1, which averages each proposal with the current value), so the error
 * is shared between the direct weight and the output bias. The restored test
 * asserts where the error went: the blocked LeakyReLU path keeps its weight,
 * the direct weight moves towards −9, and the output reaches the target.
 */
import { assert, assertAlmostEquals } from "@std/assert";
import { creatureFrom, trainOn, weightOf } from "./_helpers.ts";

Deno.test("restored LeakyReLUSafeZoneElastic - safe zone diverts elastic error away from far-negative raw inputs", () => {
  // input-0 --(100)--> hidden-0 (LeakyReLU) --(0.1)--> output-0 (IDENTITY)
  // input-1 ---------------------(1.0)-----------------^
  const creature = creatureFrom({
    input: 2,
    output: 1,
    neurons: [
      { uuid: "hidden-0", type: "hidden", squash: "LeakyReLU", bias: 0 },
      { uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 100 },
      { fromUUID: "hidden-0", toUUID: "output-0", weight: 0.1 },
      { fromUUID: "input-1", toUUID: "output-0", weight: 1.0 },
    ],
  });
  const actual = creature.activate(new Float32Array([-1, 1]), false);
  assertAlmostEquals(actual[0], 0.9, 1e-7);

  trainOn(creature, [{ input: [-1, 1], output: [-9.1] }], {
    iterations: 1,
    learningRate: 1,
    maximumWeightAdjustmentScale: 100,
    maximumBiasAdjustmentScale: 100,
  });

  assertAlmostEquals(weightOf(creature, "hidden-0", "output-0"), 0.1, 1e-9);
  const direct = weightOf(creature, "input-1", "output-0");
  assert(direct < 1, `the direct weight should move towards −9, got ${direct}`);
  const after = creature.activate(new Float32Array([-1, 1]), false);
  assertAlmostEquals(after[0], -9.1, 1e-5);
});
