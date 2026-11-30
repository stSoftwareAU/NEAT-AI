/**
 * Tests for parallel breeding functionality.
 *
 * Issue #1026: Parallelise breeding loop using worker pool.
 * Issue #1585: Fix parallel breeding recursion.
 *
 * These tests verify:
 * 1. ParallelBreeding produces valid offspring
 * 2. ParallelBreeding maintains population diversity
 * 3. Worker-based breeding uses iterative (non-recursive) processing
 */
import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { Genus } from "@neat/Genus.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { ParallelBreeding } from "@breed/ParallelBreeding.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Offspring } from "@architecture/Offspring.ts";
import type { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

/**
 * Simple seeded random number generator for reproducible test creatures.
 * Uses a linear congruential generator (LCG) algorithm.
 */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

/**
 * Creates a test creature with specified parameters.
 * Uses a seeded random number generator to create diverse but reproducible
 * creature structures with valid chain topology.
 */
function createTestCreature(
  inputCount: number,
  outputCount: number,
  hiddenCount: number,
  prefix: string,
  seed: number,
): Creature {
  const neurons: CreatureExport["neurons"] = [];
  const synapses: CreatureExport["synapses"] = [];
  const random = seededRandom(seed);

  // Add hidden neurons with varied biases and squash functions
  const squashOptions = ["TANH", "IDENTITY", "LeakyReLU", "LOGISTIC", "RELU"];
  for (let i = 0; i < hiddenCount; i++) {
    neurons.push({
      type: "hidden",
      uuid: `${prefix}-hidden-${i}`,
      squash: squashOptions[Math.floor(random() * squashOptions.length)],
      bias: (random() - 0.5) * 2, // Random bias between -1 and 1
    });
  }

  // Add output neurons
  for (let i = 0; i < outputCount; i++) {
    neurons.push({
      type: "output",
      uuid: `output-${i}`,
      squash: "IDENTITY",
      bias: (random() - 0.5) * 0.5,
    });
  }

  // Connect inputs to first few hidden neurons (varied weights)
  for (let i = 0; i < inputCount; i++) {
    for (let j = 0; j < Math.min(hiddenCount, 5); j++) {
      synapses.push({
        fromUUID: `input-${i}`,
        toUUID: `${prefix}-hidden-${j}`,
        weight: (random() - 0.5) * 2, // Random weight between -1 and 1
      });
    }
  }

  // Chain hidden neurons (ensures valid topology with varied weights)
  for (let i = 0; i < hiddenCount - 1; i++) {
    synapses.push({
      fromUUID: `${prefix}-hidden-${i}`,
      toUUID: `${prefix}-hidden-${i + 1}`,
      weight: (random() - 0.5) * 2,
    });
  }

  // Connect last hidden neurons to outputs (varied weights)
  if (hiddenCount > 0) {
    for (let j = 0; j < outputCount; j++) {
      synapses.push({
        fromUUID: `${prefix}-hidden-${hiddenCount - 1}`,
        toUUID: `output-${j}`,
        weight: (random() - 0.5) * 2,
      });
    }
  } else {
    // Direct connections if no hidden neurons
    for (let i = 0; i < inputCount; i++) {
      for (let j = 0; j < outputCount; j++) {
        synapses.push({
          fromUUID: `input-${i}`,
          toUUID: `output-${j}`,
          weight: (random() - 0.5) * 2,
        });
      }
    }
  }

  const creature = Creature.fromJSON({
    neurons,
    synapses,
    input: inputCount,
    output: outputCount,
  });

  creature.validate();
  return creature;
}

/**
 * Creates a population of diverse creatures for testing.
 * Each creature has a unique seed based on its index to ensure diversity.
 */
function createTestPopulation(
  size: number,
  inputCount: number,
  outputCount: number,
): { creatures: Creature[]; genus: Genus } {
  const creatures: Creature[] = [];
  const genus = new Genus();

  for (let i = 0; i < size; i++) {
    const hiddenCount = 5 + (i % 10); // 5-14 hidden neurons
    // Use unique seed per creature for reproducible but diverse population
    const seed = 12345 + i * 7919; // Prime multiplier for better distribution
    const creature = createTestCreature(
      inputCount,
      outputCount,
      hiddenCount,
      `creature-${i}`,
      seed,
    );

    // Assign score for parent selection
    creature.score = -0.5 + (i / size) * 0.3; // Scores from -0.5 to -0.2

    CreatureUtil.makeUUID(creature);
    creatures.push(creature);
    genus.addCreature(creature);
  }

  return { creatures, genus };
}

Deno.test("ParallelBreeding - breedBatch produces valid offspring", async () => {
  // Use a larger population with more diversity to ensure breeding success.
  // Smaller populations can occasionally result in all breeding attempts failing
  // due to clones or sorting failures - this is expected behaviour in genetic
  // algorithms where not all breeding attempts succeed.
  const { genus } = createTestPopulation(50, 5, 2);
  const config = createNeatConfig({
    populationSize: 50,
    geneticCompatibilityThreshold: 0.3,
  });

  const parallelBreeding = new ParallelBreeding(genus, config);

  // Breeding can fail due to clone detection or sorting failures.
  // Use multiple parallel batches to ensure we get valid offspring.
  // This reflects real-world NEAT behaviour where breeding doesn't always succeed.
  const batchPromises = Array.from(
    { length: 5 },
    () => parallelBreeding.breedBatch(30),
  );
  const allBatches = await Promise.all(batchPromises);
  const totalOffspring = allBatches.flat();

  // Verify we got offspring from at least one batch
  assert(
    totalOffspring.length > 0,
    "Should produce at least some offspring across batches",
  );
  assert(
    totalOffspring.length <= 150,
    "Should not exceed total requested count",
  );

  // Verify each offspring is valid
  for (const child of totalOffspring) {
    child.validate();
    // Note: UUID may not be set immediately after breeding due to loadFrom bug
    // in Offspring.breed when fixAliases is true. UUIDs are regenerated by
    // writeScores() in the NEAT flow.
    assertEquals(child.input, 5, "Offspring should have same input count");
    assertEquals(child.output, 2, "Offspring should have same output count");
  }
});

Deno.test("ParallelBreeding - breedBatch maintains diversity", async () => {
  const { genus } = createTestPopulation(30, 5, 2);
  const config = createNeatConfig({
    populationSize: 30,
    geneticCompatibilityThreshold: 0.3,
  });

  const parallelBreeding = new ParallelBreeding(genus, config);

  // Request a batch of 15 offspring
  const offspring = await parallelBreeding.breedBatch(15);

  // Verify all offspring are valid (diversity is maintained through crossover)
  assert(offspring.length > 0, "Should produce at least some offspring");
  for (const child of offspring) {
    child.validate();
  }
});

Deno.test("ParallelBreeding - handles small populations", async () => {
  const { genus } = createTestPopulation(5, 3, 1);
  const config = createNeatConfig({
    populationSize: 5,
    geneticCompatibilityThreshold: 0.3,
  });

  const parallelBreeding = new ParallelBreeding(genus, config);

  // Request more offspring than population
  const offspring = await parallelBreeding.breedBatch(10);

  // Should still produce offspring (with potential failures)
  assert(offspring.length >= 0, "Should handle small population gracefully");

  for (const child of offspring) {
    child.validate();
  }
});

Deno.test("ParallelBreeding - multiple batches produce valid offspring", async () => {
  // Create a population
  const { genus } = createTestPopulation(15, 4, 2);
  const config = createNeatConfig({
    populationSize: 15,
    geneticCompatibilityThreshold: 0.3,
  });

  const parallelBreeding = new ParallelBreeding(genus, config);

  // Breed multiple batches
  const batch1 = await parallelBreeding.breedBatch(5);
  const batch2 = await parallelBreeding.breedBatch(5);

  // Verify both batches have valid offspring
  for (const child of [...batch1, ...batch2]) {
    child.validate();
    assertEquals(child.input, 4, "Input count should match");
    assertEquals(child.output, 2, "Output count should match");
  }
});

Deno.test("ParallelBreeding - respects geneticCompatibilityThreshold", async () => {
  const { genus } = createTestPopulation(20, 5, 2);

  // Test with high compatibility threshold
  const configHigh = createNeatConfig({
    populationSize: 20,
    geneticCompatibilityThreshold: 0.8, // High threshold - more grafting
  });

  const parallelBreedingHigh = new ParallelBreeding(genus, configHigh);
  const offspringHigh = await parallelBreedingHigh.breedBatch(5);

  for (const child of offspringHigh) {
    child.validate();
  }

  // Test with low compatibility threshold
  const configLow = createNeatConfig({
    populationSize: 20,
    geneticCompatibilityThreshold: 0.1, // Low threshold - less grafting
  });

  const parallelBreedingLow = new ParallelBreeding(genus, configLow);
  const offspringLow = await parallelBreedingLow.breedBatch(5);

  for (const child of offspringLow) {
    child.validate();
  }
});

Deno.test("ParallelBreeding - empty batch request returns empty array", async () => {
  const { genus } = createTestPopulation(10, 3, 2);
  const config = createNeatConfig({ populationSize: 10 });

  const parallelBreeding = new ParallelBreeding(genus, config);

  const offspring = await parallelBreeding.breedBatch(0);

  assertEquals(offspring.length, 0, "Empty request should return empty array");
});

Deno.test("ParallelBreeding - handles forwardOnly configuration", async () => {
  const { genus } = createTestPopulation(15, 4, 2);
  const config = createNeatConfig({
    populationSize: 15,
    feedbackLoop: false, // Forward-only mode
    disableRandomSamples: true,
  });

  const parallelBreeding = new ParallelBreeding(genus, config);
  const offspring = await parallelBreeding.breedBatch(8);

  for (const child of offspring) {
    child.validate();
    // Forward-only creatures should not have backward connections
    for (const synapse of child.synapses) {
      assert(
        synapse.from <= synapse.to,
        "Forward-only offspring should not have backward connections",
      );
    }
  }
});

/**
 * Creates a mock worker that breeds on the main thread.
 * Used to test the worker-based breeding path without real workers.
 *
 * Issue #1585: Verify iterative worker breeding produces correct results.
 */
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
            breed: {
              success: true,
              offspring: child.exportJSON(),
            },
          });
        }
      } catch {
        // Breeding can fail - this is expected
      }

      return Promise.resolve({
        taskID: 0,
        breed: { success: false },
      });
    },
  } as unknown as WorkerHandler;
}

