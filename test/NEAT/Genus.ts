/**
 * Which creatures are of one species, and how well a species does, is tested in
 * `neat-ai/src/species/tests.rs`. This is about the way there and back.
 */
import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertThrows,
} from "@std/assert";
import { Creature } from "@creature";
import type { TrainingEvent } from "@config/TrainingEvent.ts";
import { Mutation } from "@neat/Mutation.ts";
import { Genus } from "@neat/Genus.ts";
import { Species } from "@neat/Species.ts";

/** A creature of `hidden` neurons in a row, which all have the `squash`. */
function creatureOf(uuid: string, hidden: number, squash: string, score = 1) {
  const names = Array.from({ length: hidden }, (_, at) => `hidden-${at}`);
  const row = ["input-0", ...names, "output-0"];
  const creature = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      ...names.map((uuid) => ({
        type: "hidden" as const,
        uuid,
        bias: score / 100,
        squash,
      })),
      { type: "output", uuid: "output-0", bias: 0, squash: "IDENTITY" },
    ],
    synapses: row.slice(1).map((toUUID, at) => ({
      fromUUID: row[at],
      toUUID,
      weight: score / 10,
    })),
  });
  creature.uuid = uuid;
  creature.score = score;
  return creature;
}

Deno.test("Genus - creatures that are built alike share a species", () => {
  const genus = new Genus();
  const [one, like, other] = [
    creatureOf("one", 3, "TANH", 1),
    creatureOf("like", 3, "TANH", 2),
    creatureOf("other", 3, "LOGISTIC"),
  ];
  const species = genus.addCreature(one);
  assertEquals(genus.addCreature(like), species);
  assertEquals(genus.addCreature(one), species, "it is there already");
  const second = genus.addCreature(other);

  assertEquals(species.creatures, [one, like]);
  assertEquals(second.creatures, [other]);
  assertEquals([...genus.speciesMap.values()], [species, second]);
  assertEquals(genus.population, [one, like, other]);
  assertEquals(genus.findSpeciesByCreatureUUID("like"), species);
  assertEquals(Species.calculateKey(like), species.speciesKey);
  assertEquals(Species.calculateKey(other), second.speciesKey);
});

Deno.test("Genus - a creature without a UUID is refused", () => {
  const creature = creatureOf("one", 1, "TANH");
  creature.uuid = undefined;
  assertThrows(() => new Genus().addCreature(creature), Error, "UUID");
});

Deno.test("Genus - the closest species is another one, or none", () => {
  const genus = new Genus();
  const creature = creatureOf("own", 5, "TANH");
  genus.addCreature(creature);
  assertEquals(genus.findClosestMatchingSpecies(creature), null);

  genus.addCreature(creatureOf("far", 9, "LOGISTIC"));
  const near = genus.addCreature(creatureOf("near", 4, "RELU"));
  assertEquals(genus.findClosestMatchingSpecies(creature), near);
});

Deno.test("Genus - every species is measured by the scores of its creatures", () => {
  const genus = new Genus();
  const three = genus.addCreature(creatureOf("best", 2, "TANH", 10));
  genus.addCreature(creatureOf("failed", 2, "TANH", 3)).creatures[1].score =
    -Infinity;
  genus.addCreature(creatureOf("third", 2, "TANH", 2));
  const lone = genus.addCreature(creatureOf("lone", 2, "RELU", -4));
  const unscored = genus.addCreature(creatureOf("unscored", 2, "LOGISTIC"));
  unscored.creatures[0].score = undefined;
  genus.updateSpeciesStatistics();

  const statistics = (size: number, best: number, mean: number) => ({
    size,
    bestRawFitness: best,
    meanRawFitness: mean,
    adjustedFitness: best / size,
  });
  const expected = [
    { speciesKey: three.speciesKey, ...statistics(3, 10, 6) },
    { speciesKey: lone.speciesKey, ...statistics(1, -4, -4) },
    { speciesKey: unscored.speciesKey, ...statistics(1, -Infinity, 0) },
  ];
  expected.sort((a, b) => a.speciesKey < b.speciesKey ? -1 : 1);
  assertEquals(genus.speciesSummary(), expected);
});

Deno.test("Genus - every generation tells how its species do", async () => {
  const events: TrainingEvent[] = [];
  await new Creature(2, 1).evolveDataSet([
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
  ], {
    mutation: Mutation.FFW,
    iterations: 3,
    targetError: 0.001,
    populationSize: 10,
    threads: 1,
    // Training needs a library that the parity gate does without.
    trainPerGen: 0,
    onTrainingEvent: (event) => {
      events.push(event);
    },
  });

  const told = events.filter((event) => event.kind === "species_adjusted");
  assert(told.length > 0, "No generation told of its species");
  for (const { speciesSummary, speciesCount } of told) {
    assertEquals(speciesSummary?.length, speciesCount);
    for (const species of speciesSummary ?? []) {
      assert(species.size >= 1);
      const { adjustedFitness, bestRawFitness, size } = species;
      assertAlmostEquals(adjustedFitness, bestRawFitness / size, 1e-9);
    }
  }
});
