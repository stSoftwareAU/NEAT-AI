/**
 * Restored from test/propagate/Constants.ts, deleted with the TypeScript
 * trainer in 65b1766 (Issue #4241, step 1 of the two-step move). Each test
 * now runs on the Rust trainer through the public `trainDir`: one
 * `propagateUpdate` in the original is one epoch here, and the samples
 * propagated before it are that epoch's records.
 *
 * The originals retried up to 100+ times because the TypeScript trainer drew
 * random samples; the Rust trainer is deterministic here, so each test trains
 * once. The many-generations test also drew a random learning-rate strategy,
 * so it pins `fixed` (see the comment in that test).
 */
import { assertAlmostEquals } from "@std/assert";
import type { CreatureExport } from "../../mod.ts";
import {
  creatureFrom,
  type Sample,
  seededRandom,
  trainOn,
} from "./_helpers.ts";

const CREATURE: CreatureExport = {
  neurons: [
    { type: "output", squash: "IDENTITY", uuid: "output-0", bias: 0 },
  ],
  synapses: [
    { fromUUID: "input-0", toUUID: "output-0", weight: 1 },
    { fromUUID: "input-1", toUUID: "output-0", weight: 1 },
    { fromUUID: "input-2", toUUID: "output-0", weight: 1 },
  ],
  input: 3,
  output: 1,
};

function makeOutput(input: number[]): number[] {
  return [
    Math.PI + input[0] * Math.E + input[1] * Math.SQRT2 + input[2] * Math.LN2,
  ];
}

function sample(input: number[]): Sample {
  return { input, output: makeOutput(input) };
}

function output(creature: ReturnType<typeof creatureFrom>, input: number[]) {
  return creature.activate(new Float32Array(input), false)[0];
}

Deno.test("restored Constants - backprop converges single sample to constant-weighted target", () => {
  const creature = creatureFrom(CREATURE);
  const inA = [-1, 1, 0];
  trainOn(creature, [sample(inA)], {
    iterations: 200,
    learningRate: 0.3,
    maximumWeightAdjustmentScale: 0.5,
    maximumBiasAdjustmentScale: 0.5,
  });
  assertAlmostEquals(output(creature, inA), makeOutput(inA)[0], 0.001);
});

Deno.test("restored Constants - backprop converges repeated identical samples to constant target", () => {
  const creature = creatureFrom(CREATURE);
  const inA = [-1, 1, 0];
  trainOn(creature, Array(10).fill(sample(inA)), {
    iterations: 200,
    learningRate: 0.3,
    maximumWeightAdjustmentScale: 0.5,
    maximumBiasAdjustmentScale: 0.5,
  });
  assertAlmostEquals(output(creature, inA), makeOutput(inA)[0], 0.001);
});

Deno.test("restored Constants - backprop learns constant-weighted mapping from few known samples", () => {
  const creature = creatureFrom(CREATURE);
  const inputs = [
    [-0.6221729575213817, -0.7553897617773555, 0.13402074408170073],
    [0.5652223287089484, -0.08786197216796943, -0.07580976670477835],
    [-0.3625857055962145, -0.31442846346985, -0.4490761153186331],
  ];
  // The original propagated the three samples 100 times, then applied once.
  const records: Sample[] = [];
  for (let loop = 0; loop < 100; loop++) records.push(...inputs.map(sample));
  trainOn(creature, records, {
    iterations: 1,
    learningRate: 0.05,
    maximumWeightAdjustmentScale: 20,
    maximumBiasAdjustmentScale: 20,
  });
  assertAlmostEquals(
    output(creature, inputs[1]),
    makeOutput(inputs[1])[0],
    5,
  );
});

Deno.test("restored Constants - backprop converges over many generations with random training samples", () => {
  const creature = creatureFrom(CREATURE);
  const random = seededRandom(4241);
  const observations: number[][] = [];
  for (let i = 0; i < 100; i++) {
    observations.push([random() * 1.5, random() * 1.5, random() * 1.5]);
  }
  // The original ran 100 updates, each after ten passes over the samples.
  // The original drew a random learning-rate strategy on each attempt and
  // retried until one converged. One run here, so the strategy is pinned:
  // under `decay` the rate shrinks too fast and the output ends about 1.42
  // away, outside the original 1.1 tolerance (`fixed` ends about 0.54 away).
  trainOn(creature, observations.map(sample), {
    iterations: 100,
    learningRateStrategy: "fixed",
  });
  const input = observations[22];
  assertAlmostEquals(output(creature, input), makeOutput(input)[0], 1.1);
});