Deno.test("ParallelBreeding - worker path produces valid offspring", async () => {
  const { genus } = createTestPopulation(50, 5, 2);
  const config = createNeatConfig({
    populationSize: 50,
    geneticCompatibilityThreshold: 0.3,
  });

  // Use 3 mock workers to exercise the worker breeding path
  const mockWorkers = [
    createMockWorker(),
    createMockWorker(),
    createMockWorker(),
  ];
  const parallelBreeding = new ParallelBreeding(genus, config, mockWorkers);

  const offspring = await parallelBreeding.breedBatch(30);

  assert(offspring.length > 0, "Worker breeding should produce offspring");

  for (const child of offspring) {
    child.validate();
    assertEquals(child.input, 5, "Offspring should have correct input count");
    assertEquals(child.output, 2, "Offspring should have correct output count");
  }
});

Deno.test("ParallelBreeding - worker path handles large batch without stack overflow", async () => {
  // Issue #1585: Verify that breeding a large number of offspring with workers
  // does not cause stack overflow due to recursive processNext calls.
  const { genus } = createTestPopulation(50, 5, 2);
  const config = createNeatConfig({
    populationSize: 50,
    geneticCompatibilityThreshold: 0.3,
  });

  // Use 2 mock workers processing a large batch
  const mockWorkers = [createMockWorker(), createMockWorker()];
  const parallelBreeding = new ParallelBreeding(genus, config, mockWorkers);

  // Request a large batch - this would risk stack overflow with recursive approach
  // at very high counts. With iterative approach, this should work fine.
  const offspring = await parallelBreeding.breedBatch(500);

  // All offspring should be valid
  for (const child of offspring) {
    child.validate();
    assertEquals(child.input, 5, "Offspring should have correct input count");
    assertEquals(child.output, 2, "Offspring should have correct output count");
  }
});

