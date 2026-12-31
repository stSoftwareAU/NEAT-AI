import { crossoverOptions } from "@breed/CrossoverOptions.ts";
import { Creature } from "../../mod.ts";
import { Offspring, safelyPrepareParent } from "@architecture/Offspring.ts";
import type { NeatConfig } from "@config/NeatConfig.ts";
import type { BreedingSubPhaseTiming } from "@config/TrainingEvent.ts";
import type { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import type { Genus } from "@neat/Genus.ts";
import { BreedingSubPhaseAccumulator } from "@breed/BreedingSubPhaseAccumulator.ts";
import { ParentPairs } from "@breed/ParentPairs.ts";
import { continueEvolution, type EvolutionWork } from "@neat/EvolutionWork.ts";
import { getLogger } from "@utils/Logger.ts";
import { monotonicMs } from "@utils/MonotonicClock.ts";

/**
 * Handles parallel breeding operations for NEAT populations.
 *
 * This class parallelises the breeding process by:
 * 1. Taking the parent pairs that Rust chooses ({@link ParentPairs})
 * 2. Creating offspring in parallel using the worker pool (if provided)
 *    or yielding between main-thread operations (fallback)
 *
 * Issue #1026: Parallelise breeding loop using worker pool.
 * Issue #1538: Cache NeatConfig per generation instead of re-creating per batch.
 *
 * Key features:
 * - Selects parent pairs lazily, one per breeding request
 * - Distributes offspring creation across worker threads for true parallelism
 * - Falls back to main thread when workers are unavailable
 * - Handles breeding failures gracefully
 * - Maintains population diversity
 *
 * @example
 * ```ts
 * // With workers (true parallelism)
 * const parallelBreeding = new ParallelBreeding(genus, config, workers);
 * const offspring = await parallelBreeding.breedBatch(50);
 *
 * // Without workers (main thread fallback)
 * const parallelBreeding = new ParallelBreeding(genus, config);
 * const offspring = await parallelBreeding.breedBatch(50);
 * ```
 */
export class ParallelBreeding {
  /** The genus containing the population to breed from */
  readonly genus: Genus;

  /**
   * Cached NeatConfig used directly without re-parsing (Issue #1538).
   */
  private readonly config: NeatConfig;

  /** Optional worker pool for true parallel breeding */
  private readonly workers?: WorkerHandler[];

  /**
   * Issue #2284: Sub-phase timing from the most recent `breedBatch()` call.
   * Only populated for non-worker breeding (main thread path).
   */
  lastBreedingSubPhases?: BreedingSubPhaseTiming;

  /**
   * Peak pending parent-pair depth observed during the most recent
   * `breedBatch()` call.
   *
   * Issue #2330: Set to the number of pairs the batch selected and dispatched,
   * so throughput diagnostics can report how many pairs the fast-pool breeding
   * backlog carried without inserting Date.now() calls in the per-pair worker
   * loop. Pairs are selected lazily, so this is no longer a
   * queue depth that exists at one instant.
   */
  lastQueueMaxDepth = 0;

  /**
   * Issue #2523: Number of corrupt parent candidates skipped during the
   * most recent `breedBatch()` call. Surfaced in the per-batch
   * throughput summary so operators can alert on producer corruption.
   */
  lastCorruptParentSkips = 0;

  /**
   * Issue #3971: offspring → the score of the parent it was bred from, for the
   * most recent `breedBatch()` call. A freshly bred offspring carries no score
   * of its own, so without this the per-operator telemetry could not compute
   * the score delta of the mutations applied to it. Rebuilt every batch, and
   * weak so it never retains a discarded offspring.
   */
  lastParentBaselines: WeakMap<Creature, number> = new WeakMap();

  /**
   * Creates a new ParallelBreeding instance.
   *
   * @param genus - The genus containing the population
   * @param config - NEAT configuration (used directly, no re-parsing)
   * @param workers - Optional worker pool for parallel breeding
   */
  constructor(genus: Genus, config: NeatConfig, workers?: WorkerHandler[]) {
    this.genus = genus;
    this.config = config;
    this.workers = workers;
  }

  /**
   * Breeds a batch of offspring in parallel.
   *
   * This method:
   * 1. Has Rust choose a parent pair for each breeding request
   * 2. Creates offspring in parallel using workers (if available) or main thread
   * 3. Fills each pair that produced no child with a clone of its mother
   *    (Issue #4310: a converged population whose crossover yields only
   *    clones would otherwise breed nothing, so mutation would never run)
   *
   * @param count - Number of offspring to attempt to breed
   * @param speciesQuotas - Optional Issue #2453 quota map. When provided,
   *   each species provides so many of the mothers, until there are `count`.
   * @returns Offspring, or mother clones for pairs with no crossover child;
   *   never more than one per dispatched pair
   */
  async breedBatch(
    count: number,
    speciesQuotas?: ReadonlyMap<string, number>,
    work?: EvolutionWork,
  ): Promise<Creature[]> {
    if (count <= 0 || work?.abandoned()) {
      this.lastBreedingSubPhases = undefined;
      this.lastQueueMaxDepth = 0;
      this.lastCorruptParentSkips = 0;
      this.lastParentBaselines = new WeakMap();
      return [];
    }

    const config = this.config;
    // Issue #3971: fresh parent-score lookup for this batch.
    this.lastParentBaselines = new WeakMap();

    // Issue #2284: Create sub-phase accumulator for timing instrumentation
    const acc = new BreedingSubPhaseAccumulator();

    // Each pair is asked for when a child is about to be made. The time that takes
    // is added to parentSelectionMs (Issue #2284).
    const parentPairs = new ParentPairs(
      this.genus,
      config,
      count,
      work,
      speciesQuotas,
    );

    // Step 1 and 2: Select and create offspring
    const results: (Creature | undefined)[] = [];
    // Issue #4310: each dispatched pair's mother, by result index.
    const mothers: Creature[] = [];

    const lanes = this.workers?.filter((lane) => lane.isHealthy()) ?? [];
    if (lanes.length > 0) {
      // Use worker pool for true parallelism
      // Issue #2324: Workers now capture sub-phase timing and return it
      // in the response. The main thread aggregates these into the accumulator.
      await this.breedWithWorkers(
        lanes,
        parentPairs,
        config,
        acc,
        results,
        mothers,
        work,
      );
    }
    if (!lanes.some((lane) => lane.isHealthy())) {
      // No lane, or none that is left: the main thread breeds the other pairs.
      // Yield before selection as well as crossover, holding one father at a time.
      for (;;) {
        // deno-lint-ignore no-await-in-loop
        if (!await continueEvolution(work)) break;
        work?.report(
          "parent-selection",
          undefined,
          `${results.length + 1}/${count}`,
        );
        const selectStartMs = monotonicMs();
        const pair = parentPairs.next();
        acc.parentSelectionMs += monotonicMs() - selectStartMs;
        if (!pair) break;
        // deno-lint-ignore no-await-in-loop
        const child = await this.breedSingle(
          pair.mother,
          pair.father,
          config,
          acc,
          work,
        );
        if (work?.abandoned()) {
          child?.dispose();
          break;
        }
        mothers.push(pair.mother);
        results.push(child);
      }
    }

    // Issue #2330: `results` holds one entry per pair the batch selected and
    // dispatched, so it gives the batch's pair count.
    this.lastQueueMaxDepth = results.length;

    // Issue #2284: Freeze accumulated timing
    this.lastBreedingSubPhases = acc.toTiming();

    this.lastCorruptParentSkips = parentPairs.corruptParentSkips;
    parentPairs.end();
    if (this.lastCorruptParentSkips > 0) {
      getLogger().warn(
        `[ParallelBreeding] corruptParentSkips=${this.lastCorruptParentSkips} count=${count}`,
      );
    }

    if (work?.abandoned()) {
      for (const child of results) child?.dispose();
      return [];
    }

    // Step 3: Issue #4310: a pair with no child gets a clone of its mother, for
    // the mutation step to change, so a converged population still evolves.
    const offspring: Creature[] = [];
    for (let i = 0; i < results.length; i++) {
      const child = results[i];
      if (child) {
        offspring.push(child);
        continue;
      }
      const mother = mothers[i];
      const clone = mother && safelyPrepareParent(mother, "mother");
      if (!clone) continue;
      delete clone.score;
      this.recordParentBaseline(clone, mother, mother);
      offspring.push(clone);
      acc.offspringCount++;
    }

    // Re-freeze so the timing's offspringCount includes the fill clones.
    this.lastBreedingSubPhases = acc.toTiming();

    return offspring;
  }

  /**
   * Breeds offspring using the worker pool.
   *
   * Distributes breeding tasks across available workers using a work-stealing
   * pattern with iterative loops for optimal load balancing.
   *
   * Issue #1585: Replaced recursive processNext with while loop to avoid
   * stack overflow and reduce memory usage for large populations.
   * Issue #2324: Accepts an accumulator to aggregate sub-phase timing
   * returned from worker breeding responses.
   *
   * A worker that is quarantined meanwhile gets no more pairs, for it would refuse
   * each at once and so take them from the others (GRQ #4489).
   *
   * @param workers - The workers to breed with
   * @param parentPairs - The parents to breed from
   * @param config - NEAT configuration
   * @param acc - Accumulator for aggregating worker sub-phase timing
   * @param results - Filled with the offspring (undefined for failures)
   * @param mothers - Filled with each pair's mother, by result index
   */
  private async breedWithWorkers(
    workers: WorkerHandler[],
    parentPairs: ParentPairs,
    config: NeatConfig,
    acc: BreedingSubPhaseAccumulator,
    results: (Creature | undefined)[],
    mothers: Creature[],
    work?: EvolutionWork,
  ): Promise<void> {
    let resultIndex = 0;

    // Work-stealing pattern: each worker iteratively pulls the next pair from
    // the shared source. The pull is synchronous and happens right before
    // its breed request, so at most one father per worker is alive at a time.
    // Each pull's time is added to parentSelectionMs.
    const processQueue = async (
      worker: WorkerHandler,
    ): Promise<void> => {
      // Each worker's first pull is dispatched synchronously: a timer turn
      // here would hold every request back until the main thread finished
      // result processing, which is the Issue #2314 overlap. Only an
      // already-abandoned run is refused without a yield.
      let firstPull = true;
      for (;;) {
        if (firstPull) {
          firstPull = false;
          if (work?.abandoned()) break;
        } else {
          // deno-lint-ignore no-await-in-loop
          if (!await continueEvolution(work)) break;
          if (!worker.isHealthy()) break;
        }
        work?.report("parent-selection");
        const selectStartMs = monotonicMs();
        const pair = parentPairs.next();
        acc.parentSelectionMs += monotonicMs() - selectStartMs;
        if (!pair) {
          // Issue #4281: name the wait so a stall while other queues' replies
          // are pending is not reported as the stale `parent-selection`.
          work?.report("await-breeding-reply");
          break;
        }

        const currentIndex = resultIndex++;
        mothers[currentIndex] = pair.mother;

        try {
          if (work?.abandoned()) break;
          work?.report(
            "breeding-serialisation",
            pair.mother,
            String(currentIndex + 1),
          );
          // Each worker must await sequentially to implement work-stealing:
          // a worker finishes one task before grabbing the next from the queue.
          const reply = worker.breed(
            pair.mother,
            pair.father,
            crossoverOptions(config),
          );
          // Issue #4281: name the wait so a main-thread stall during it is not
          // reported as untracked.
          work?.report(
            "await-breeding-reply",
            pair.mother,
            String(currentIndex + 1),
          );
          // deno-lint-ignore no-await-in-loop
          const response = await reply;

          if (work?.abandoned()) break;
          work?.report("offspring-load", pair.mother, String(currentIndex + 1));
          if (response.breed?.success && response.breed.offspring) {
            const child = Creature.fromJSON(
              response.breed.offspring,
            );

            // Issue #3971: record the parent baseline for mutation telemetry.
            this.recordParentBaseline(child, pair.mother, pair.father);

            // Issue #2324: Aggregate sub-phase timing from worker response
            if (response.breed.subPhaseTiming) {
              const t = response.breed.subPhaseTiming;
              acc.alignmentCrossoverMs += t.alignmentCrossoverMs;
              acc.postBreedingRepairMs += t.postBreedingRepairMs;
              acc.offspringCount += t.offspringCount;
            }

            results[currentIndex] = child;
          } else {
            results[currentIndex] = undefined;
          }
        } catch (error) {
          getLogger().warn(
            `[ParallelBreeding] Worker breeding failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          results[currentIndex] = undefined;
        }
      }
    };

    // Start all workers processing the queue
    await Promise.all(workers.map((worker) => processQueue(worker)));
  }

  /**
   * Issue #3971: remember which parent score an offspring is measured against.
   * The mother is the ranked parent, so her score is the baseline; the father
   * stands in only when hers is missing.
   *
   * @param child - The freshly bred offspring.
   * @param mother - The ranked parent.
   * @param father - The compatible parent.
   */
  private recordParentBaseline(
    child: Creature,
    mother: Creature,
    father: Creature,
  ): void {
    const baseline = Number.isFinite(mother.score)
      ? mother.score
      : father.score;
    if (baseline !== undefined && Number.isFinite(baseline)) {
      this.lastParentBaselines.set(child, baseline);
    }
  }

  /**
   * Breeds a single offspring from two parents (main thread fallback).
   *
   * Yields to deadline timers before `Offspring.breed()`.
   *
   * @param mother - The mother creature
   * @param father - The father creature
   * @param config - NEAT configuration
   * @returns The offspring creature, or undefined if breeding fails
   */
  private async breedSingle(
    mother: Creature,
    father: Creature,
    config: NeatConfig,
    acc?: BreedingSubPhaseAccumulator,
    work?: EvolutionWork,
  ): Promise<Creature | undefined> {
    if (!await continueEvolution(work)) return undefined;
    try {
      work?.report("crossover", mother);
      const child = Offspring.breed(
        mother,
        father,
        {
          ...crossoverOptions(config),
          subPhaseAccumulator: acc,
          onStage: (stage) => work?.report(stage, mother),
        },
      );

      // Issue #3971: record the parent baseline for mutation telemetry.
      if (child) this.recordParentBaseline(child, mother, father);

      return child;
    } catch (error) {
      getLogger().warn(
        `[ParallelBreeding] Breeding failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return undefined;
    }
  }
}
