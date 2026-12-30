import {
  assert,
  assertEquals,
  assertNotEquals,
  assertStrictEquals,
} from "@std/assert";
import { Offspring } from "@architecture/Offspring.ts";
import { Creature } from "@creature";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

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
  Deno.test(`worker breeding repeats seeded concurrent requests (${direct ? "direct" : "isolated"})`, async () => {
    const original = getRandomNumberGenerator();
    const dir = await Deno.makeTempDir();
    const mother = parent(0.1);
    const father = parent(-0.2);
    async function run(seed: number) {
      const workers = [
        new WorkerHandler(dir, "MSE", direct),
        new WorkerHandler(dir, "MSE", direct),
      ];
      try {
        await Promise.all(workers.map((worker) => worker.waitUntilReady()));
        const rng = createSeededRng(seed);
        setRandomNumberGenerator(rng);
        const responses = await Promise.all(
          workers.map((worker) =>
            worker.breed(mother, father, {
              geneticCompatibilityThreshold: 0,
              interSpeciesCrossoverThreshold: 0,
              forwardOnly: true,
            })
          ),
        );
        assertStrictEquals(
          getRandomNumberGenerator(),
          rng,
          "restore caller RNG",
        );
        const next = rng.random();
        const children = responses.map((response) => response.breed?.offspring);
        // A crossover may legitimately be refused when it reproduces a parent.
        assert(children.some((child) => child !== undefined));
        return { children, next };
      } finally {
        workers.forEach((worker) => worker.terminate());
      }
    }
    try {
      const first = await run(3396);
      assertEquals(await run(3396), first);
      assertNotEquals((await run(3397)).children, first.children);
      const expected = createSeededRng(3396);
      expected.randomInt(1, 0xFFFF_FFFF);
      expected.randomInt(1, 0xFFFF_FFFF);
      assertEquals(
        first.next,
        expected.random(),
        "only request seeds consume caller RNG",
      );
    } finally {
      setRandomNumberGenerator(original);
      mother.dispose();
      father.dispose();
      await Deno.remove(dir, { recursive: true });
    }
  });
}

Deno.test("a worker and the main thread make the same child", async () => {
  const original = getRandomNumberGenerator();
  const dir = await Deno.makeTempDir();
  const mother = new Creature(3, 2, { layers: [{ count: 6 }] });
  const father = new Creature(3, 2, { layers: [{ count: 5 }] });
  const worker = new WorkerHandler(dir, "MSE", false);
  // The parents share no neuron, so they are crossed as two species.
  const options = {
    geneticCompatibilityThreshold: 0.3,
    interSpeciesCrossoverThreshold: 0.1,
    forwardOnly: true,
  };
  try {
    await worker.waitUntilReady();
    const answers = await Promise.all(
      Array.from({ length: 20 }, async (_, seed) => {
        setRandomNumberGenerator(createSeededRng(seed));
        const answer = worker.breed(mother, father, options);
        // The seed that `breed` drew for the worker.
        const drawn = createSeededRng(seed).randomInt(1, 0xFFFF_FFFF);
        setRandomNumberGenerator(createSeededRng(drawn));
        const here = Offspring.breed(mother, father, options);
        return [(await answer).breed?.offspring, here?.exportJSON()];
      }),
    );
    for (const [there, here] of answers) assertEquals(there, here);
    const children = new Set(answers.map(([child]) => JSON.stringify(child)));
    assert(children.size > 10, `only ${children.size} different answers`);
  } finally {
    setRandomNumberGenerator(original);
    worker.terminate();
    mother.dispose();
    father.dispose();
    await Deno.remove(dir, { recursive: true });
  }
});
