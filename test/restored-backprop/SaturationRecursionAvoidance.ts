/**
 * Restored from test/propagate/SaturationRecursionAvoidance.ts, deleted with
 * the TypeScript trainer in 65b1766 (Issue #4241, step 1 of the two-step
 * move). It now runs on the Rust trainer through the public `trainDir`; one
 * `propagate` + `propagateUpdate` in the original is one epoch here.
 */
import { assertAlmostEquals, assertNotEquals } from "@std/assert";
import { biasOf, creatureFrom, trainOn } from "./_helpers.ts";

Deno.test("restored SaturationRecursionAvoidance - does not recurse into saturated bounded parents (ArcTan/TANH)", () => {
  const creature = creatureFrom({
    input: 1,
    output: 1,
    neurons: [
      { uuid: "sat-arctan", type: "hidden", squash: "ArcTan", bias: 100 },
      { uuid: "sat-tanh", type: "hidden", squash: "TANH", bias: 100 },
      { uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "sat-arctan", weight: 1e-6 },
      { fromUUID: "input-0", toUUID: "sat-tanh", weight: 1e-6 },
      { fromUUID: "sat-arctan", toUUID: "output-0", weight: 1 },
      { fromUUID: "sat-tanh", toUUID: "output-0", weight: 1 },
    ],
  });
  const actual = creature.activate(new Float32Array([0]), false)[0];
  assertNotEquals(actual, 0, "sanity: output should be non-zero");

  trainOn(creature, [{ input: [0], output: [-(actual + 10)] }], {
    iterations: 1,
    learningRate: 1,
    maximumWeightAdjustmentScale: 1000,
    maximumBiasAdjustmentScale: 1000,
  });

  assertAlmostEquals(biasOf(creature, "sat-arctan"), 100, 1e-12);
  assertAlmostEquals(biasOf(creature, "sat-tanh"), 100, 1e-12);
});
