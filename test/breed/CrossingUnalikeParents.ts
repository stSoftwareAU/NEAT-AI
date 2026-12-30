/**
 * Ordinary breeding crosses two parents that share almost no neurons as two
 * species, as `interSpeciesCrossoverThreshold` says (Issue #4607).
 *
 * Such a child is often the mother with a few of the father's neurons planted
 * in her, and only then does a neuron have the tag looked for here.
 */
import { assert, assertEquals } from "@std/assert";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { ParallelBreeding } from "@breed/ParallelBreeding.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Creature } from "@creature";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { Genus } from "@neat/Genus.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

/** Two creatures that share no hidden neuron. */
function unalikeParents(): Genus {
  const genus = new Genus();
  for (const [count, score] of [[6, -0.1], [5, -0.2]]) {
    const creature = new Creature(3, 2, { layers: [{ count }, { count }] });
    creature.score = score;
    CreatureUtil.makeUUID(creature);
    genus.addCreature(creature);
  }
  return genus;
}

/** How many of 40 children have neurons planted in them. */
async function plantedIn(
  options: { interSpeciesCrossoverThreshold?: number },
  workers?: WorkerHandler[],
): Promise<number> {
  const original = getRandomNumberGenerator();
  setRandomNumberGenerator(createSeededRng(4607));
  try {
    const breeding = new ParallelBreeding(
      unalikeParents(),
      // The father is not matched to the mother by place first, which would
      // give the two something in common.
      createNeatConfig({ ...options, syntheticAlignmentThreshold: 0 }),
      workers,
    );
    const children = await breeding.breedBatch(40);
    assertEquals(children.length, 40);
    return children.filter((child) =>
      child.exportJSON().neurons.some((neuron) =>
        neuron.tags?.some((tag) =>
          tag.name === "approach" && tag.value === "transplant"
        )
      )
    ).length;
  } finally {
    setRandomNumberGenerator(original);
  }
}

for (const where of ["on the main thread", "in a worker"]) {
  Deno.test(`breeding crosses unalike parents as two species, ${where}`, async () => {
    const dir = await Deno.makeTempDir();
    const workers = where === "in a worker"
      ? [new WorkerHandler(dir, "MSE", false)]
      : undefined;
    try {
      await Promise.all(workers?.map((one) => one.waitUntilReady()) ?? []);
      const planted = await plantedIn({}, workers);
      assert(planted > 5, `only ${planted} of 40 children`);
      const off = { interSpeciesCrossoverThreshold: 0 };
      assertEquals(await plantedIn(off, workers), 0, "0 switches it off");
    } finally {
      workers?.forEach((worker) => worker.terminate());
      await Deno.remove(dir, { recursive: true });
    }
  });
}