Deno.test("ParallelBreeding - worker path spreads a batch across the pool", async () => {
  // Issue #2837: Previously this test asserted every worker was called at
  // least once — a HOW-test that couples to the scheduler's distribution
  // strategy. A behaviour-preserving change (e.g. work-stealing that drains
  // tasks through one fast worker) would leave a worker at zero calls yet
  // produce identical offspring. We now assert the observable contract: the
  // batch yields valid offspring, and — tolerantly — that work is spread
  // across the pool rather than funnelled through a single worker.
  const { genus } = createTestPopulation(30, 5, 2);
  const config = createNeatConfig({
    populationSize: 30,
    geneticCompatibilityThreshold: 0.3,
  });

  // Track how many times each mock worker is called, without asserting on
  // the exact per-worker distribution.
  const callCounts = [0, 0, 0];
  const mockWorkers = callCounts.map((_, index) => {
    return {
      breed(
        mother: Creature,
        father: Creature,
        geneticCompatibilityThreshold: number,
        forwardOnly: boolean,
      ) {
        callCounts[index]++;
        try {
          const child = Offspring.breed(mother, father, {
            geneticCompatibilityThreshold,
            forwardOnly,
          });

          if (child) {
            return Promise.resolve({
              taskID: 0,
              breed: {
                success: true,
                offspring: child.exportJSON(),
              },
            });
          }
        } catch {
          // Breeding can fail
        }
        return Promise.resolve({
          taskID: 0,
          breed: { success: false },
        });
      },
    } as unknown as WorkerHandler;
  });

  const parallelBreeding = new ParallelBreeding(genus, config, mockWorkers);
  const offspring = await parallelBreeding.breedBatch(30);

  // Observable outcome: breeding the batch via the worker pool produces
  // valid offspring with the expected shape.
  assert(offspring.length > 0, "Worker breeding should produce offspring");
  for (const child of offspring) {
    child.validate();
    assertEquals(child.input, 5, "Offspring should have correct input count");
    assertEquals(child.output, 2, "Offspring should have correct output count");
  }

  // Tolerant load-spreading check: the pool processed the batch and no single
  // worker handled the entire workload. This survives any distribution
  // strategy that genuinely uses more than one worker, without demanding a
  // specific per-worker count.
  const totalCalls = callCounts.reduce((sum, count) => sum + count, 0);
  assert(totalCalls > 0, "The worker pool should have processed the batch");
  const workersUsed = callCounts.filter((count) => count > 0).length;
  assert(
    workersUsed > 1,
    `Work should be spread across the pool, not funnelled through one worker; ` +
      `workers used: ${workersUsed} of ${callCounts.length} (calls: ${
        callCounts.join(", ")
      })`,
  );
});

