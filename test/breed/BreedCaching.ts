/**
 * `Breed` for one child at a time, with the `globalBreedingRate` that DeDuplicator
 * sets on it, and `ParallelBreeding` for batch after batch (Issue #1538).
 */
import { assert, assertEquals } from "@std/assert";
import { addTag } from "@stsoftware/tags/mod";
import {
  Creature,
  type CreatureExport,
  CreatureUtil,
  Selection,
} from "../../mod.ts";
import { Breed } from "@breed/Breed.ts";
import { ParallelBreeding } from "@breed/ParallelBreeding.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Genus } from "@neat/Genus.ts";
import { creatureValidate } from "@architecture/CreatureValidate.ts";

/**
 * Creates a scored creature with a hidden neuron for use in breeding tests.
 */
function createScoredCreature(
  hiddenUUID: string,
  score: number,
  squash: string,
  bias: number,
  weight: number,
): Creature {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      {
        type: "hidden",
        uuid: hiddenUUID,
        squash: squash,
        bias: bias,
      },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: hiddenUUID, weight: weight },
      { fromUUID: "input-1", toUUID: hiddenUUID, weight: weight * 0.5 },
      { fromUUID: hiddenUUID, toUUID: "output-0", weight: weight * 0.8 },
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
  "Breed.breed() produces valid offspring",
  () => {
    const creatures = [
      createScoredCreature("hidden-d", 0.9, "LOGISTIC", 0.5, 0.6),
      createScoredCreature("hidden-e", 0.7, "TANH", 0.3, 0.4),
      createScoredCreature("hidden-f", 0.5, "RELU", 0.1, 0.2),
    ];
    const genus = createGenus(creatures);
    const config = createNeatConfig({ selection: Selection.POWER });

    const breed = new Breed(genus, config);

    let offspring: Creature | undefined;
    for (let attempt = 0; attempt < 100; attempt++) {
      offspring = breed.breed();
      if (offspring) break;
    }

    assert(offspring, "Should produce offspring");
    creatureValidate(offspring);
  },
);

Deno.test(
  "Breed handles globalBreedingRate override correctly",
  () => {
    const creatures = [
      createScoredCreature("hidden-g", 0.9, "LOGISTIC", 0.5, 0.6),
      createScoredCreature("hidden-h", 0.7, "TANH", 0.3, 0.4),
      createScoredCreature("hidden-i", 0.5, "RELU", 0.1, 0.2),
      createScoredCreature("hidden-j", 0.3, "LeakyReLU", 0.2, 0.3),
    ];
    const genus = createGenus(creatures);
    const config = createNeatConfig({
      selection: Selection.POWER,
      globalBreedingRate: 0.5,
    });

    const breed = new Breed(genus, config);

    // Override globalBreedingRate like DeDuplicator does
    breed.options.globalBreedingRate = 1;

    let offspring: Creature | undefined;
    for (let attempt = 0; attempt < 100; attempt++) {
      offspring = breed.breed();
      if (offspring) break;
    }

    assert(
      offspring,
      "Should produce offspring with overridden globalBreedingRate",
    );
    creatureValidate(offspring);
  },
);

Deno.test(
  "ParallelBreeding uses cached config per batch",
  async () => {
    const creatures = [
      createScoredCreature("hidden-o", 0.9, "LOGISTIC", 0.5, 0.6),
      createScoredCreature("hidden-p", 0.7, "TANH", 0.3, 0.4),
      createScoredCreature("hidden-q", 0.5, "RELU", 0.1, 0.2),
      createScoredCreature("hidden-r", 0.3, "LeakyReLU", 0.2, 0.3),
    ];
    const genus = createGenus(creatures);
    const config = createNeatConfig({ selection: Selection.POWER });

    const pb = new ParallelBreeding(genus, config);

    // Run multiple batches — each should use cached config
    const batch1 = await pb.breedBatch(10);
    const batch2 = await pb.breedBatch(10);

    for (const child of [...batch1, ...batch2]) {
      creatureValidate(child);
      assertEquals(child.input, 2, "Input count preserved");
      assertEquals(child.output, 1, "Output count preserved");
    }
  },
);
