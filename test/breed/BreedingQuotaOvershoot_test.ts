// Issue #4202: no quota map may make a batch breed more than requested. The
// quotas themselves are tested in `neat-ai/src/species/tests.rs`.
import { assert, assertEquals } from "@std/assert";
import { addTag } from "@stsoftware/tags/mod";
import { Creature, type CreatureExport, CreatureUtil } from "../../mod.ts";
import { createNeatConfig } from "../../src/config/NeatConfig.ts";
import { ParallelBreeding } from "../../src/breed/ParallelBreeding.ts";
import { Genus } from "../../src/NEAT/Genus.ts";
import { Selection } from "../../src/methods/Selection.ts";

/**
 * A chain creature with `hiddenCount` hidden neurons. Neuron UUIDs are shared;
 * every bias and weight varies by `variant`, so a crossover child is rarely a
 * clone of a parent (clones are dropped by `Offspring.breed`).
 */
function makeCreature(
  score: number,
  hiddenCount: number,
  variant: number,
): Creature {
  const neurons: CreatureExport["neurons"] = [];
  const synapses: CreatureExport["synapses"] = [];
  let lastUuid = "input-0";
  for (let i = 0; i < hiddenCount; i++) {
    // Shared neuron UUIDs keep the creatures genetically compatible.
    const uuid = `hidden-${i}`;
    neurons.push({
      type: "hidden",
      uuid,
      squash: "LOGISTIC",
      bias: 0.05 * (i + 1) + 0.03 * variant,
    });
    synapses.push({
      fromUUID: lastUuid,
      toUUID: uuid,
      weight: 0.5 + 0.1 * variant + 0.01 * i,
    });
    lastUuid = uuid;
  }
  neurons.push({
    type: "output",
    uuid: "output-0",
    squash: "IDENTITY",
    bias: 0.1 * variant,
  });
  synapses.push({
    fromUUID: lastUuid,
    toUUID: "output-0",
    weight: 0.7 + 0.05 * variant,
  });
  const creature = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons,
    synapses,
  });
  CreatureUtil.makeUUID(creature);
  creature.score = score;
  addTag(creature, "score", score.toString());
  return creature;
}

/** Three species (distinct hidden-count buckets), two creatures each. */
function buildGenus(scores: readonly number[]): Genus {
  const genus = new Genus();
  [1, 11, 21].forEach((hiddenCount, index) => {
    for (let copy = 0; copy < 2; copy++) {
      genus.addCreature(makeCreature(scores[index], hiddenCount, copy));
    }
  });
  genus.updateSpeciesStatistics();
  return genus;
}

function sortedSpecies(genus: Genus) {
  return [...genus.speciesMap.values()].sort((a, b) =>
    a.speciesKey.localeCompare(b.speciesKey)
  );
}

Deno.test("breedBatch: an inflated quota map never breeds more than the count", async () => {
  const genus = buildGenus([0.44, 0.44, -0.87]);
  const keys = sortedSpecies(genus).map((s) => s.speciesKey);
  // Seeded so the breeding draws, and therefore the offspring counts, repeat.
  const config = createNeatConfig({ selection: Selection.POWER, seed: 4202 });
  const breeding = new ParallelBreeding(genus, config);

  const valid = new Map<string, number>([[keys[0], 3], [keys[1], 2], [
    keys[2],
    1,
  ]]);
  const control = await breeding.breedBatch(6, valid);
  assert(control.length > 0, "valid quotas must breed some offspring");
  assert(control.length <= 6);

  const inflated = new Map<string, number>([[keys[0], 133], [keys[1], 133], [
    keys[2],
    1,
  ]]);
  const offspring = await breeding.breedBatch(6, inflated);
  assert(offspring.length > 0, "inflated quotas must still breed offspring");
  assert(
    offspring.length <= 6,
    `bred ${offspring.length} offspring for a request of 6`,
  );
});
