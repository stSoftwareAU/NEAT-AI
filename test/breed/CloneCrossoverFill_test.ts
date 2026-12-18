// Issue #4310: a population converged on one small network crosses over into
// clones only. `Offspring.breed` drops clones, so the batch used to breed
// nothing and mutation never ran. The batch now fills those slots with copies
// of the mother, which the mutation step then changes.
import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Offspring } from "@architecture/Offspring.ts";
import { ParallelBreeding } from "@breed/ParallelBreeding.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import type { EvolutionWork } from "@neat/EvolutionWork.ts";
import { Genus } from "@neat/Genus.ts";

function oneSynapse(weight: number, bias = 0.5): Creature {
  return Creature.fromJSON({
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 2,
    output: 1,
    neurons: [{
      type: "output",
      uuid: "output-0",
      bias,
      squash: "IDENTITY",
    }],
    synapses: [{ weight, fromUUID: "input-0", toUUID: "output-0" }],
  });
}

function makeGenus(): { genus: Genus; parentUuids: string[] } {
  const genus = new Genus();
  const parentUuids: string[] = [];
  for (const [weight, score] of [[0.25, -0.3], [-0.75, -0.4]]) {
    const c = oneSynapse(weight);
    c.score = score;
    parentUuids.push(CreatureUtil.makeUUID(c));
    genus.addCreature(c);
  }
  return { genus, parentUuids };
}

const config = createNeatConfig({ populationSize: 10, seed: 4310 });

function assertClonesOfParents(
  offspring: Creature[],
  genus: Genus,
  parentUuids: string[],
): void {
  assertEquals(offspring.length, 6);
  for (const child of offspring) {
    assertEquals(child.score, undefined);
    child.validate();
    delete child.uuid;
    assert(
      parentUuids.includes(CreatureUtil.makeUUID(child)),
      "a filled slot must carry a parent's content",
    );
    for (const parent of genus.population) {
      assert(child !== parent, "a filled slot must be a distinct object");
    }
  }
}

function createMockWorker(): WorkerHandler {
  return {
    breed(
      mother: Creature,
      father: Creature,
      geneticCompatibilityThreshold: number,
      forwardOnly: boolean,
    ) {
      try {
        const child = Offspring.breed(mother, father, {
          geneticCompatibilityThreshold,
          forwardOnly,
        });
        if (child) {
          return Promise.resolve({
            taskID: 0,
            breed: { success: true, offspring: child.exportJSON() },
          });
        }
      } catch {
        // Breeding can fail - this is expected
      }
      return Promise.resolve({ taskID: 0, breed: { success: false } });
    },
  } as unknown as WorkerHandler;
}

Deno.test("breedBatch fills a clone-only crossover with mutable parent clones (main thread)", async () => {
  const { genus, parentUuids } = makeGenus();
  const offspring = await new ParallelBreeding(genus, config).breedBatch(6);
  assertClonesOfParents(offspring, genus, parentUuids);
});

Deno.test("breedBatch fills a clone-only crossover with mutable parent clones (workers)", async () => {
  const { genus, parentUuids } = makeGenus();
  const offspring = await new ParallelBreeding(genus, config, [
    createMockWorker(),
  ]).breedBatch(6);
  assertClonesOfParents(offspring, genus, parentUuids);
});

Deno.test("an abandoned batch is not filled", async () => {
  const { genus } = makeGenus();
  let abandoned = false;
  let crossovers = 0;
  const work: EvolutionWork = {
    abandoned: () => abandoned,
    // Abandon only once two pairs have been crossed over into clones, so the
    // fill would have something to fill were it not guarded.
    yield: () => {
      if (crossovers >= 2) abandoned = true;
      return Promise.resolve();
    },
    report: (operation) => {
      if (operation === "crossover") crossovers++;
    },
  };
  const offspring = await new ParallelBreeding(genus, config).breedBatch(
    6,
    undefined,
    work,
  );
  assert(crossovers >= 2, "pairs must be bred before the batch is abandoned");
  assertEquals(offspring, []);
});