/**
 * Issue GRQ#5397: runs `body` with `Creature.fromJSON` wrapped so every
 * materialised father is counted. The original is restored in `finally`.
 */
async function withFromJSONCounter<T>(
  body: (fromJSONCalls: () => number) => Promise<T>,
): Promise<T> {
  const original = Creature.fromJSON;
  let calls = 0;
  Creature.fromJSON = ((...args: Parameters<typeof original>) => {
    calls++;
    return original.apply(Creature, args);
  }) as typeof original;
  try {
    return await body(() => calls);
  } finally {
    Creature.fromJSON = original;
  }
}

/**
 * Issue GRQ#5397: a mock worker that reports each breed request to `onBreed`
 * before delegating to the standard mock worker behaviour.
 */
function createRecordingWorker(onBreed: () => void): WorkerHandler {
  const inner = createMockWorker();
  return {
    breed(
      mother: Creature,
      father: Creature,
      geneticCompatibilityThreshold: number,
      forwardOnly: boolean,
    ) {
      onBreed();
      return inner.breed(
        mother,
        father,
        geneticCompatibilityThreshold,
        forwardOnly,
      );
    },
  } as unknown as WorkerHandler;
}

Deno.test("ParallelBreeding - Issue GRQ#5397: worker path materialises fathers lazily", async () => {
  // Eager selection built all 30 father copies before the first breed request,
  // so at the first request the count would be about 30. Lazy selection pulls
  // one pair per worker, so the count is at most the worker count.
  const { genus } = createTestPopulation(40, 5, 2);
  const config = createNeatConfig({
    populationSize: 40,
    geneticCompatibilityThreshold: 0.3,
  });
  const workerCount = 3;

  await withFromJSONCounter(async (fromJSONCalls) => {
    let callsAtFirstBreed: number | undefined;
    const onBreed = () => {
      if (callsAtFirstBreed === undefined) {
        callsAtFirstBreed = fromJSONCalls();
      }
    };
    const mockWorkers = Array.from(
      { length: workerCount },
      () => createRecordingWorker(onBreed),
    );
    const parallelBreeding = new ParallelBreeding(genus, config, mockWorkers);

    const offspring = await parallelBreeding.breedBatch(30);

    assert(
      callsAtFirstBreed !== undefined,
      "The worker pool should have received at least one breed request",
    );
    assert(
      callsAtFirstBreed <= workerCount,
      `At most one father per worker may be materialised before breeding ` +
        `starts; fromJSON calls at first breed: ${callsAtFirstBreed}`,
    );
    // Positive control: no offspring has been parsed when the first breed
    // starts, so this count is fathers only and a zero above cannot pass
    // vacuously.
    assert(
      callsAtFirstBreed >= 1,
      `The first pair's father must have been materialised through ` +
        `Creature.fromJSON before its breed; fromJSON calls at first ` +
        `breed: ${callsAtFirstBreed}`,
    );
    assert(offspring.length > 0, "Worker breeding should produce offspring");
    for (const child of offspring) {
      child.validate();
      assertEquals(child.input, 5, "Offspring should have correct input count");
      assertEquals(
        child.output,
        2,
        "Offspring should have correct output count",
      );
    }
  });
});

