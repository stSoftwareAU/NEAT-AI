/**
 * Tests for the shared parent selection utility.
 * Issue #1392: DRY - Extract duplicated selectParent/getDad logic
 * from Breed.ts and ParallelBreeding.ts into shared functions.
 */
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { addTag } from "@stsoftware/tags/mod";
import {
  Creature,
  type CreatureExport,
  CreatureUtil,
  Selection,
} from "../../mod.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Genus } from "@neat/Genus.ts";
import { findFather, selectParent } from "@breed/ParentSelection.ts";
import { FitnessRanking } from "@breed/FitnessRanking.ts";
import { Offspring } from "@architecture/Offspring.ts";
import { createCompatibleFatherFromCreatures } from "@breed/Father.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

function createScoredCreature(score: number): Creature {
  const hiddenUUID = crypto.randomUUID();
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      {
        type: "hidden",
        uuid: hiddenUUID,
        squash: "LOGISTIC",
        bias: 0.1,
      },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: hiddenUUID, weight: 0.5 },
      { fromUUID: hiddenUUID, toUUID: "output-0", weight: 0.8 },
    ],
  };
  const creature = Creature.fromJSON(json);
  CreatureUtil.makeUUID(creature);
  creature.score = score;
  addTag(creature, "score", score.toString());
  return creature;
}

function createGenus(creatures: Creature[]): Genus {
  const genus = new Genus();
  for (const creature of creatures) {
    genus.addCreature(creature);
  }
  return genus;
}

Deno.test(
  "selectParent - returns a creature from the ranking with POWER selection",
  () => {
    const creatures = [
      createScoredCreature(0.9),
      createScoredCreature(0.7),
      createScoredCreature(0.5),
    ];

    const ranking = new FitnessRanking(creatures);
    const config = createNeatConfig({ selection: Selection.POWER });

    const parent = selectParent(ranking, config);
    assert(parent, "Should select a parent");
    assert(
      creatures.some((c) => c.uuid === parent.uuid),
      "Selected parent should be from the population",
    );
  },
);

Deno.test(
  "selectParent - returns a creature with FITNESS_PROPORTIONATE selection",
  () => {
    const creatures = [
      createScoredCreature(0.9),
      createScoredCreature(0.7),
      createScoredCreature(0.5),
    ];

    const ranking = new FitnessRanking(creatures);
    const config = createNeatConfig({
      selection: Selection.FITNESS_PROPORTIONATE,
    });

    const parent = selectParent(ranking, config);
    assert(parent, "Should select a parent");
  },
);

Deno.test(
  "selectParent - returns a creature with TOURNAMENT selection",
  () => {
    const creatures = [
      createScoredCreature(0.9),
      createScoredCreature(0.7),
      createScoredCreature(0.5),
      createScoredCreature(0.3),
      createScoredCreature(0.1),
    ];

    const ranking = new FitnessRanking(creatures);
    const config = createNeatConfig({ selection: Selection.TOURNAMENT });

    const parent = selectParent(ranking, config);
    assert(parent, "Should select a parent");
  },
);

Deno.test("findFather - returns a compatible father from the genus", () => {
  const creatures = [
    createScoredCreature(0.9),
    createScoredCreature(0.7),
    createScoredCreature(0.5),
  ];

  const config = createNeatConfig({ selection: Selection.POWER });
  const genus = createGenus(creatures);
  const mum = creatures[0];

  const dad = findFather(mum, genus, config);
  // With only 3 creatures, we should find a father
  // (unless random selection picks the mother's UUID, but that's filtered out)
  if (dad) {
    assertNotEquals(
      dad.uuid,
      mum.uuid,
      "Father should not be the same creature as the mother",
    );
  }
});

Deno.test("findFather - returns undefined when no fathers available", () => {
  // Create a population with only one creature
  const creatures = [createScoredCreature(0.9)];

  const config = createNeatConfig({ selection: Selection.POWER });
  const genus = createGenus(creatures);
  const mum = creatures[0];

  const dad = findFather(mum, genus, config);
  assertEquals(
    dad,
    undefined,
    "Should return undefined when no fathers available",
  );
});

function inheritanceParent(bias: number, weight: number): Creature {
  return Creature.fromJSON({
    semanticVersion: "4.0.0",
    input: 1,
    output: 2,
    neurons: [
      { type: "hidden", uuid: "shared-hidden", squash: "TANH", bias },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "shared-hidden", weight },
      { fromUUID: "shared-hidden", toUUID: "output-0", weight },
      { fromUUID: "shared-hidden", toUUID: "output-1", weight },
    ],
  });
}

Deno.test("findFather - offspring inherit the father's frozen values and flags", () => {
  const previousRng = getRandomNumberGenerator();
  setRandomNumberGenerator(createSeededRng(4514));
  try {
    const mother = inheritanceParent(-0.2, -0.4);
    const father = inheritanceParent(0.3, 0.7);
    father.neurons[1].frozen = true;
    father.synapses[1].frozen = true;
    for (const parent of [mother, father]) {
      CreatureUtil.makeUUID(parent);
      parent.score = 1;
    }
    const genus = createGenus([mother, father]);
    const config = createNeatConfig({ globalBreedingRate: 1 });
    let children = 0;
    for (let run = 0; run < 40; run++) {
      const selectedFather = findFather(mother, genus, config);
      assert(selectedFather, "the only eligible father is selected");
      const child = Offspring.breed(mother, selectedFather);
      if (!child) continue;
      children++;
      const json = child.exportJSON();
      const hidden = json.neurons.find((n) => n.uuid === "shared-hidden");
      assertEquals(hidden?.bias, 0.3);
      assertEquals(hidden?.frozen, true);
      const synapse = json.synapses.find((s) =>
        s.fromUUID === "shared-hidden" && s.toUUID === "output-0"
      );
      assertEquals(synapse?.weight, 0.7);
      assertEquals(synapse?.frozen, true);
      assertEquals(
        json.neurons.find((n) => n.uuid === "output-0")?.frozen,
        undefined,
      );
    }
    assert(children > 0, "compatible mixed children are produced");
  } finally {
    setRandomNumberGenerator(previousRng);
  }
});

Deno.test("compatible father - unfrozen export retains its shape and values", () => {
  const mother = inheritanceParent(-0.2, -0.4);
  const father = inheritanceParent(0.3, 0.7);
  const compatible = createCompatibleFatherFromCreatures(mother, father);
  // As JSON, which leaves out a field that is not set.
  assertEquals(JSON.parse(JSON.stringify(compatible)), {
    semanticVersion: "4.0.0",
    input: 1,
    output: 2,
    neurons: [
      { type: "hidden", uuid: "shared-hidden", squash: "TANH", bias: 0.3 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0.3 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: 0.3 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "shared-hidden", weight: 0.7 },
      { fromUUID: "shared-hidden", toUUID: "output-0", weight: 0.7 },
      { fromUUID: "shared-hidden", toUUID: "output-1", weight: 0.7 },
    ],
  });
});
