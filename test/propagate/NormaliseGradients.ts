/**
 * Gradient Normalisation Tests
 *
 * Issue #1872 - Tests for the normaliseGradients config option that dampens
 * gradient magnification in high fan-out neurons by dividing accumulated
 * error signals by sqrt(targetDeltaCount).
 *
 * Part of #1869
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import { exportJSONWithRuntimeIds } from "@architecture/PopulateRuntimeIdsFromCreature.ts";
import { train } from "../TrainTestOnlyUtil.ts";

// ---------------------------------------------------------------------------
// Test 1: Default behaviour preserves sum (backwards compatible)
// ---------------------------------------------------------------------------
Deno.test("NormaliseGradients - default false preserves summing behaviour", () => {
  // With normaliseGradients defaulting to false, gradient accumulation
  // should behave identically to the existing sum-based approach.
  const config = createBackPropagationConfig({
    generations: 1,
    learningRate: 0.1,
  });
  assertEquals(
    config.normaliseGradients,
    false,
    "normaliseGradients should default to false",
  );
});

const ONE_STEP_OPTIONS = {
  iterations: 1,
  targetError: 0,
  generations: 1,
  learningRate: 0.1,
  plankConstant: 1e-12,
  maximumWeightAdjustmentScale: 10,
  maximumBiasAdjustmentScale: 10,
  disableRandomSamples: true,
  batchSize: 1,
};

/**
 * One Rust training step on a single sample; returns the input synapse's
 * weight change.
 */
function inputWeightChange(
  json: CreatureExport,
  target: Float32Array,
  normaliseGradients: boolean,
): number {
  const creature = Creature.fromJSON(json);
  creature.forwardOnly = true;
  const input = new Float32Array(json.input).fill(1.0);
  train(creature, [{ input, output: target }], {
    ...ONE_STEP_OPTIONS,
    normaliseGradients,
  });
  const weight =
    exportJSONWithRuntimeIds(creature).synapses.find((s) =>
      s.fromUUID === "input-0"
    )!.weight;
  return Math.abs(weight - 1.0);
}

// ---------------------------------------------------------------------------
// Test 2: Normalisation reduces gradient magnification for high fan-out
// ---------------------------------------------------------------------------
Deno.test("NormaliseGradients - reduces gradient magnification for high fan-out", () => {
  // A hidden neuron fans out to 20 outputs.
  const outputCount = 20;

  const neurons: CreatureExport["neurons"] = [
    { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
  ];
  const synapses: CreatureExport["synapses"] = [
    { fromUUID: "input-0", toUUID: "h1", weight: 1.0 },
  ];
  for (let i = 0; i < outputCount; i++) {
    neurons.push({
      type: "output",
      uuid: `output-${i}`,
      squash: "IDENTITY",
      bias: 0,
    });
    synapses.push({ fromUUID: "h1", toUUID: `output-${i}`, weight: 1.0 });
  }
  const json: CreatureExport = {
    input: 1,
    output: outputCount,
    neurons,
    synapses,
  };
  const target = new Float32Array(outputCount).fill(1.1);

  const sumWeightChange = inputWeightChange(json, target, false);
  const normWeightChange = inputWeightChange(json, target, true);

  assert(sumWeightChange > 0, `Sum mode should produce weight change`);
  assert(normWeightChange > 0, `Normalised mode should produce weight change`);
  assert(
    normWeightChange < sumWeightChange,
    `Normalised weight change (${normWeightChange}) should be smaller than summed (${sumWeightChange})`,
  );
});

// ---------------------------------------------------------------------------
// Test 3: Single downstream path is unaffected by normalisation
// ---------------------------------------------------------------------------
Deno.test("NormaliseGradients - single downstream unaffected", () => {
  const json: CreatureExport = {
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
  };
  const target = new Float32Array([1.1]);

  const diff = Math.abs(
    inputWeightChange(json, target, false) -
      inputWeightChange(json, target, true),
  );
  assert(
    diff < 1e-6,
    `Single downstream: normalised and sum weights should match, diff=${diff}`,
  );
});

// ---------------------------------------------------------------------------
// Test 4: Config option is correctly frozen
// ---------------------------------------------------------------------------
Deno.test("NormaliseGradients - config option correctly set and frozen", () => {
  const configTrue = createBackPropagationConfig({
    normaliseGradients: true,
  });
  assertEquals(configTrue.normaliseGradients, true);

  const configFalse = createBackPropagationConfig({
    normaliseGradients: false,
  });
  assertEquals(configFalse.normaliseGradients, false);

  const configDefault = createBackPropagationConfig({});
  assertEquals(configDefault.normaliseGradients, false);

  // Config should be frozen.
  assert(Object.isFrozen(configTrue), "Config should be frozen");
});