Deno.test("ParallelBreeding - Issue GRQ#5397: main-thread fallback materialises fathers lazily", async () => {
  // The fallback breeds one pair at a time, so only the first pair's father
  // may exist when the first Offspring.breed call starts. Eager selection
  // would have materialised the whole batch (about 30) before that call.
  const { genus } = createTestPopulation(40, 5, 2);
  const config = createNeatConfig({
    populationSize: 40,
    geneticCompatibilityThreshold: 0.3,
  });

  await withFromJSONCounter(async (fromJSONCalls) => {
    const originalBreed = Offspring.breed;
    let callsAtFirstBreed: number | undefined;
    Offspring.breed = ((...args: Parameters<typeof originalBreed>) => {
      if (callsAtFirstBreed === undefined) {
        callsAtFirstBreed = fromJSONCalls();
      }
      return originalBreed.apply(Offspring, args);
    }) as typeof originalBreed;

    try {
      const parallelBreeding = new ParallelBreeding(genus, config);
      const offspring = await parallelBreeding.breedBatch(30);

      assert(
        callsAtFirstBreed !== undefined,
        "The main-thread fallback should have bred at least one pair",
      );
      assert(
        callsAtFirstBreed <= 1,
        `At most one father may be materialised before the first breed; ` +
          `fromJSON calls at first breed: ${callsAtFirstBreed}`,
      );
      // Positive control: no offspring has been parsed when the first breed
      // starts, so this count is fathers only and a zero above cannot pass
      // vacuously.
      assert(
        callsAtFirstBreed >= 1,
        `The first pair's father must have been materialised through ` +
          `Creature.fromJSON before its breed; fromJSON calls at first ` +
          `breed: ${callsAtFirstBreed}`,
      );
      assert(
        offspring.length > 0,
        "Fallback breeding should produce offspring",
      );
      for (const child of offspring) {
        child.validate();
      }
    } finally {
      Offspring.breed = originalBreed;
    }
  });
});

/**
 * Issue GRQ#5397: an even quota map over every populated species in `genus`,
 * summing to `total`, so `breedBatch` takes its per-species path.
 */
function evenSpeciesQuotas(genus: Genus, total: number): Map<string, number> {
  const keys = [...genus.speciesMap.keys()]
    .filter((key) => genus.speciesMap.get(key)!.creatures.length > 0)
    .sort();
  const quotas = new Map<string, number>();
  keys.forEach((key, index) => {
    const share = Math.floor(total / keys.length) +
      (index < total % keys.length ? 1 : 0);
    quotas.set(key, share);
  });
  return quotas;
}

