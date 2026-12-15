/**
 * Issue #4267: the warm-up seed's deferred exact-zero edges.
 *
 * While the seed warm-up structural lock is active (Issue #2828),
 * `creatureForDataset` zeroes the synapses from dead inputs but leaves them in
 * place so the seed keeps its trainable topology. The population-seed boundary
 * must not finalise them until the lock lifts; the first generation whose lock
 * is released then finalises them before scoring.
 *
 * The test drives the lock through the same predicate the evolution loop
 * reads (`isSeedWarmupStructuralLockActive`, via
 * `Neat.finaliseDeferredWarmupSeeds`).
 */
import { assert, assertEquals } from "@std/assert";
import { getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import {
  creatureForDataset,
  WARMUP_GENERATIONS_TAG,
} from "@architecture/CreatureFactory.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import { Neat } from "@neat/Neat.ts";
import { initWasmForTests } from "../_initWasm.ts";

const WARMUP_GENERATIONS = 2;

/**
 * Records with a dead input: `input[1]` is the same value in every row, so
 * `creatureForDataset` zeroes every synapse sourced from it.
 */
function deadInputRecords(): DataRecordInterface[] {
  const records: DataRecordInterface[] = [];
  for (let i = 0; i < 12; i++) {
    records.push({
      input: new Float32Array([i / 12, 0.5]),
      output: new Float32Array([i / 12]),
    });
  }
  return records;
}

/** Count exact-zero synapse weights on a creature. */
function zeroWeights(creature: Creature): number {
  return creature.synapses.filter((synapse) => synapse.weight === 0).length;
}

Deno.test(
  "a warm-up seed keeps its zeroed dead-input edges until the lock lifts",
  async () => {
    await initWasmForTests();
    const seed = creatureForDataset(deadInputRecords(), {
      warmupGenerations: WARMUP_GENERATIONS,
    });
    assertEquals(
      getTag(seed, WARMUP_GENERATIONS_TAG),
      String(WARMUP_GENERATIONS),
      "the dataset seed must carry the warm-up tag",
    );
    const deferredZeros = zeroWeights(seed);
    assert(
      deferredZeros > 0,
      "fixture must defer at least one zeroed dead-input edge",
    );

    // One imported creature plus the seed fills a population of two without
    // running the clone/repair loop, isolating the seed boundary.
    const neat = new Neat(2, 1, {
      populationSize: 2,
      creatures: [new Creature(2, 1, { layers: [{ count: 2 }] }).exportJSON()],
    }, []);

    await neat.populatePopulation(seed);

    assertEquals(neat.warmupGenerations, WARMUP_GENERATIONS);
    assertEquals(neat.currentGeneration, 0);
    assertEquals(
      zeroWeights(neat.population[0]),
      deferredZeros,
      "the lock is active, so the seed's zeroed edges must be kept",
    );

    // Still within the warm-up window: the lock predicate stays active.
    neat.currentGeneration = WARMUP_GENERATIONS;
    await neat.finaliseDeferredWarmupSeeds(
      neat.evolutionWork("untracked", neat.abandonEpoch),
    );
    assertEquals(
      zeroWeights(neat.population[0]),
      deferredZeros,
      "the lock is still active at currentGeneration == warmupGenerations",
    );

    // The lock lifts: the deferred zeroed edges are finalised.
    neat.currentGeneration = WARMUP_GENERATIONS + 1;
    await neat.finaliseDeferredWarmupSeeds(
      neat.evolutionWork("untracked", neat.abandonEpoch),
    );
    assertEquals(
      zeroWeights(neat.population[0]),
      0,
      "the zeroed edges must be finalised once the lock lifts",
    );
    neat.population[0].validate();
  },
);
