import { Creature } from "../../mod.ts";
import { Offspring, safelyPrepareParent } from "@architecture/Offspring.ts";
import { discover } from "@blackbox/Discover.ts";
import type { NeatConfig } from "@config/NeatConfig.ts";
import type { BreedingSubPhaseTiming } from "@config/TrainingEvent.ts";
import { BreedExhaustionError } from "@errors/BreedExhaustionError.ts";
import type { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import type { Genus } from "@neat/Genus.ts";
import { BreedingSubPhaseAccumulator } from "@breed/BreedingSubPhaseAccumulator.ts";
import { FatherSelectionCache } from "@breed/FatherSelectionCache.ts";
import { FitnessRanking } from "@breed/FitnessRanking.ts";
import {
  type BreedSelectionStats,
  buildAdjustedFitnessMap,
  buildGroupRelativeAdvantageMap,
  findFather,
  selectParent,
} from "@breed/ParentSelection.ts";
import { continueEvolution, type EvolutionWork } from "@neat/EvolutionWork.ts";
import { getLogger } from "@utils/Logger.ts";
import { monotonicMs } from "@utils/MonotonicClock.ts";

/**
 * Represents a parent pair for breeding.
 */
interface ParentPair {
  mother: Creature;
  father: Creature;
}

/**
 * Handles parallel breeding operations for NEAT populations.
 *
 * This class parallelises the breeding process by:
 * 1. Selecting parent pairs from the population (main thread)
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
   * 1. Selects parent pairs lazily, one per breeding request, from a single
   *    FitnessRanking (Issue #1538)
   * 2. Creates offspring in parallel using workers (if available) or main thread
   * 3. Fills each pair that produced no child with a clone of its mother
   *    (Issue #4310: a converged population whose crossover yields only
   *    clones would otherwise breed nothing, so mutation would never run)
   *
   * @param count - Number of offspring to attempt to breed
   * @param speciesQuotas - Optional Issue #2453 quota map. When provided,
   *   mothers are drawn from each species in proportion to its quota
   *   (using a per-species FitnessRanking) instead of from a single global
   *   ranking. The total of `speciesQuotas.values()` should equal `count`.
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
    // Issue #2523: Per-batch accumulator for corrupt-parent skips.
    const stats: BreedSelectionStats = { corruptParentSkips: 0 };

    // Issue #2284: Create sub-phase accumulator for timing instrumentation
    const acc = new BreedingSubPhaseAccumulator();

    // Issue #2453: When fitness sharing is enabled, rank the global
    // population by adjusted fitness so any global selection picks
    // creatures with cross-species fairness baked in.
    // Issue #2527: GRPO-style group-relative advantage takes precedence
    // when `mcmcAdvantageMode === "groupRelative"`, so cross-species
    // selection compares z-scored advantages instead of raw fitness.
    // Issue #3909: `"rankShaped"` compares centred ranks instead, so a
    // single freak score cannot flatten the rest of the cohort's signal.
    let scoreOverride: ReadonlyMap<string, number> | undefined;
    if (config.mcmc.mcmcAdvantageMode !== "absolute") {
      scoreOverride = buildGroupRelativeAdvantageMap(this.genus, {
        minCohortSize: config.mcmc.minCohortSize,
        eps: config.mcmc.advantageEps,
        clip: config.mcmc.advantageClip,
        shaping: config.mcmc.mcmcAdvantageMode === "rankShaped"
          ? "centredRank"
          : "zscore",
      });
    } else if (config.fitnessSharing.enabled) {
      scoreOverride = buildAdjustedFitnessMap(this.genus);
    }

    // Pre-compute fitness ranking once for the entire batch
    const populationRanking = new FitnessRanking(
      this.genus.population,
      scoreOverride,
    );

    // Issue #3474: Reuse one raw-fitness ranking per generation across every
    // findFather call instead of rebuilding a FitnessRanking per mother. The
    // batch ranking is only reused directly when it was built from raw scores
    // (no override); father selection ranks by raw fitness, so an
    // adjusted/override batch ranking is not reused (a raw one is built lazily).
    const fatherCache = new FatherSelectionCache(
      this.genus.population,
      scoreOverride === undefined ? populationRanking : undefined,
    );

    // Parent pairs are selected lazily. Each father is a
    // freshly materialised Creature copy, so selecting the whole batch up front
    // kept a batch's worth of copies alive until it finished. The breeding
    // loops below pull one pair at a time, and each pull's time is added to
    // parentSelectionMs (Issue #2284).
    const parentPairs = this.parentPairSource(
      populationRanking,
      config,
      count,
      speciesQuotas,
      stats,
      fatherCache,
      work,
    );

    // Step 1 and 2: Select and create offspring
    let results: (Creature | undefined)[];
    // Issue #4310: each dispatched pair's mother, by result index.
    const mothers: Creature[] = [];

    if (this.workers && this.workers.length > 0) {
      // Use worker pool for true parallelism
      // Issue #2324: Workers now capture sub-phase timing and return it
      // in the response. The main thread aggregates these into the accumulator.
      results = await this.breedWithWorkers(
        parentPairs,
        config,
        acc,
        mothers,
        work,
      );
    } else {
      // Fallback to main thread: breed one pair at a time.
      // Yield before selection as well as crossover, holding one father at a time.
      results = [];
      for (;;) {
        // deno-lint-ignore no-await-in-loop
        if (!await continueEvolution(work)) break;
        work?.report(
          "parent-selection",
          undefined,
          `${results.length + 1}/${count}`,
        );
        const selectStartMs = monotonicMs();
        const step = parentPairs.next();
        acc.parentSelectionMs += monotonicMs() - selectStartMs;
        if (step.done) break;
        const pair = step.value;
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

    // Stats are only final once every pair has been selected.
    this.lastCorruptParentSkips = stats.corruptParentSkips;
    if (stats.corruptParentSkips > 0) {
      getLogger().warn(
        `[ParallelBreeding] corruptParentSkips=${stats.corruptParentSkips} count=${count}`,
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
   * @param parentPairs - Lazy source of parent pairs to breed
   * @param config - NEAT configuration
   * @param acc - Accumulator for aggregating worker sub-phase timing
   * @param mothers - Filled with each pair's mother, by result index
   * @returns Array of offspring creatures (undefined for failures)
   */
  private async breedWithWorkers(
    parentPairs: Generator<ParentPair>,
    config: NeatConfig,
    acc: BreedingSubPhaseAccumulator,
    mothers: Creature[],
    work?: EvolutionWork,
  ): Promise<(Creature | undefined)[]> {
    const workers = this.workers!;
    const results: (Creature | undefined)[] = [];
    let resultIndex = 0;

    // Work-stealing pattern: each worker iteratively pulls the next pair from
    // the shared lazy source. The pull is synchronous and happens right before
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
        }
        work?.report("parent-selection");
        const selectStartMs = monotonicMs();
        const step = parentPairs.next();
        acc.parentSelectionMs += monotonicMs() - selectStartMs;
        if (step.done) {
          // Issue #4281: name the wait so a stall while other queues' replies
          // are pending is not reported as the stale `parent-selection`.
          work?.report("await-breeding-reply");
          break;
        }
        const pair = step.value;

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
            config.geneticCompatibilityThreshold,
            config.feedbackLoop !== true, // forwardOnly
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

            // Apply memetic discovery on the main thread
            if (child && !child.memetic) {
              discover(pair.mother, child);
            }

            // Issue #3971: record the parent baseline for mutation telemetry.
            this.recordParentBaseline(child, pair.mother, pair.father);

            // Issue #2324: Aggregate sub-phase timing from worker response
            if (response.breed.subPhaseTiming) {
              const t = response.breed.subPhaseTiming;
              acc.geneticCompatibilityMs += t.geneticCompatibilityMs;
              acc.alignmentCrossoverMs += t.alignmentCrossoverMs;
              acc.sortNeuronsMs += t.sortNeuronsMs;
              acc.batchConnectionMs += t.batchConnectionMs;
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

    return results;
  }

  /**
   * Selects a parent pair for breeding.
   *
   * @param populationRanking - Pre-computed fitness ranking
   * @param config - NEAT configuration
   * @returns A parent pair, or undefined if selection fails
   */
  private selectParentPair(
    populationRanking: FitnessRanking,
    config: NeatConfig,
    stats?: BreedSelectionStats,
    fatherCache?: FatherSelectionCache,
    work?: EvolutionWork,
  ): ParentPair | undefined {
    const mum = selectParent(populationRanking, config);
    if (!mum) {
      return undefined;
    }

    let dad: Creature | undefined;
    try {
      dad = findFather(mum, this.genus, config, stats, fatherCache, work);
    } catch (error) {
      // Issue #2523: BreedExhaustionError is recoverable — skip this
      // mother and let the batch continue. Anything else propagates.
      if (error instanceof BreedExhaustionError) {
        return undefined;
      }
      throw error;
    }
    if (!dad) {
      return undefined;
    }

    return { mother: mum, father: dad };
  }

  /**
   * Issue #2453: Yield the parent pairs for the batch, one at a time. When
   * `speciesQuotas` is provided, mothers are drawn from each species in
   * proportion to its quota using a per-species FitnessRanking; this is
   * the fitness-sharing path. Otherwise the legacy global path runs.
   * Issue #4202: the quota path never consumes more than `count` slots in
   * total, whatever quotas it is handed.
   *
   * Pairs are yielded lazily, not built as an array. Each
   * father is a freshly materialised Creature copy, so building the whole
   * batch up front kept every copy alive until the batch finished.
   *
   * @param populationRanking - Pre-computed global ranking (used by legacy
   *   path and as a fallback when a quota-target species is missing).
   * @param config - NEAT configuration
   * @param count - Total mothers requested
   * @param speciesQuotas - Optional per-species quota map
   * @yields Selected parent pairs (failed selections are silently skipped)
   */
  private *parentPairSource(
    populationRanking: FitnessRanking,
    config: NeatConfig,
    count: number,
    speciesQuotas?: ReadonlyMap<string, number>,
    stats?: BreedSelectionStats,
    fatherCache?: FatherSelectionCache,
    work?: EvolutionWork,
  ): Generator<ParentPair> {
    if (!speciesQuotas || speciesQuotas.size === 0) {
      for (let i = 0; i < count; i++) {
        if (work?.abandoned()) return;
        const pair = this.selectParentPair(
          populationRanking,
          config,
          stats,
          fatherCache,
          work,
        );
        if (pair) yield pair;
      }
      return;
    }

    // Per-species path: build one FitnessRanking per species so mothers
    // are drawn from that species using the configured selection method.
    // Within a species, every member's adjusted score is scaled by the
    // same denominator (speciesSize), so the legacy raw-score ranking is
    // already proportional to adjusted fitness.
    let allocated = 0;
    for (const [speciesKey, quota] of speciesQuotas) {
      if (quota <= 0) continue;
      // Issue #4202: cap the running total at `count`.
      const take = Math.min(quota, count - allocated);
      if (take <= 0) break;
      allocated += take;
      const species = this.genus.speciesMap.get(speciesKey);
      if (!species || species.creatures.length === 0) continue;
      // Issue #3474: Reuse the per-species ranking (shared with father
      // selection) instead of rebuilding it here.
      const speciesRanking = fatherCache
        ? fatherCache.speciesRanking(speciesKey, species.creatures)
        : new FitnessRanking(species.creatures);
      for (let i = 0; i < take; i++) {
        if (work?.abandoned()) return;
        const mum = selectParent(speciesRanking, config);
        if (!mum) continue;
        let dad: Creature | undefined;
        try {
          dad = findFather(mum, this.genus, config, stats, fatherCache, work);
        } catch (error) {
          if (error instanceof BreedExhaustionError) {
            continue;
          }
          throw error;
        }
        if (!dad) continue;
        yield { mother: mum, father: dad };
      }
    }

    // Top up using the global ranking if quotas under-allocated due to
    // rounding or empty species. Quotas should sum to count; the cap above
    // guarantees they can never exceed the requested batch (Issue #4202).
    for (let i = allocated; i < count; i++) {
      if (work?.abandoned()) return;
      const pair = this.selectParentPair(
        populationRanking,
        config,
        stats,
        fatherCache,
        work,
      );
      if (pair) yield pair;
    }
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
   * Yields to deadline timers before `Offspring.breed()`. It also:
   * - Calls discover() to apply memetic knowledge from the mother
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
          geneticCompatibilityThreshold: config.geneticCompatibilityThreshold,
          forwardOnly: config.feedbackLoop !== true,
          subPhaseAccumulator: acc,
          onStage: (stage) => work?.report(stage, mother),
        },
      );

      if (child && !child.memetic) {
        discover(mother, child);
      }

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
