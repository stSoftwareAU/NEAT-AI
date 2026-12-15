/**
 * Restored from test/propagate/TopologicalBackpropagation.ts, deleted with the
 * TypeScript trainer in 65b1766 (Issue #4241, step 1 of the two-step move).
 * Each test now runs on the Rust trainer through the public `trainDir`. One
 * `applyLearnings` in the original is one epoch here. TypeScript-only options
 * (`generations`, `plankConstant`, `batchSize`, `trainingMutationRate`) are
 * not sent to the Rust trainer and are left out.
 *
 * Not restored: "self-loop handled correctly". `trainDir` takes forward-only
 * creatures only, and a forward-only creature cannot hold a self-loop.
 */
import { assert, assertEquals, assertGreater } from "@std/assert";
import type { CreatureExport } from "../../mod.ts";
import { creatureFrom, type Sample, trainOn, weightOf } from "./_helpers.ts";

/** Sum of absolute output errors for one sample. */
function absError(
  creature: ReturnType<typeof creatureFrom>,
  sample: Sample,
): number {
  const out = creature.activate(new Float32Array(sample.input), false);
  return sample.output.reduce((sum, t, i) => sum + Math.abs(out[i] - t), 0);
}

const CONFIG = {
  iterations: 1,
  learningRate: 0.05,
  maximumWeightAdjustmentScale: 1,
  maximumBiasAdjustmentScale: 1,
};

function assertErrorDecreases(json: CreatureExport, sample: Sample) {
  const creature = creatureFrom(json);
  const initialError = absError(creature, sample);
  trainOn(creature, [sample], CONFIG);
  const finalError = absError(creature, sample);
  assert(
    finalError < initialError,
    `Error should decrease: initial=${initialError}, final=${finalError}`,
  );
}

Deno.test("restored TopologicalBackpropagation - single neuron convergence", () => {
  const creature = creatureFrom({
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 0.5 }],
  });
  const sample = { input: [1.0], output: [0.8] };
  trainOn(creature, [sample], { ...CONFIG, learningRate: 0.1 });
  const error = absError(creature, sample);
  assert(error < 0.3, `Error should decrease after training, got ${error}`);
});

Deno.test("restored TopologicalBackpropagation - multi-layer convergence", () => {
  assertErrorDecreases({
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "TANH", bias: 0 },
      { type: "hidden", uuid: "h2", squash: "TANH", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "h1", weight: 0.3 },
      { fromUUID: "h1", toUUID: "h2", weight: 0.4 },
      { fromUUID: "h2", toUUID: "output-0", weight: 0.6 },
    ],
  }, { input: [0.5, 0.8], output: [0.4] });
});

Deno.test("restored TopologicalBackpropagation - diamond topology converges", () => {
  assertErrorDecreases({
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "TANH", bias: 0 },
      { type: "hidden", uuid: "h2", squash: "TANH", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 0.5 },
      { fromUUID: "input-0", toUUID: "h2", weight: 0.3 },
      { fromUUID: "h1", toUUID: "output-0", weight: 0.4 },
      { fromUUID: "h2", toUUID: "output-0", weight: 0.6 },
    ],
  }, { input: [0.7], output: [0.3] });
});

Deno.test("restored TopologicalBackpropagation - multiple outputs converge", () => {
  assertErrorDecreases({
    input: 2,
    output: 2,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "TANH", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "h1", weight: 0.3 },
      { fromUUID: "h1", toUUID: "output-0", weight: 0.4 },
      { fromUUID: "h1", toUUID: "output-1", weight: 0.6 },
    ],
  }, { input: [0.5, 0.8], output: [0.3, 0.7] });
});

Deno.test("restored TopologicalBackpropagation - weight updates applied", () => {
  const creature = creatureFrom({
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 0.5 }],
  });
  trainOn(creature, [{ input: [1.0], output: [0.8] }], {
    ...CONFIG,
    learningRate: 0.1,
  });
  assert(
    weightOf(creature, "input-0", "output-0") !== 0.5,
    "Weight should be updated after training",
  );
});

Deno.test("restored TopologicalBackpropagation - no error produces no change", () => {
  // The original read the internal `noChange` flag; the observable outcome is
  // that a creature whose output already matches the target is left as is.
  const json: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 1.0 }],
  };
  const creature = creatureFrom(json);
  const before = creature.exportJSON();
  trainOn(creature, [{ input: [0.5], output: [0.5] }], {
    ...CONFIG,
    learningRate: 0.1,
  });
  const after = creature.exportJSON();
  assertEquals(after.synapses[0].weight, before.synapses[0].weight);
  assertEquals(after.neurons[0].bias, before.neurons[0].bias);
});

Deno.test("restored TopologicalBackpropagation - deep network converges", () => {
  assertErrorDecreases({
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "TANH", bias: 0 },
      { type: "hidden", uuid: "h2", squash: "TANH", bias: 0 },
      { type: "hidden", uuid: "h3", squash: "TANH", bias: 0 },
      { type: "hidden", uuid: "h4", squash: "TANH", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "h1", weight: 0.3 },
      { fromUUID: "h1", toUUID: "h2", weight: 0.4 },
      { fromUUID: "h2", toUUID: "h3", weight: 0.6 },
      { fromUUID: "h3", toUUID: "h4", weight: 0.5 },
      { fromUUID: "h4", toUUID: "output-0", weight: 0.7 },
    ],
  }, { input: [0.5, 0.8], output: [0.2] });
});

Deno.test("restored TopologicalBackpropagation - fan-out gradient scales with downstream count", () => {
  const options = {
    iterations: 1,
    learningRate: 0.1,
    maximumWeightAdjustmentScale: 10,
    maximumBiasAdjustmentScale: 10,
  };
  const single = creatureFrom({
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 1.0 },
      { fromUUID: "h1", toUUID: "output-0", weight: 1.0 },
    ],
  });
  trainOn(single, [{ input: [1.0], output: [1.1] }], options);
  const singleChange = Math.abs(weightOf(single, "input-0", "h1") - 1.0);

  const triple = creatureFrom({
    input: 1,
    output: 3,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-2", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 1.0 },
      { fromUUID: "h1", toUUID: "output-0", weight: 1.0 },
      { fromUUID: "h1", toUUID: "output-1", weight: 1.0 },
      { fromUUID: "h1", toUUID: "output-2", weight: 1.0 },
    ],
  });
  trainOn(triple, [{ input: [1.0], output: [1.1, 1.1, 1.1] }], options);
  const tripleChange = Math.abs(weightOf(triple, "input-0", "h1") - 1.0);

  assertGreater(singleChange, 0, "single output should change the weight");
  const ratio = tripleChange / singleChange;
  assert(
    ratio > 2.0,
    `Fan-out gradient ratio should be ~3 (sum), got ${ratio} (averaging would give ~1)`,
  );
});

Deno.test("restored TopologicalBackpropagation - fan-out convergence improved", () => {
  assertErrorDecreases({
    input: 2,
    output: 4,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "TANH", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-2", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-3", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "h1", weight: 0.3 },
      { fromUUID: "h1", toUUID: "output-0", weight: 0.4 },
      { fromUUID: "h1", toUUID: "output-1", weight: 0.5 },
      { fromUUID: "h1", toUUID: "output-2", weight: 0.3 },
      { fromUUID: "h1", toUUID: "output-3", weight: 0.6 },
    ],
  }, { input: [0.5, 0.8], output: [0.2, 0.3, 0.1, 0.4] });
});
