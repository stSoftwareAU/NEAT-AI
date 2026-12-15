/**
 * Restored from test/propagate/STEP.ts, deleted with the TypeScript trainer
 * in 65b1766 (Issue #4241, step 1 of the two-step move). It now runs on the
 * Rust trainer through the public `trainDir`: the original's single
 * `propagateUpdate` after 100 passes over 1,000 samples is one epoch over
 * those 100,000 records here. The original drew new random inputs each run;
 * these are seeded.
 */
import { assertAlmostEquals, fail } from "@std/assert";
import type { CreatureExport } from "../../mod.ts";
import {
  biasOf,
  creatureFrom,
  type Sample,
  seededRandom,
  trainOn,
} from "./_helpers.ts";

const CREATURE: CreatureExport = {
  neurons: [
    { type: "hidden", uuid: "step-1", squash: "STEP", bias: 0.5 },
    { type: "hidden", uuid: "tanh-1", squash: "TANH", bias: 0 },
    { type: "output", squash: "IDENTITY", uuid: "output-0", bias: 0 },
  ],
  synapses: [
    { fromUUID: "input-0", toUUID: "step-1", weight: 1 },
    { fromUUID: "input-0", toUUID: "tanh-1", weight: 1 },
    { fromUUID: "step-1", toUUID: "output-0", weight: 1 },
    { fromUUID: "tanh-1", toUUID: "output-0", weight: 1 },
  ],
  input: 1,
  output: 1,
};

Deno.test("restored STEP - backprop adjusts TANH neuron bias while STEP neuron remains stable", () => {
  // Record the outputs of the original creature, then move the TANH bias and
  // train back towards those outputs.
  const reference = creatureFrom(CREATURE);
  const random = seededRandom(1000);
  const samples: Sample[] = [];
  for (let i = 0; i < 1000; i++) {
    const input = [random()];
    samples.push({
      input,
      output: [...reference.activate(new Float32Array(input), false)],
    });
  }
  const creature = creatureFrom({
    ...CREATURE,
    neurons: CREATURE.neurons.map((n) =>
      n.uuid === "tanh-1" ? { ...n, bias: 0.5 } : n
    ),
  });
  const records: Sample[] = [];
  for (let loop = 0; loop < 100; loop++) records.push(...samples);

  trainOn(creature, records, { iterations: 1, learningRate: 1 });

  assertAlmostEquals(biasOf(creature, "step-1"), 1, 0.7);
  const tanh = biasOf(creature, "tanh-1");
  if (tanh < -0.2 || tanh >= 0.8) fail(`tanh-1 bias ${tanh} not in range`);
});
