/**
 * Restored from test/propagate/NearZeroWeightGradientPropagation.ts, deleted
 * with the TypeScript trainer in 65b1766 (Issue #4241, step 1 of the two-step
 * move). Each test now runs on the Rust trainer through the public
 * `trainDir`. One `applyLearnings` in the original is one epoch here.
 */
import { assert } from "@std/assert";
import type { CreatureExport } from "../../mod.ts";
import {
  allFinite,
  biasOf,
  creatureFrom,
  type Sample,
  trainOn,
} from "./_helpers.ts";

const OPTIONS = {
  learningRate: 0.1,
  maximumWeightAdjustmentScale: 1,
  maximumBiasAdjustmentScale: 1,
};

function absError(json: CreatureExport, sample: Sample, epochs: number) {
  const creature = creatureFrom(json);
  const error = () =>
    Math.abs(
      creature.activate(new Float32Array(sample.input), false)[0] -
        sample.output[0],
    );
  const initial = error();
  trainOn(creature, [sample], { ...OPTIONS, iterations: epochs });
  return { initial, final: error() };
}

Deno.test("restored NearZeroWeightGradient - clamped gradient propagates through near-zero weight with TANH", () => {
  const { initial, final } = absError(
    {
      input: 1,
      output: 1,
      neurons: [
        { type: "hidden", uuid: "h1", squash: "TANH", bias: 0 },
        { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      ],
      synapses: [
        { fromUUID: "input-0", toUUID: "h1", weight: 1.0 },
        { fromUUID: "h1", toUUID: "output-0", weight: 1e-10 },
      ],
    },
    { input: [0.5], output: [0.5] },
    3,
  );
  assert(
    final < initial,
    `Error should decrease with clamped gradient propagation: initial=${initial}, final=${final}`,
  );
});

Deno.test("restored NearZeroWeightGradient - upstream neuron receives gradient through near-zero weight", () => {
  const creature = creatureFrom({
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "TANH", bias: 0 },
      { type: "hidden", uuid: "h2", squash: "TANH", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 0.5 },
      { fromUUID: "h1", toUUID: "h2", weight: 1e-10 },
      { fromUUID: "h2", toUUID: "output-0", weight: 0.8 },
    ],
  });
  // The original ran five cycles of fifty propagations and one apply.
  trainOn(creature, Array(50).fill({ input: [0.7], output: [0.4] }), {
    ...OPTIONS,
    iterations: 5,
  });
  const updated = biasOf(creature, "h1");
  assert(
    Math.abs(updated) > 1e-10,
    `H1 bias should change from gradient through near-zero weight: updated=${updated}`,
  );
});

Deno.test("restored NearZeroWeightGradient - no non-finite values from clamped propagation", () => {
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
    ...OPTIONS,
    iterations: 5,
  });
  const out = creature.activate(new Float32Array([0.5, 0.8]), false);
  assert(Number.isFinite(out[0]), `Output should be finite, got ${out[0]}`);
  assert(allFinite(creature), "every weight and bias should be finite");
});

Deno.test("restored NearZeroWeightGradient - multiple near-zero weights do not block all gradient paths", () => {
  const { initial, final } = absError(
    {
      input: 2,
      output: 1,
      neurons: [
        { type: "hidden", uuid: "h1", squash: "TANH", bias: 0 },
        { type: "hidden", uuid: "h2", squash: "TANH", bias: 0 },
        { type: "hidden", uuid: "h3", squash: "TANH", bias: 0 },
        { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      ],
      synapses: [
        { fromUUID: "input-0", toUUID: "h1", weight: 1e-10 },
        { fromUUID: "input-1", toUUID: "h2", weight: 1e-10 },
        { fromUUID: "h1", toUUID: "h3", weight: 1e-10 },
        { fromUUID: "h2", toUUID: "h3", weight: 1e-10 },
        { fromUUID: "h3", toUUID: "output-0", weight: 0.5 },
      ],
    },
    { input: [0.5, 0.8], output: [0.3] },
    5,
  );
  assert(
    final < initial,
    `Error should decrease even with multiple near-zero weight paths: initial=${initial}, final=${final}`,
  );
});
