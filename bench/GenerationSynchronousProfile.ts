/**
 * Itemise synchronous generation work on a seeded large creature. Timings are
 * indicative on a shared host; run under an external timeout.
 *
 * deno run -A bench/GenerationSynchronousProfile.ts [hidden-neurons]
 */
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Offspring } from "@architecture/Offspring.ts";
import { DeDuplicator } from "@architecture/DeDuplicator.ts";
import { Breed } from "@breed/Breed.ts";
import { BreedingSubPhaseAccumulator } from "@breed/BreedingSubPhaseAccumulator.ts";
import { createCompatibleFatherFromCreatures } from "@breed/Father.ts";
import { FitnessRanking } from "@breed/FitnessRanking.ts";
import { geneticCompatibility } from "@breed/GeneticCompatibility.ts";
import { selectParent } from "@breed/ParentSelection.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Mutation } from "@neat/Mutation.ts";
import { Genus } from "@neat/Genus.ts";
import { Mutator } from "@neat/Mutator.ts";
import { buildLargeCreatureJSON } from "../test/fixtures/LargeCreatureFixture.ts";

async function main(): Promise<void> {
  const hidden = Number(Deno.args[0] ?? 5000);
  if (!Number.isSafeInteger(hidden) || hidden < 10) {
    throw new Error("hidden-neurons must be an integer >= 10");
  }
  function measure<T>(name: string, work: () => T): T {
    console.log(`enter ${name}`);
    const start = performance.now();
    const result = work();
    console.log(`${name}: ${(performance.now() - start).toFixed(2)}ms`);
    return result;
  }

  const config = createNeatConfig({
    seed: 4219,
    populationSize: 4,
    mutationRate: 1,
    mutationAmount: 10,
    feedbackLoop: false,
  });
  const mother = measure(
    "load",
    () =>
      Creature.fromJSON(buildLargeCreatureJSON({
        inputs: 8,
        outputs: 4,
        hidden,
        synapses: hidden * 7,
        seed: 4219,
      })),
  );
  mother.score = 0.5;
  measure("initial repair", () => mother.fix());
  console.log(
    `topology: ${mother.neurons.length} neurons, ${mother.synapses.length} synapses`,
  );
  const father = mother.shallowClone();
  for (const synapse of father.synapses) synapse.weight += 0.1;
  delete father.uuid;
  father.score = 0.4;
  const genus = new Genus();
  measure("registration", () => {
    CreatureUtil.makeUUID(mother);
    CreatureUtil.makeUUID(father);
    genus.addCreature(mother);
    genus.addCreature(father);
  });
  const ranking = new FitnessRanking(genus.population);
  measure("parent selection", () => selectParent(ranking, config));
  measure("genetic distance", () => geneticCompatibility(mother, father));
  const compatible = measure(
    "compatible father",
    () =>
      createCompatibleFatherFromCreatures(
        mother,
        father,
        config.syntheticAlignmentThreshold,
      ),
  );
  measure("serialisation", () => mother.exportJSON());
  const loadedFather = measure(
    "father load",
    () => Creature.fromJSON(compatible),
  );
  const acc = new BreedingSubPhaseAccumulator();
  const child = measure(
    "crossover",
    () =>
      Offspring.breed(mother, loadedFather, {
        forwardOnly: true,
        subPhaseAccumulator: acc,
      }),
  );
  if (!child) throw new Error("The crossover profile must produce a child");
  console.log(acc.toTiming());
  const mutator = new Mutator(config);
  for (const method of Mutation.FFW) {
    const clone = mother.shallowClone();
    measure(
      `operator ${method.name}`,
      () => mutator.mutateCreature(clone, method),
    );
    measure(`repair ${method.name}`, () => mutator.repairAfterMutation(clone));
    delete clone.uuid;
    measure(`hash ${method.name}`, () => CreatureUtil.makeUUID(clone));
    clone.dispose();
  }
  const population = [
    mother,
    father,
    mother.shallowClone(),
    father.shallowClone(),
  ];
  const dedup = new DeDuplicator(new Breed(genus, config), mutator);
  console.log("enter deduplication");
  const start = performance.now();
  await dedup.perform(population);
  console.log(`deduplication: ${(performance.now() - start).toFixed(2)}ms`);
}

if (import.meta.main) await main();
