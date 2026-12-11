import { generationCheckpoint } from "@neat/GenerationCheckpoint.ts";
import { Creature } from "../../mod.ts";
import { recordLineage } from "@archive/CreatureLineage.ts";
import { Offspring } from "@architecture/Offspring.ts";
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

/**
 * The branch passes an `abandoned()` probe; Develop passes an `EvolutionWork`.
 * Both contracts are supported: each keeps the cooperative boundary it expects.
 */
type BreedingWork = EvolutionWork | (() => boolean);

function splitWork(workOrAbandoned?: BreedingWork): {
  work?: EvolutionWork;
  abandoned?: () => boolean;
} {
  return typeof workOrAbandoned === "function"
    ? { abandoned: workOrAbandoned }
    : { work: workOrAbandoned };
}

function continueOrCheckpoint(
  work: EvolutionWork | undefined,
  abandoned: (() => boolean) | undefined,
): Promise<boolean> {
  // generationCheckpoint is the branch's exact boundary (check, timer turn,
  // check); continueEvolution is Develop's, with the caller's own yield.
  return abandoned ? generationCheckpoint(abandoned) : continueEvolution(work);
}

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
 *    or serially on the main thread with a cooperative boundary (fallback)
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
   * 3. Filters out failed breeding attempts
   *
   * @param count - Number of offspring to attempt to breed
   * @param speciesQuotas - Optional Issue #2453 quota map. When provided,
   *   mothers are drawn from each species in proportion to its quota
   *   (using a per-species FitnessRanking) instead of from a single global
   *   ranking. The total of `speciesQuotas.values()` should equal `count`.
   * @returns Array of valid offspring creatures
   */
  async breedBatch(
    count: number,
    speciesQuotas?: ReadonlyMap<string, number>,
    workOrAbandoned?: BreedingWork,
  ): Promise<Creature[]> {
    const { work, abandoned } = splitWork(workOrAbandoned);
    const isAbandoned = () =>
      abandoned ? abandoned() : (work?.abandoned() ?? false);
    if (count <= 0 || isAbandoned()) {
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
      abandoned,
    );

    // Step 1 and 2: Select and create offspring
    let results: (Creature | undefined)[];

    if (this.workers && this.workers.length > 0) {
      // Use worker pool for true parallelism
      // Issue #2324: Workers now capture sub-phase timing and return it
      // in the response. The main thread aggregates these into the accumulator.
      results = await this.breedWithWorkers(
        parentPairs,
        config,
        acc,
        work,
        abandoned,
      );
    } else {
      // Fallback to main thread: breed one pair at a time.
      // A cooperative boundary gives deadline timers a turn before each
      // parent selection and crossover.
      results = [];
      for (;;) {
        // deno-lint-ignore no-await-in-loop
        if (!await continueOrCheckpoint(work, abandoned)) break;
        work?.report(
          "parent-selection",
          undefined,
          `${results.length + 1}/${count}`,
        );
        const selectStartMs = Date.now();
        const step = parentPairs.next();
        acc.parentSelectionMs += Date.now() - selectStartMs;
        if (step.done) break;
        const pair = step.value;
        if (!pair) continue;
        // deno-lint-ignore no-await-in-loop
        const child = await this.breedSingle(
          pair.mother,
          pair.father,
          config,
          acc,
          work,
          abandoned,
        );
        if (isAbandoned()) {
          child?.dispose();
          break;
        }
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

    if (isAbandoned()) {
      for (const child of results) child?.dispose();
      return [];
    }

    // Step 3: Filter out failed breeding attempts (undefined results)
    const offspring: Creature[] = [];
    for (const child of results) {
      if (child) {
        offspring.push(child);
      }
    }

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
   * @returns Array of offspring creatures (undefined for failures)
   */
  private async breedWithWorkers(
    parentPairs: Generator<ParentPair | undefined>,
    config: NeatConfig,
    acc: BreedingSubPhaseAccumulator,
    work?: EvolutionWork,
    abandoned?: () => boolean,
  ): Promise<(Creature | undefined)[]> {
    const workers = this.workers!;
    const results: (Creature | undefined)[] = [];
    let resultIndex = 0;
    const isAbandoned = () =>
      abandoned ? abandoned() : (work?.abandoned() ?? false);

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
        if (abandoned) {
          // Branch contract: every pull gets a timer checkpoint.
          // deno-lint-ignore no-await-in-loop
          if (!await generationCheckpoint(abandoned)) break;
        } else if (firstPull) {
          firstPull = false;
          if (work?.abandoned()) break;
        } else {
          // deno-lint-ignore no-await-in-loop
          if (!await continueEvolution(work)) break;
        }
        work?.report("parent-selection");
        const selectStartMs = Date.now();
        const step = parentPairs.next();
        acc.parentSelectionMs += Date.now() - selectStartMs;
        if (step.done) break;
        const pair = step.value;
        if (!pair) continue;

        const currentIndex = resultIndex++;

        try {
          if (isAbandoned()) break;
          work?.report(
            "breeding-serialisation",
            pair.mother,
            String(currentIndex + 1),
          );
          // Each worker must await sequentially to implement work-stealing:
          // a worker finishes one task before grabbing the next from the queue.
          // deno-lint-ignore no-await-in-loop
          const response = await worker.breed(
            pair.mother,
            pair.father,
            config.geneticCompatibilityThreshold,
            config.feedbackLoop !== true, // forwardOnly
          );

          if (isAbandoned()) break;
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
            // Issue #3929: remember the lineage off-creature, for archive
            // provenance. A WeakMap entry — nothing is serialised or exported.
            recordLineage(child, pair.mother, pair.father);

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
   * Each selection attempt yields a pair or undefined. Each
   * father is a freshly materialised Creature copy, so building the whole
   * batch up front kept every copy alive until the batch finished.
   *
   * @param populationRanking - Pre-computed global ranking (used by legacy
   *   path and as a fallback when a quota-target species is missing).
   * @param config - NEAT configuration
   * @param count - Total mothers requested
   * @param speciesQuotas - Optional per-species quota map
   * @yields One result per attempt, so failed selections also yield to the deadline
   */
  private *parentPairSource(
    populationRanking: FitnessRanking,
    config: NeatConfig,
    count: number,
    speciesQuotas?: ReadonlyMap<string, number>,
    stats?: BreedSelectionStats,
    fatherCache?: FatherSelectionCache,
    work?: EvolutionWork,
    abandoned?: () => boolean,
  ): Generator<ParentPair | undefined> {
    const isAbandoned = () =>
      abandoned ? abandoned() : (work?.abandoned() ?? false);
    if (!speciesQuotas || speciesQuotas.size === 0) {
      for (let i = 0; i < count; i++) {
        if (isAbandoned()) return;
        const pair = this.selectParentPair(
          populationRanking,
          config,
          stats,
          fatherCache,
          work,
        );
        yield pair;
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
        if (isAbandoned()) return;
        const mum = selectParent(speciesRanking, config);
        if (!mum) {
          yield undefined;
          continue;
        }
        let dad: Creature | undefined;
        try {
          dad = findFather(mum, this.genus, config, stats, fatherCache, work);
        } catch (error) {
          if (error instanceof BreedExhaustionError) {
            yield undefined;
            continue;
          }
          throw error;
        }
        yield dad ? { mother: mum, father: dad } : undefined;
      }
    }

    // Top up using the global ranking if quotas under-allocated due to
    // rounding or empty species. Quotas should sum to count; the cap above
    // guarantees they can never exceed the requested batch (Issue #4202).
    for (let i = allocated; i < count; i++) {
      if (isAbandoned()) return;
      const pair = this.selectParentPair(
        populationRanking,
        config,
        stats,
        fatherCache,
        work,
      );
      yield pair;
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
   * Applies memetic knowledge from the mother after a successful breed.
   *
   * A cooperative boundary runs before `Offspring.breed()`; it also:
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
    abandoned?: () => boolean,
  ): Promise<Creature | undefined> {
    if (!await continueOrCheckpoint(work, abandoned)) return undefined;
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
      // Issue #3929: off-creature lineage for archive provenance.
      if (child) recordLineage(child, mother, father);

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
