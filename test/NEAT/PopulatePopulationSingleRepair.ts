/**
 * Issue #4281: `Neat.populatePopulation` no longer repeats `fix()` on a seed
 * clone that its mutation batch already repaired. These tests pin the outcomes
 * that skip must preserve: a repaired clone is already fixed, and an unmutated
 * clone (which the batch never repaired) is still fixed and comes out
 * forward-only (Issue #2302). The cost saving is measured in
 * `bench/GenerationStepsLargeCreature.ts`, not here.
 */

import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { Creature } from "../../src/Creature.ts";
import type { NeatOptions } from "../../src/config/NeatOptions.ts";
import { Neat } from "../../src/NEAT/Neat.ts";

const POPULATION_SIZE = 12;

async function populate(
  options: Partial<NeatOptions>,
  seed: Creature,
): Promise<Neat> {
  const dir = await Deno.makeTempDir();
  try {
    const neat = new Neat(3, 2, {
      seed: 4281,
      populationSize: POPULATION_SIZE,
      experimentStore: dir,
      ...options,
    } as NeatOptions, []);
    await neat.populatePopulation(seed);
    return neat;
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

const structure = (c: Creature) => {
  const json = c.exportJSON();
  return JSON.stringify({ neurons: json.neurons, synapses: json.synapses });
};

Deno.test("populatePopulation: a clone repaired by its mutation batch is already fixed (Issue #4281)", async () => {
  const seed = new Creature(3, 2, { layers: [{ count: 6 }] });
  const neat = await populate({ mutationRate: 1, mutationAmount: 2 }, seed);
  const seedStructure = structure(seed);
  let mutated = 0;
  for (const member of neat.population) {
    if (member === seed) continue;
    if (structure(member) !== seedStructure) mutated++;
    const before = JSON.parse(JSON.stringify(member.exportJSON()));
    const copy = member.shallowClone();
    // The Neat options do not set feedbackLoop, so forward-only applies.
    copy.fix({ forwardOnly: true });
    assertEquals(JSON.parse(JSON.stringify(copy.exportJSON())), before);
  }
  assert(mutated >= 1, "at least one clone should differ from the seed");
});

Deno.test("populatePopulation: unmutated clones still go through fix() and come out forward-only (Issue #2302)", async () => {
  const seed = new Creature(3, 2, { layers: [{ count: 6 }] });
  // Positive control: the flag must be set by the repair, not inherited.
  seed.forwardOnly = undefined;
  assertNotEquals(seed.forwardOnly, true);
  const seedStructure = structure(seed);

  // 0.0011 is the minimum accepted rate; with PRNG seed 1 no clone mutates
  // (seed 4281 does not hold: de-duplication replaces a clone with a mutant).
  const neat = await populate({ mutationRate: 0.0011, seed: 1 }, seed);
  let clones = 0;
  for (const member of neat.population) {
    if (member === seed) continue;
    clones++;
    assertEquals(
      structure(member),
      seedStructure,
      "clone should be unmutated",
    );
    assertEquals(member.forwardOnly, true);
  }
  assert(clones >= 1, "expected at least one non-seed member");
});

Deno.test("populatePopulation: a mutated, repaired clone comes out forward-only", async () => {
  const seed = new Creature(3, 2, { layers: [{ count: 6 }] });
  const neat = await populate({ mutationRate: 1 }, seed);
  let clones = 0;
  for (const member of neat.population) {
    if (member === seed) continue;
    clones++;
    assertEquals(member.forwardOnly, true);
  }
  assert(clones >= 1, "expected at least one non-seed member");
});
