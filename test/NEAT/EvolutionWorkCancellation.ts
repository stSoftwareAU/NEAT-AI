import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { DeDuplicator } from "@architecture/DeDuplicator.ts";
import { Breed } from "@breed/Breed.ts";
import { ParallelBreeding } from "@breed/ParallelBreeding.ts";
import { createNeatConfig, type NeatConfig } from "@config/NeatConfig.ts";
import type { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import type { EvolutionWork } from "@neat/EvolutionWork.ts";
import { Genus } from "@neat/Genus.ts";
import { Mutation } from "@neat/Mutation.ts";
import { Mutator } from "@neat/Mutator.ts";
import {
  createSeededRng,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

function parents(): Genus {
  const genus = new Genus();
  for (let i = 0; i < 3; i++) {
    const creature = Creature.fromJSON({
      input: 1,
      output: 1,
      semanticVersion: "4.2.0",
      forwardOnly: true,
      neurons: [{
        type: "output",
        uuid: "output-0",
        bias: i * 0.1,
        squash: "TANH",
      }],
      synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 0.5 + i }],
    });
    CreatureUtil.makeUUID(creature);
    creature.score = 0.9 - i * 0.1;
    genus.addCreature(creature);
  }
  return genus;
}

Deno.test("mutation cancellation stops at the next step", async () => {
  const config = createNeatConfig({
    seed: 4219,
    mutationRate: 1,
    mutationAmount: 20,
    mutation: [Mutation.MOD_BIAS],
  });
  // The last creature goes first.
  for (const turns of [0, 1]) {
    const [waiting, creature] = parents().population.map((c) =>
      c.shallowClone()
    );
    const before = [waiting, creature].map((c) => c.exportJSON());
    let steps = 0;
    const work: EvolutionWork = {
      abandoned: () => steps > turns,
      yield: () => {
        steps++;
        return Promise.resolve();
      },
      report: () => {},
    };
    // deno-lint-ignore no-await-in-loop
    const complete = await new Mutator(config).mutateAsync(
      [waiting, creature],
      work,
    );
    assertEquals(complete, false);
    assertEquals(waiting.exportJSON(), before[0], "its turn never came");
    if (turns === 0) {
      assertEquals(creature.exportJSON(), before[1]);
    } else {
      assertNotEquals(creature.exportJSON(), before[1]);
    }
    assertEquals(creature.semanticVersion, "4.2.0");
  }
});

/** A mutator whose changes chance may take back. */
function roundOfChance(config: NeatConfig): Mutator {
  const mutator = new Mutator(config);
  mutator.round = { byChance: true };
  return mutator;
}

Deno.test("cooperative mutation preserves synchronous batch and MCMC results", async () => {
  for (const mcmcEnabled of [false, true]) {
    const config = createNeatConfig({
      seed: 4219,
      mutationRate: 1,
      mutationAmount: 5,
      mutation: [Mutation.MOD_WEIGHT, Mutation.MOD_BIAS],
      mcmc: { enabled: mcmcEnabled },
    });
    const original = parents().population[0];
    const sync = original.shallowClone();
    const cooperative = original.shallowClone();
    setRandomNumberGenerator(createSeededRng(4219));
    roundOfChance(config).mutate([sync]);
    setRandomNumberGenerator(createSeededRng(4219));
    // deno-lint-ignore no-await-in-loop
    const complete = await roundOfChance(config).mutateAsync(
      [cooperative],
      {
        abandoned: () => false,
        report: () => {},
        yield: () => Promise.resolve(),
      },
    );
    assertEquals(complete, true);
    assertEquals(cooperative.exportJSON(), sync.exportJSON());
    assertEquals(cooperative.semanticVersion, "4.2.0");
    cooperative.validate();
  }
});

Deno.test("breeding cancels before dispatch and leaves its parents intact", async () => {
  const config = createNeatConfig({ seed: 4219 });
  const genus = parents();
  const before = genus.population.map((c) => c.exportJSON());
  let abandoned = false;
  const result = await new ParallelBreeding(genus, config).breedBatch(
    20,
    undefined,
    {
      abandoned: () => abandoned,
      report: () => {},
      yield: () => {
        abandoned = true;
        return Promise.resolve();
      },
    },
  );
  assertEquals(result, []);
  assertEquals(genus.population.map((c) => c.exportJSON()), before);
});

