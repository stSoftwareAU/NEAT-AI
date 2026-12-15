/**
 * Restored from test/propagate/ZeroWeightRecovery.ts, deleted with the
 * TypeScript trainer in 65b1766 (Issue #4241, step 1 of the two-step move).
 * Each test now runs on the Rust trainer through the public `trainDir`. One
 * `applyLearnings` in the original is one epoch here. TypeScript-only options
 * (`generations`, `plankConstant`, `batchSize`, `trainingMutationRate`) are
 * not sent to the Rust trainer and are left out.
 */
import { assert } from "@std/assert";
import { allFinite, creatureFrom, mse, trainOn, weightOf } from "./_helpers.ts";

const SAMPLE = { input: [1.0], output: [0.8] };

Deno.test("restored ZeroWeightRecovery - near-zero weight develops non-zero weight", () => {
  const creature = creatureFrom({
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 1.0 },
      { fromUUID: "h1", toUUID: "output-0", weight: 1e-10 },
    ],
  });
  assert(Math.abs(weightOf(creature, "h1", "output-0")) < 1e-7);
  trainOn(creature, [SAMPLE], {
    iterations: 1,
    learningRate: 0.1,
    maximumWeightAdjustmentScale: 1,
    maximumBiasAdjustmentScale: 1,
  });
  const updated = weightOf(creature, "h1", "output-0");
  assert(
    Math.abs(updated) > 1e-5,
    `Near-zero weight should recover through backprop, got ${updated}`,
  );
});

Deno.test("restored ZeroWeightRecovery - error propagates through zero-weight connection", () => {
  const creature = creatureFrom({
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 1e-10 },
      { fromUUID: "h1", toUUID: "output-0", weight: 1.0 },
    ],
  });
  const initialError = mse(creature, [SAMPLE]);
  trainOn(creature, [SAMPLE], {
    iterations: 5,
    learningRate: 0.1,
    maximumWeightAdjustmentScale: 1,
    maximumBiasAdjustmentScale: 1,
  });
  const updated = weightOf(creature, "input-0", "h1");
  assert(
    Math.abs(updated) > 1e-5,
    `Near-zero input→hidden weight should recover, got ${updated}`,
  );
  const finalError = mse(creature, [SAMPLE]);
  assert(
    finalError < initialError,
    `Error should decrease: initial=${initialError}, final=${finalError}`,
  );
});

Deno.test("restored ZeroWeightRecovery - no NaN or Infinity from near-zero weights", () => {
  const creature = creatureFrom({
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "TANH", bias: 0 },
      { type: "hidden", uuid: "h2", squash: "TANH", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 1e-10 },
      { fromUUID: "input-1", toUUID: "h2", weight: 0.5 },
      { fromUUID: "h1", toUUID: "output-0", weight: 1e-10 },
      { fromUUID: "h2", toUUID: "output-0", weight: 0.5 },
    ],
  });
  trainOn(creature, [{ input: [0.5, 0.8], output: [0.4] }], {
    iterations: 1,
    learningRate: 0.05,
    maximumWeightAdjustmentScale: 1,
    maximumBiasAdjustmentScale: 1,
  });
  const out = creature.activate(new Float32Array([0.5, 0.8]), false);
  assert(Number.isFinite(out[0]), `Output should be finite, got ${out[0]}`);
  assert(allFinite(creature), "every weight and bias should be finite");
});
