/**
 * Restored from test/propagate/PI.ts, deleted with the TypeScript trainer in
 * 65b1766 (Issue #4241, step 1 of the two-step move). Each test now runs on
 * the Rust trainer through the public `trainDir`: one `propagateUpdate` in the
 * original is one epoch here, and the samples propagated before it are that
 * epoch's records.
 */
import { assert, assertAlmostEquals } from "@std/assert";
import type { CreatureExport } from "../../mod.ts";
import {
  creatureFrom,
  type Sample,
  seededRandom,
  trainOn,
  weightOf,
} from "./_helpers.ts";

const CREATURE: CreatureExport = {
  neurons: [
    { type: "output", squash: "IDENTITY", uuid: "output-0", bias: 0 },
  ],
  synapses: [{ fromUUID: "input-1", toUUID: "output-0", weight: 1 }],
  input: 3,
  output: 1,
};

function sample(input: number[]): Sample {
  return { input, output: [Math.PI * input[1]] };
}

const IN_A = [-1, 1, 0];

function movedTowardsPi(epochs: number, scale: number) {
  const creature = creatureFrom(CREATURE);
  trainOn(creature, [sample(IN_A)], {
    iterations: epochs,
    learningRate: 1,
    maximumWeightAdjustmentScale: scale,
    maximumBiasAdjustmentScale: scale,
  });
  const weight = weightOf(creature, "input-1", "output-0");
  assert(
    Math.abs(Math.PI - weight) < Math.abs(Math.PI - 1),
    `Weight did not move toward π: initial=1, final=${weight}`,
  );
  const out = creature.activate(new Float32Array(IN_A), false)[0];
  assert(Number.isFinite(out), `Output should be finite: ${out}`);
}

Deno.test("restored PI - repeated propagate-update cycles converge to PI*input target", () => {
  movedTowardsPi(10, 2);
});

Deno.test("restored PI - single propagate-update cycle moves output towards PI*input target", () => {
  movedTowardsPi(1, 20);
});

Deno.test("restored PI - converges toward PI*input after 1000 random training samples", () => {
  const creature = creatureFrom(CREATURE);
  const random = seededRandom(1000);
  const records: Sample[] = [];
  for (let i = 0; i < 1_000; i++) {
    records.push(sample([random(), random(), random()]));
  }
  trainOn(creature, records, {
    iterations: 1,
    learningRate: 1,
    maximumWeightAdjustmentScale: 5,
    maximumBiasAdjustmentScale: 5,
  });
  const out = creature.activate(new Float32Array(IN_A), false)[0];
  assertAlmostEquals(out, Math.PI, 0.2);
});
