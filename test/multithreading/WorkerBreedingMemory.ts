/**
 * A child bred in a worker remembers its mother, as one bred here does. Her score
 * is no part of her JSON, so it has to go to the worker on its own (Issue #4490).
 */
import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";

function parent(weight: number): Creature {
  return Creature.fromJSON({
    input: 4,
    output: 4,
    neurons: Array.from({ length: 4 }, (_, i) => ({
      type: "output" as const,
      uuid: `output-${i}`,
      squash: "TANH",
      bias: weight * (i + 1),
    })),
    synapses: Array.from({ length: 16 }, (_, i) => ({
      fromUUID: `input-${Math.floor(i / 4)}`,
      toUUID: `output-${i % 4}`,
      weight: weight * (i + 1),
    })),
  });
}

for (const direct of [false, true]) {
  Deno.test(`worker breeding: the child remembers its mother (${direct ? "direct" : "isolated"})`, async () => {
    const dir = await Deno.makeTempDir();
    const mother = parent(0.1);
    mother.score = -0.25;
    const father = parent(-0.2);
    const worker = new WorkerHandler(dir, "MSE", direct);
    try {
      await worker.waitUntilReady();
      const answers = await Promise.all(
        Array.from({ length: 10 }, () =>
          worker.breed(mother, father, {
            geneticCompatibilityThreshold: 0,
            interSpeciesCrossoverThreshold: 0,
            forwardOnly: true,
          })),
      );
      const children = answers.flatMap(({ breed }) => breed?.offspring ?? []);
      // A crossover may be refused when it reproduces a parent.
      assert(children.length > 0, "no child in ten attempts");
      for (const { memetic } of children) assertEquals(memetic?.score, -0.25);
    } finally {
      worker.terminate();
      mother.dispose();
      father.dispose();
      await Deno.remove(dir, { recursive: true });
    }
  });
}
