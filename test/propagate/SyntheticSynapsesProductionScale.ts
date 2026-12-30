/**
 * Issue #1924 — training with synthetic synapses at production scale (~1,000+
 * neurons, ~18,000+ synapses). NEAT-AI-core's tests cover which connections are
 * tried and how many (Issue #4502).
 */

import { assert } from "@std/assert";
import { Creature } from "@creature";
import { train } from "../TrainTestOnlyUtil.ts";
import {
  createSeededRng,
  generateProductionCreature,
  generateTrainingData,
} from "./large/ProductionScaleCreature.ts";

Deno.test("synthetic synapses: full training lifecycle at production scale", () => {
  const rng = createSeededRng(42);
  const json = generateProductionCreature(10, 3, rng);
  const creature = Creature.fromJSON(json);

  const dataRng = createSeededRng(789);
  const trainingData = generateTrainingData(10, 3, 30, dataRng);

  // Train with synthetic synapses enabled (1 iteration to keep fast)
  creature.forwardOnly = true;
  const results = train(creature, trainingData, {
    targetError: 0.01,
    iterations: 1,
    learningRate: 0.1,
    disableRandomSamples: true,
    trainer: "ordinary",
    maximumBiasAdjustmentScale: 1,
    maximumWeightAdjustmentScale: 1,
    normaliseGradients: true,
    sparseRatio: 1,
    syntheticSynapses: true,
  });

  // Creature should be valid after training with synthetic synapses
  creature.validate();

  // Error should be finite
  assert(
    Number.isFinite(results.error),
    `Training error should be finite, got ${results.error}`,
  );

  // All weights and biases should be finite
  for (const synapse of creature.synapses) {
    assert(
      Number.isFinite(synapse.weight),
      `Synapse weight must be finite, got ${synapse.weight}`,
    );
  }
  for (const neuron of creature.neurons) {
    if (neuron.type !== "input" && neuron.type !== "constant") {
      assert(
        Number.isFinite(neuron.bias),
        `Neuron bias must be finite, got ${neuron.bias}`,
      );
    }
  }

  // Activations should produce finite output
  for (const sample of trainingData.slice(0, 3)) {
    const output = creature.activate(new Float32Array(sample.input));
    for (let j = 0; j < output.length; j++) {
      assert(
        Number.isFinite(output[j]),
        `Output must be finite after training, got ${output[j]}`,
      );
    }
  }
});