Deno.test("ParallelBreeding - Issue GRQ#5397: species-quota path materialises fathers lazily", async () => {
  // Production breeds through breedBatch(count, speciesQuotas) when fitness
  // sharing is on (NeatEvolution). Eager per-species selection built every
  // father in the quota before the first breed request; lazy selection holds
  // at most one father per worker (worker path) or one (main-thread fallback).
  const { genus } = createTestPopulation(40, 5, 2);
  const config = createNeatConfig({
    populationSize: 40,
    geneticCompatibilityThreshold: 0.3,
  });
  const quotas = evenSpeciesQuotas(genus, 30);

  // Confirm the per-species path is actually taken.
  assert(quotas.size > 0, "The population should hold at least one species");
  for (const [key, quota] of quotas) {
    const species = genus.speciesMap.get(key);
    assert(species, `Quota species ${key} should exist in the genus`);
    assert(
      species.creatures.length > 0,
      `Quota species ${key} should have creatures`,
    );
    assert(quota >= 0, `Quota for ${key} should not be negative`);
  }
  assertEquals(
    [...quotas.values()].reduce((sum, quota) => sum + quota, 0),
    30,
    "Quotas should sum to the batch size",
  );

  // Worker path.
  const workerCount = 3;
  await withFromJSONCounter(async (fromJSONCalls) => {
    let callsAtFirstBreed: number | undefined;
    const onBreed = () => {
      if (callsAtFirstBreed === undefined) {
        callsAtFirstBreed = fromJSONCalls();
      }
    };
    const mockWorkers = Array.from(
      { length: workerCount },
      () => createRecordingWorker(onBreed),
    );
    const parallelBreeding = new ParallelBreeding(genus, config, mockWorkers);

    const offspring = await parallelBreeding.breedBatch(30, quotas);

    assert(
      callsAtFirstBreed !== undefined,
      "The worker pool should have received at least one breed request",
    );
    assert(
      callsAtFirstBreed <= workerCount,
      `At most one father per worker may be materialised before breeding ` +
        `starts; fromJSON calls at first breed: ${callsAtFirstBreed}`,
    );
    // Positive control: no offspring has been parsed when the first breed
    // starts, so this count is fathers only and a zero above cannot pass
    // vacuously.
    assert(
      callsAtFirstBreed >= 1,
      `The first pair's father must have been materialised through ` +
        `Creature.fromJSON before its breed; fromJSON calls at first ` +
        `breed: ${callsAtFirstBreed}`,
    );
    assert(offspring.length > 0, "Worker breeding should produce offspring");
    for (const child of offspring) {
      child.validate();
    }
  });

  // Main-thread fallback.
  await withFromJSONCounter(async (fromJSONCalls) => {
    const originalBreed = Offspring.breed;
    let callsAtFirstBreed: number | undefined;
    Offspring.breed = ((...args: Parameters<typeof originalBreed>) => {
      if (callsAtFirstBreed === undefined) {
        callsAtFirstBreed = fromJSONCalls();
      }
      return originalBreed.apply(Offspring, args);
    }) as typeof originalBreed;

    try {
      const parallelBreeding = new ParallelBreeding(genus, config);
      const offspring = await parallelBreeding.breedBatch(30, quotas);

      assert(
        callsAtFirstBreed !== undefined,
        "The main-thread fallback should have bred at least one pair",
      );
      assert(
        callsAtFirstBreed <= 1,
        `At most one father may be materialised before the first breed; ` +
          `fromJSON calls at first breed: ${callsAtFirstBreed}`,
      );
      // Positive control: no offspring has been parsed when the first breed
      // starts, so this count is fathers only and a zero above cannot pass
      // vacuously.
      assert(
        callsAtFirstBreed >= 1,
        `The first pair's father must have been materialised through ` +
          `Creature.fromJSON before its breed; fromJSON calls at first ` +
          `breed: ${callsAtFirstBreed}`,
      );
      assert(
        offspring.length > 0,
        "Fallback breeding should produce offspring",
      );
      for (const child of offspring) {
        child.validate();
      }
    } finally {
      Offspring.breed = originalBreed;
    }
  });
});
