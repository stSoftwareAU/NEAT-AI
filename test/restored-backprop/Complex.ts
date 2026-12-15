/**
 * Restored from test/propagate/Complex.ts, deleted with the TypeScript
 * trainer in 65b1766 (Issue #4241, step 1 of the two-step move). It now runs
 * on the Rust trainer through the public `trainDir`: the original's single
 * `propagateUpdate` after 100 samples is one epoch here. The original drew
 * new random inputs each run; these are seeded.
 */
import { assertAlmostEquals } from "@std/assert";
import type { CreatureExport } from "../../mod.ts";
import {
  creatureFrom,
  type Sample,
  seededRandom,
  trainOn,
} from "./_helpers.ts";

function makeCreature() {
  let txt = Deno.readTextFileSync("test/data/traced.json");
  for (const name of ["MEANz", "HYPOTz", "MINIMUMa", "IFz"]) {
    txt = txt.replaceAll(`"${name}"`, '"IDENTITY"');
  }
  return creatureFrom(JSON.parse(txt) as CreatureExport);
}

Deno.test("restored Complex - backprop preserves outputs within tolerance on complex multi-hidden-layer network", () => {
  const creature = makeCreature();
  const random = seededRandom(100);
  const samples: Sample[] = [];
  for (let i = 0; i < 100; i++) {
    const input = Array.from({ length: creature.input }, () => random() * 2);
    samples.push({
      input,
      output: [...creature.activate(new Float32Array(input), false)],
    });
  }

  trainOn(creature, samples, { iterations: 1 });

  for (let i = 0; i < samples.length; i++) {
    const actual = creature.activate(
      new Float32Array(samples[i].input),
      false,
    );
    const expected = samples[i].output;
    for (let y = 0; y < expected.length; y++) {
      if (Math.abs(actual[y] - expected[y]) > 0.3) {
        assertAlmostEquals(
          actual[y],
          expected[y],
          2,
          `${i}:${y} ${actual[y].toFixed(3)}, ${expected[y].toFixed(3)}`,
        );
      }
    }
  }
});