Deno.test("a late breeding reply cannot publish offspring or read disposed parents", async () => {
  const config = createNeatConfig({ seed: 4219 });
  const genus = parents();
  const wireChild = genus.population[2].exportJSON();
  let abandoned = false;
  const operations: string[] = [];
  const lateOperations: string[] = [];
  let resolveReply!: (value: unknown) => void;
  let dispatched!: () => void;
  const dispatch = new Promise<void>((resolve) => dispatched = resolve);
  const worker = {
    isHealthy: () => true,
    breed: () => {
      dispatched();
      return new Promise((resolve) => resolveReply = resolve);
    },
  } as unknown as WorkerHandler;
  const breeding = new ParallelBreeding(genus, config, [worker]).breedBatch(
    20,
    undefined,
    {
      abandoned: () => abandoned,
      report: (operation) => {
        operations.push(operation);
        if (abandoned) lateOperations.push(operation);
      },
      yield: () => Promise.resolve(),
    },
  );
  await dispatch;
  assert(
    operations.includes("breeding-serialisation"),
    "the request must be admitted before cancellation",
  );
  abandoned = true;
  for (const parent of genus.population) parent.dispose();
  resolveReply({ breed: { success: true, offspring: wireChild } });
  assertEquals(await breeding, []);
  assertEquals(
    lateOperations,
    [],
    "an abandoned reply must not start offspring loading",
  );
  assertEquals(genus.population.map((c) => c.neurons.length), [0, 0, 0]);
});

Deno.test("breeding publishes await-breeding-reply while a worker's reply is pending (Issue #4281)", async () => {
  const config = createNeatConfig({ seed: 4281 });
  const genus = parents();
  const recorded: { operation: string; progress?: string }[] = [];
  let resolveReply!: (value: unknown) => void;
  let dispatched!: () => void;
  const dispatch = new Promise<void>((resolve) => dispatched = resolve);
  const worker = {
    isHealthy: () => true,
    breed: () => {
      dispatched();
      return new Promise((resolve) => resolveReply = resolve);
    },
  } as unknown as WorkerHandler;
  const breeding = new ParallelBreeding(genus, config, [worker]).breedBatch(
    1,
    undefined,
    {
      abandoned: () => false,
      report: (operation, _creature, progress) => {
        recorded.push({ operation, progress });
      },
      yield: () => Promise.resolve(),
    },
  );
  await dispatch;
  const serialisation = recorded.findIndex((r) =>
    r.operation === "breeding-serialisation"
  );
  assert(serialisation >= 0, "the request must have been admitted");
  assertEquals(recorded[recorded.length - 1], {
    operation: "await-breeding-reply",
    progress: "1",
  });
  assert(serialisation < recorded.length - 1);

  resolveReply({
    breed: { success: true, offspring: genus.population[2].exportJSON() },
  });
  const offspring = await breeding;
  assertEquals(offspring.length, 1);
  assertEquals(
    recorded[recorded.length - 1].operation,
    "await-breeding-reply",
    "a finished queue republishes the wait, not parent-selection",
  );
});

Deno.test("deduplication discards a replacement when its experiment lookup completes after cancellation", async () => {
  const config = createNeatConfig({
    seed: 4219,
    populationSize: 4,
    elitism: 1,
    mutationRate: 1,
  });
  const genus = parents();
  const population = [
    genus.population[0],
    genus.population[1],
    genus.population[0].shallowClone(),
  ];
  const before = population.map((c) => c.exportJSON());
  let abandoned = false;
  let lookupReached = false;
  class CancellingLookup extends DeDuplicator {
    override previousExperiment(_key: string): Promise<boolean> {
      lookupReached = true;
      abandoned = true;
      return Promise.resolve(false);
    }
  }
  const dedup = new CancellingLookup(
    new Breed(genus, config),
    new Mutator(config),
  );
  await dedup.perform(population, {
    abandoned: () => abandoned,
    report: () => {},
    yield: () => Promise.resolve(),
  });
  assertEquals(abandoned, true);
  assertEquals(lookupReached, true);
  assertEquals(population.map((c) => c.exportJSON()), before);
});

Deno.test("each worker receives its first breed request before the caller's next task", () => {
  const config = createNeatConfig({ seed: 4219 });
  const genus = parents();
  const requests: number[] = [];
  let abandoned = false;
  const workers = [0, 1].map((index) =>
    ({
      isHealthy: () => true,
      breed: () => {
        requests.push(index);
        return Promise.resolve({ breed: { success: false } });
      },
    }) as unknown as WorkerHandler
  );
  const breeding = new ParallelBreeding(genus, config, workers).breedBatch(
    2,
    undefined,
    {
      abandoned: () => abandoned,
      report: () => {},
      // A timer turn that never arrives: later pulls stay parked here.
      yield: () => new Promise<void>(() => {}),
    },
  );
  // No await has happened since the call: the main thread's result processing
  // would still be running, yet both workers already hold a request.
  assertEquals(requests.sort(), [0, 1]);
  abandoned = true;
  void breeding;
});
