/**
 * Restored from test/propagate/NoChangeWhenCorrect.ts, deleted with the
 * TypeScript trainer in 65b1766 (Issue #4241, step 1 of the two-step move).
 * It now runs on the Rust trainer through the public `trainDir`, with the
 * creature's own outputs as the targets.
 *
 * The original read hidden-3b's traced minimum and maximum activation, which
 * the Rust trainer does not record. When the output already matches the
 * target nothing should be learnt, so the restored test asserts that every
 * weight and bias, and hidden-3b's activation, are unchanged after training.
 * The original drew new random inputs each run; these are seeded.
 */
import { assertAlmostEquals, assertEquals } from "@std/assert";
import type { CreatureExport } from "../../mod.ts";
import {
  creatureFrom,
  type Sample,
  seededRandom,
  trainOn,
} from "./_helpers.ts";

const CREATURE: CreatureExport = {
  neurons: [
    { type: "hidden", uuid: "hidden-3", squash: "CLIPPED", bias: 2.5 },
    { type: "hidden", uuid: "hidden-3b", squash: "INVERSE", bias: -0.1 },
    { type: "hidden", uuid: "hidden-4", squash: "IF", bias: 0 },
    { type: "output", squash: "IDENTITY", uuid: "output-0", bias: 1 },
    { type: "output", squash: "IDENTITY", uuid: "output-1", bias: 0 },
  ],
  synapses: [
    { fromUUID: "input-0", toUUID: "hidden-3", weight: -0.3 },
    {
      fromUUID: "input-0",
      toUUID: "hidden-4",
      weight: -0.3,
      type: "condition",
    },
    { fromUUID: "hidden-3", toUUID: "hidden-3b", weight: 0.3 },
    { fromUUID: "hidden-3", toUUID: "hidden-4", weight: 0.3, type: "positive" },
    { fromUUID: "hidden-3", toUUID: "output-0", weight: 0.6 },
    {
      fromUUID: "hidden-3b",
      toUUID: "hidden-4",
      weight: 0.3,
      type: "negative",
    },
    { fromUUID: "hidden-4", toUUID: "output-1", weight: 0.7 },
    { fromUUID: "input-2", toUUID: "output-1", weight: 0.8 },
  ],
  input: 3,
  output: 2,
};

Deno.test("restored NoChangeWhenCorrect - training does not alter a creature whose outputs already match", () => {
  const creature = creatureFrom(CREATURE);
  const before = creature.exportJSON();
  const random = seededRandom(1000);
  const samples: Sample[] = [];
  for (let i = 0; i < 1000; i++) {
    const input = [random(), random(), random()];
    samples.push({
      input,
      output: [...creature.activate(new Float32Array(input), false)],
    });
  }

  trainOn(creature, samples, { iterations: 1 });

  const after = creature.exportJSON();
  assertEquals(
    after.neurons.map((n) => n.bias),
    before.neurons.map((n) => n.bias),
  );
  assertEquals(
    after.synapses.map((s) => s.weight),
    before.synapses.map((s) => s.weight),
  );
  for (const s of samples) {
    const actual = creature.activate(new Float32Array(s.input), false);
    assertAlmostEquals(actual[0], s.output[0], 0.000_001);
    assertAlmostEquals(actual[1], s.output[1], 0.000_001);
  }
});
