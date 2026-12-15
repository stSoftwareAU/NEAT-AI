/**
 * Restored from test/propagate/TinyWeightRecursionAvoidance.ts, deleted with
 * the TypeScript trainer in 65b1766 (Issue #4241, step 1 of the two-step
 * move). It now runs on the Rust trainer through the public `trainDir`; one
 * `propagate` + `propagateUpdate` in the original is one epoch here.
 */
import { assert } from "@std/assert";
import { allFinite, biasOf, creatureFrom, trainOn } from "./_helpers.ts";

Deno.test("restored TinyWeightRecursionAvoidance - avoids recursing activation targets through tiny weights (bounded squash parent)", () => {
  // A tiny weight from a LOGISTIC parent asks for a huge parent activation;
  // the clamped target (Issue #1873) must keep every value finite.
  const creature = creatureFrom({
    input: 1,
    output: 1,
    neurons: [
      { uuid: "logistic-hidden", type: "hidden", squash: "LOGISTIC", bias: 0 },
      { uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "logistic-hidden", weight: 1 },
      { fromUUID: "logistic-hidden", toUUID: "output-0", weight: 1e-6 },
      { fromUUID: "input-0", toUUID: "output-0", weight: 1 },
    ],
  });
  trainOn(creature, [{ input: [1], output: [-100] }], {
    iterations: 1,
    learningRate: 1,
    maximumWeightAdjustmentScale: 1000,
    maximumBiasAdjustmentScale: 1000,
  });
  const bias = biasOf(creature, "logistic-hidden");
  assert(Number.isFinite(bias), `Hidden bias must remain finite, got ${bias}`);
  assert(allFinite(creature), "every weight and bias must be finite");
});
