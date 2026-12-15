/**
 * Restored from test/propagate/SaturatedArcTanDivertsToDirectPath.ts, deleted
 * with the TypeScript trainer in 65b1766 (Issue #4241, step 1 of the two-step
 * move). It now runs on the Rust trainer through the public `trainDir`; one
 * `propagate` + `propagateUpdate` in the original is one epoch here.
 *
 * The original asserted the direct weight's exact new value (−9) under
 * `generations: 0`. The Rust trainer does not take `generations` (it always
 * uses 1, which averages each proposal with the current value), so the error
 * is shared between the direct weight and the output bias. The restored test
 * asserts that the saturated bias stays put, the direct weight moves down and
 * the output reaches the target.
 */
import { assert, assertAlmostEquals } from "@std/assert";
import { biasOf, creatureFrom, trainOn, weightOf } from "./_helpers.ts";

Deno.test("restored SaturatedArcTanDivertsToDirectPath - saturated ArcTan parent diverts error to the direct path", () => {
  const creature = creatureFrom({
    input: 1,
    output: 1,
    neurons: [
      { uuid: "sat-arctan", type: "hidden", squash: "ArcTan", bias: 100 },
      { uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "sat-arctan", weight: 1 },
      { fromUUID: "sat-arctan", toUUID: "output-0", weight: 1 },
      { fromUUID: "input-0", toUUID: "output-0", weight: 1 },
    ],
  });
  const actual = creature.activate(new Float32Array([1]), false)[0];

  trainOn(creature, [{ input: [1], output: [actual - 10] }], {
    iterations: 1,
    learningRate: 1,
    maximumWeightAdjustmentScale: 1000,
    maximumBiasAdjustmentScale: 1000,
  });

  assertAlmostEquals(biasOf(creature, "sat-arctan"), 100, 1e-12);
  const direct = weightOf(creature, "input-0", "output-0");
  assert(direct < 1, `the direct weight should take the update, got ${direct}`);
  const after = creature.activate(new Float32Array([1]), false)[0];
  assertAlmostEquals(after, actual - 10, 1e-5);
});
