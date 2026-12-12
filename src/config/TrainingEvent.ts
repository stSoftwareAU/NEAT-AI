/**
 * TrainingEvent.ts - Structured event types for training lifecycle logging.
 *
 * Issue #1615: Defines a discriminated union of training lifecycle events
 * that can be emitted via the optional `onTrainingEvent` callback in
 * NeatOptions. Events are fire-and-forget with zero cost when no callback
 * is registered.
 */

import type { MutationOperatorReport } from "@neat/MutationOperatorReport.ts";

/**
 * Sub-phase timing breakdown within the breeding phase.
 *
 * Issue #2284: Finer-grained instrumentation within `ParallelBreeding`
 * and `Offspring.breed()` to measure where time is spent within the
 * dominant breeding bottleneck (50–60% of wall-clock time).
 *
 * Times are aggregated across all offspring produced in a generation.
 */
export interface BreedingSubPhaseTiming {
  /** Time spent selecting parent pairs via FitnessRanking in ms. */
  readonly parentSelectionMs: number;
  /** Time spent computing genetic compatibility in ms. */
  readonly geneticCompatibilityMs: number;
  /** Time spent on genome alignment and crossover (neuron map building, population) in ms. */
  readonly alignmentCrossoverMs: number;
  /** Time spent in sortNeurons() dependency-aware ordering in ms. */
  readonly sortNeuronsMs: number;
  /** Time spent building batch connections with dedup in ms. */
  readonly batchConnectionMs: number;
  /** Time spent on post-breeding topology repair (forward-only, UUID uniqueness) in ms. */
  readonly postBreedingRepairMs: number;
  /** Number of offspring successfully produced. */
  readonly offspringCount: number;
}

/**
 * Snapshot of worker utilisation captured at a phase boundary.
 *
 * Issue #2312: Measures how many workers were active vs idle during each
 * evolution phase, providing the data needed to understand low CPU usage
 * in production clusters.
 */
export interface WorkerUtilisationSnapshot {
  /** Number of fast-pool workers that were active (busy) during the phase. */
  readonly fastActive: number;
  /** Total number of fast-pool workers. */
  readonly fastTotal: number;
  /** Fast-pool utilisation as a percentage (0–100). */
  readonly fastUtilisationPct: number;
  /** Number of heavy-pool workers that were active (busy) during the phase. */
  readonly heavyActive: number;
  /** Total number of heavy-pool workers. */
  readonly heavyTotal: number;
  /** Heavy-pool utilisation as a percentage (0–100). */
  readonly heavyUtilisationPct: number;
}

/**
 * Per-phase worker utilisation breakdown for a single generation.
 *
 * Issue #2312: Records a utilisation snapshot at the start and end of each
 * phase so callers can see which phases leave workers idle.
 */
export interface PhaseWorkerUtilisation {
  /** Worker utilisation during the fitness evaluation phase. */
  readonly fitness?: WorkerUtilisationSnapshot;
  /** Worker utilisation during the breeding phase. */
  readonly breeding?: WorkerUtilisationSnapshot;
  /** Worker utilisation during the sort phase (main thread only). */
  readonly sort?: WorkerUtilisationSnapshot;
  /** Worker utilisation during the write-scores phase (main thread only). */
  readonly writeScores?: WorkerUtilisationSnapshot;
  /** Worker utilisation during the speciation phase (main thread only). */
  readonly speciation?: WorkerUtilisationSnapshot;
  /** Worker utilisation during the mutation phase (main thread only). */
  readonly mutation?: WorkerUtilisationSnapshot;
  /** Worker utilisation during the de-duplication phase. */
  readonly deduplication?: WorkerUtilisationSnapshot;
  /** Worker utilisation during the WASM pre-warming phase. */
  readonly preWarm?: WorkerUtilisationSnapshot;
  /** Overall estimated CPU utilisation for the generation (0–100). */
  readonly overallCpuUtilisationPct?: number;
}

/**
 * Per-phase timing breakdown for a single generation.
 *
 * Issue #2239: Lightweight timing diagnostics to identify slow phases
 * in the evolution loop. Only populated when instrumentation is active.
 */
export interface GenerationPhaseTiming {
  /** Time spent on fitness evaluation (neat.fitness.calculate) in ms. */
  readonly fitnessMs: number;
  /** Time spent on parallel breeding (parallelBreeding.breedBatch) in ms. */
  readonly breedingMs: number;
  /**
   * Actual worker/breeding duration in ms, measured from when breedBatch()
   * was called to when its promise resolved.
   * Issue #2323: Distinguishes pure crossover/alignment cost from the
   * wall-clock breedingMs which includes overlapped main-thread work.
   */
  readonly breedingWorkerMs?: number;
  /**
   * Main-thread work done concurrently with worker breeding in ms.
   * Issue #2323: Captures result processing, plateau detection, MCMC
   * configuration, and mutator/deduplicator setup that run while workers
   * breed. This is the overlap duration before the breeding await.
   */
  readonly mainThreadOverlapMs?: number;
  /** Time spent processing completed training/discovery results in ms. */
  readonly resultProcessingMs: number;
  /** Total time for the entire evolve() call in ms. */
  readonly totalMs: number;
  /**
   * Time spent on proactive memory monitoring and cache eviction in ms.
   * Issue #2263: Pre-fitness eviction reduces GC pressure during fitness.
   */
  readonly memoryEvictionMs?: number;
  /**
   * Time spent writing checkpoint files (writeCreatures) in ms.
   * Issue #2251: Present only when a checkpoint ran that generation.
   */
  readonly checkpointWriteMs?: number;
  /**
   * Time spent writing score files to the experiment store in ms.
   * Issue #2274: Per-creature synchronous file I/O every generation.
   */
  readonly writeScoresMs?: number;
  /**
   * Time spent mutating the offspring population in ms.
   * Issue #2274: Sequential iteration over newPopulation in Mutator.mutate().
   */
  readonly mutationMs?: number;
  /**
   * Time spent on single-pass de-duplication of the combined population in ms.
   * Issue #2274: Bloom filter + Set-based dedup with optional replacement breeding.
   */
  readonly deduplicationMs?: number;
  /**
   * Time spent on speciation (Genus.addCreature) in ms.
   * Issue #2274: Assigns each creature to a species for breeding selection.
   */
  readonly speciationMs?: number;
  /**
   * Time spent sorting creatures by score in ms.
   * Issue #2274: O(n log n) sort after fitness evaluation.
   */
  readonly sortMs?: number;
  /**
   * Sub-phase timing breakdown within the breeding phase.
   * Issue #2284: Identifies which sub-operation within breeding is the hotspot.
   */
  readonly breedingSubPhases?: BreedingSubPhaseTiming;
  /**
   * Time spent pre-warming the WASM compilation cache in ms.
   * Issue #2287: Pre-computes topology hashes and pre-compiles WASM templates
   * for unique topologies before the next generation's fitness evaluation.
   */
  readonly preWarmMs?: number;
  /**
   * Wall-clock time saved by overlapping independent phases in ms.
   * Issue #2314: When phases run concurrently (breeding + result processing,
   * dedup + pre-warming), individual phase durations sum to more than totalMs.
   * This field captures the overlap so consumers can reconcile the difference.
   */
  readonly pipelineOverlapMs?: number;
  /**
   * Per-phase worker utilisation breakdown.
   * Issue #2312: Shows how many workers were active during each evolution phase,
   * exposing where workers sit idle and guiding concurrency improvements.
   */
  readonly workerUtilisation?: PhaseWorkerUtilisation;
}

/**
 * Compact throughput counters for a single generation.
 *
 * Issue #2330: Makes it possible to reason about *why* a generation is slow
 * without relying on coarse external signals (host CPU %, load average). All
 * fields are cheap aggregates — no per-creature logging in hot paths — so
 * enabling them has negligible cost.
 *
 * Metric definitions (field-by-field):
 *
 * - `wallClockMs`: Total wall-clock duration of the generation in ms.
 *   Matches `phaseTiming.totalMs` and is repeated here for convenience when
 *   consumers work with a flat throughput object.
 *
 * - `nonFitnessMs`: Wall-clock milliseconds spent outside `fitnessMs`
 *   (breeding, mutation, dedup, sort, writeScores, speciation, pre-warming,
 *   checkpoint writes, etc.). Quantifies overhead beyond the actual
 *   evaluation work. Equals `max(0, wallClockMs - fitnessMs)`.
 *
 * - `generationsPerHour`: Instantaneous throughput projected from this
 *   generation, computed as `3_600_000 / wallClockMs` when `wallClockMs > 0`.
 *   Useful for capacity planning and comparing tuning experiments.
 *
 * - `fastBusyMs`: Aggregate worker-milliseconds that fast-pool workers spent
 *   executing tasks during this generation. Summed across all fast workers.
 *
 * - `fastIdleMs`: Approximate worker-milliseconds that fast-pool workers
 *   were idle during this generation. Computed as
 *   `max(0, fastWorkerCount × wallClockMs - fastBusyMs)`. High values
 *   indicate the fast pool is under-utilised.
 *
 * - `fastQueueMaxDepth`: Peak observed number of pending tasks queued for
 *   the fast pool during this generation. Captured at fitness-start and
 *   breeding-start. A depth greater than `fastWorkerCount` means tasks had
 *   to wait.
 *
 * - `fastWaitMs`: Approximate cumulative time that fast-pool tasks spent
 *   waiting for a free worker in ms. Uses a FIFO uniform-task-duration
 *   model: `fastWaitMs ≈ fastBusyMs × (depth - workers) / (2 × depth)`
 *   when `depth > workers`, else 0. This is an *approximate* signal for
 *   queue back-pressure, not an exact per-task measurement.
 *
 * - `heavyBusyMs`: Aggregate worker-milliseconds heavy-pool workers spent
 *   executing tasks (discovery, training) during this generation.
 *
 * - `heavyIdleMs`: Approximate heavy-pool idle worker-milliseconds,
 *   computed analogously to `fastIdleMs`. When the pool is not partitioned
 *   (`threads <= 2`), the heavy and fast pools share workers, so these
 *   counters may reflect the same underlying handlers.
 *
 * - `heavyQueueMaxDepth`: Peak observed backlog of heavy-pool tasks
 *   (`discoveryInProgress.size + trainingInProgress.size`) during this
 *   generation.
 *
 * - `heavyWaitMs`: Approximate cumulative heavy-pool task wait time in ms,
 *   using the same FIFO model as `fastWaitMs`.
 *
 * - `scoredCreatureCount` (Issue #2424): Number of unique creatures that had
 *   their fitness evaluated and score computed this generation. Excludes
 *   cached duplicates (scored by UUID copy), because those do not exercise
 *   the scorer hot path.
 *
 * - `scorerMs` (Issue #2424): Aggregate main-thread wall time in ms spent
 *   inside `calculateScore()` during the fitness phase. This isolates the
 *   scorer cost from worker evaluation and lets operators see whether the
 *   main thread is the bottleneck across different hardware.
 *
 * - `creaturesPerSec` (Issue #2424): End-to-end scoring throughput in
 *   creatures per second, derived from `scoredCreatureCount / fitnessMs`.
 *   Zero when either counter is zero. This is the top-line metric that
 *   lets callers compare batch mode gains across machines.
 */
export interface GenerationThroughputMetrics {
  /** Total wall-clock duration of this generation in ms. */
  readonly wallClockMs: number;
  /**
   * Wall-clock time spent outside the fitness phase (ms).
   * Equals `max(0, wallClockMs - phaseTiming.fitnessMs)`.
   */
  readonly nonFitnessMs: number;
  /**
   * Instantaneous throughput projection: `3_600_000 / wallClockMs` when
   * `wallClockMs > 0`, else `0`.
   */
  readonly generationsPerHour: number;
  /** Aggregate worker-ms fast-pool workers were executing tasks. */
  readonly fastBusyMs: number;
  /** Approximate fast-pool idle worker-ms (capacity minus busy). */
  readonly fastIdleMs: number;
  /** Peak observed fast-pool pending-task count this generation. */
  readonly fastQueueMaxDepth: number;
  /** Approximate cumulative fast-pool task wait time (ms). */
  readonly fastWaitMs: number;
  /** Aggregate worker-ms heavy-pool workers were executing tasks. */
  readonly heavyBusyMs: number;
  /** Approximate heavy-pool idle worker-ms (capacity minus busy). */
  readonly heavyIdleMs: number;
  /** Peak observed heavy-pool in-flight task count this generation. */
  readonly heavyQueueMaxDepth: number;
  /** Approximate cumulative heavy-pool task wait time (ms). */
  readonly heavyWaitMs: number;
  /**
   * Number of unique creatures scored this generation (Issue #2424).
   * Excludes cached duplicates resolved via UUID copy.
   */
  readonly scoredCreatureCount: number;
  /**
   * Aggregate main-thread wall time spent inside `calculateScore()` during
   * the fitness phase, in ms (Issue #2424).
   */
  readonly scorerMs: number;
  /**
   * End-to-end scoring throughput in creatures per second (Issue #2424).
   * `scoredCreatureCount * 1000 / fitnessMs` when both are positive, else 0.
   */
  readonly creaturesPerSec: number;
  /**
   * Issue #2523: Number of corrupt parent candidates skipped during the
   * breed phase of this generation. Non-zero values indicate upstream
   * producer corruption that the breeding loop tolerated by trying the
   * next-best candidate. `0` is the steady-state expectation.
   */
  readonly corruptParentSkips: number;
}

/**
 * Emitted when a generation completes evaluation and selection.
 */
export interface GenerationCompleteEvent {
  readonly kind: "generation_complete";
  /** ISO-8601 timestamp when the event was emitted. */
  readonly timestamp: string;
  /** The generation number (1-based). */
  readonly generation: number;
  /** The best fitness score in this generation. */
  readonly bestFitness: number;
  /**
   * The average fitness score across the population. Always a finite number;
   * computed for every generation independent of the `verbose` flag (Issue
   * #2753).
   */
  readonly averageFitness: number;
  /** Current population size. */
  readonly populationSize: number;
  /**
   * Mean neuron count (input + hidden + output) across the population after
   * this generation. Always a finite number (`0` for an empty population).
   *
   * Issue #3402: the GRQ-19 OOM memprofile line carried `avg_neurons=0`, so a
   * heap that ballooned within one generation could not be attributed to
   * runaway topology. Surfacing the real average closes that diagnostic gap.
   */
  readonly averageNeurons: number;
  /**
   * Mean synapse count across the population after this generation. Always a
   * finite number (`0` for an empty population). Issue #3402 — see
   * {@link GenerationCompleteEvent.averageNeurons}.
   */
  readonly averageSynapses: number;
  /** Time elapsed for this generation in milliseconds. */
  readonly elapsedMs: number;
  /**
   * Per-phase timing breakdown for this generation.
   * Issue #2239: Identifies which phase of evolution consumed the most time.
   */
  readonly phaseTiming: GenerationPhaseTiming;
  /**
   * Compact throughput metrics for this generation.
   * Issue #2330: Wall-clock, worker busy/idle, and approximate queue
   * depth/wait counters that explain *why* a generation is fast or slow.
   */
  readonly throughput?: GenerationThroughputMetrics;
  /**
   * Issue #2947: Lineage-accumulated warm-up generation counter — the single
   * source of truth for how many generations this lineage has evolved across
   * **all** runs (see `Neat.currentGeneration`). Lets dashboards chart the
   * counter climbing across runs and alert if it is flat or resetting.
   *
   * Present only when seed warm-up is configured (`warmupGenerations > 0`);
   * absent once warm-up is not in play, keeping zero overhead consistent with
   * the #2903 design goal.
   */
  readonly currentGeneration?: number;
  /**
   * Issue #2947: Whether the seed warm-up structural lock is currently active
   * (derived from `warmupGenerations` and `currentGeneration`). `true` while
   * warming, `false` once the warm-up window has elapsed.
   *
   * Present only when seed warm-up is configured (`warmupGenerations > 0`).
   */
  readonly warmupLockActive?: boolean;
  /**
   * Issue #3263: canonical squash name → count across the population after this
   * generation. Diagnostic telemetry for the opt-in squash-budget experiment;
   * present on every `generation_complete` event.
   */
  readonly squashHistogram?: Readonly<Record<string, number>>;
  /**
   * Issue #3971: per-operator mutation outcome telemetry for this generation.
   * Rides the existing generation event rather than opening a new output
   * channel; always present once evolution has run a mutation phase.
   */
  readonly mutationOperators?: MutationOperatorReport;
}

/**
 * Emitted when the plateau detector identifies fitness stagnation.
 */
export interface PlateauDetectedEvent {
  readonly kind: "plateau_detected";
  /** ISO-8601 timestamp when the event was emitted. */
  readonly timestamp: string;
  /** The generation number when the plateau was detected. */
  readonly generation: number;
  /** Number of consecutive generations on the plateau. */
  readonly stagnationCount: number;
  /** The configured plateau detection window size. */
  readonly plateauThreshold: number;
  /** The current improvement rate (may be null if insufficient data). */
  readonly improvementRate: number | null;
  /** The mutation multiplier being applied in response to stagnation. */
  readonly mutationMultiplier: number;
}

/**
 * Emitted when a discovery (structural evolution) operation completes.
 */
export interface DiscoveryCompleteEvent {
  readonly kind: "discovery_complete";
  /** ISO-8601 timestamp when the event was emitted. */
  readonly timestamp: string;
  /**
   * Outcome of the discovery operation.
   *
   * - `"improved"` — discovery found and applied an improvement.
   * - `"no_change"` — discovery's analysis ran to completion (or the result
   *   predates `analysisOutcome`) and found no improvement.
   * - `"timeout"` — discovery exceeded its wall-clock budget.
   * - `"heap_critical_skip"` (Issue #2737) — the analysis phase was skipped
   *   because the V8 heap was at MemoryMonitor CRITICAL pressure at the
   *   analysis-extension boundary. The recording phase completed but no
   *   structural search was performed; callers should treat this as a
   *   surfaced warning that memory pressure prevented analysis, not as
   *   evidence that no structural improvement exists.
   * - `"analysis_incomplete"` (Issue #4245) — the analysis phase was skipped
   *   or cut short (the discover result's `analysisOutcome` is present and
   *   not `completed`: for example the recording failed, record coverage was
   *   too low, discovery was unavailable, or the analysis stalled or hit its
   *   deadline) and no improvement was found; treat it as a surfaced
   *   operational warning, not evidence that no structural improvement
   *   exists.
   */
  readonly outcome:
    | "improved"
    | "no_change"
    | "timeout"
    | "heap_critical_skip"
    | "analysis_incomplete";
  /** Number of discovery candidates that were evaluated. */
  readonly candidateCount: number;
  /** Time elapsed for the discovery operation in milliseconds. */
  readonly elapsedMs: number;
}

/**
 * Emitted when memory pressure triggers cache eviction.
 */
export interface MemoryPressureEvent {
  readonly kind: "memory_pressure";
  /** ISO-8601 timestamp when the event was emitted. */
  readonly timestamp: string;
  /** Heap memory used in bytes. */
  readonly heapUsed: number;
  /** Heap memory limit in bytes. */
  readonly heapLimit: number;
  /** Whether cache entries were evicted. */
  readonly evicted: boolean;
  /** The pressure level that triggered the event. */
  readonly pressureLevel: "warning" | "critical";
}

/**
 * Per-species summary emitted on the training event payload.
 *
 * Issue #2452: Foundational telemetry for fitness sharing. Each entry
 * captures the rolling statistics for a single species.
 */
export interface SpeciesSummaryEntry {
  /** Stable species key (UUID). */
  readonly speciesKey: string;
  /** Number of creatures currently in the species. */
  readonly size: number;
  /** Best raw fitness across the species's members. */
  readonly bestRawFitness: number;
  /** Arithmetic mean raw fitness across the species's members. */
  readonly meanRawFitness: number;
  /**
   * Adjusted (fitness-shared) fitness: best raw fitness divided by
   * species size. For a species of size 1, equals raw fitness.
   */
  readonly adjustedFitness: number;
}

/**
 * Emitted when species counts are adjusted during evolution.
 */
export interface SpeciesAdjustedEvent {
  readonly kind: "species_adjusted";
  /** ISO-8601 timestamp when the event was emitted. */
  readonly timestamp: string;
  /** The current number of species in the population. */
  readonly speciesCount: number;
  /** The genetic compatibility threshold used for speciation. */
  readonly compatibilityThreshold: number;
  /**
   * Per-species rolling statistics computed once per generation as part
   * of speciation. Issue #2452: foundational telemetry for fitness
   * sharing, species stagnation tracking, and diversity-aware MCMC.
   * Optional so that hand-constructed test events without statistics
   * remain valid; production emits this for every speciation event.
   */
  readonly speciesSummary?: readonly SpeciesSummaryEntry[];
}

/**
 * Emitted when adaptive population sizing adjusts the effective population size.
 *
 * Issue #2316: Reports population size changes driven by diversity-based
 * adaptive sizing and/or the worker-aware minimum floor. Only emitted when
 * the effective size actually changes from the previous generation.
 */
export interface PopulationResizedEvent {
  readonly kind: "population_resized";
  /** ISO-8601 timestamp when the event was emitted. */
  readonly timestamp: string;
  /** The previous effective population size. */
  readonly previousSize: number;
  /** The new effective population size. */
  readonly newSize: number;
  /** The configured base population size. */
  readonly baseSize: number;
  /**
   * The reason for the size change:
   * - "low_diversity": population grew because diversity was below threshold.
   * - "high_diversity_plateau": population shrank due to high diversity + plateau.
   * - "worker_floor": population increased to meet the worker-aware minimum.
   * - "combined": multiple factors contributed to the change.
   */
  readonly reason:
    | "low_diversity"
    | "high_diversity_plateau"
    | "worker_floor"
    | "combined";
}

/**
 * Emitted whenever `scheduleTraining` declines to dispatch a training task
 * because of the no-progress guards (Issue #3779).
 *
 * The per-skip log line is `verbose`-only, so this event (plus the
 * `trainingOutcomes` totals on the `evolve*` result) is how a run-end summary
 * sees skipped dispatches without turning verbose logging on.
 */
export interface TrainingSkippedEvent {
  readonly kind: "training_skipped";
  /** ISO-8601 timestamp when the event was emitted. */
  readonly timestamp: string;
  /** UUID of the creature whose training dispatch was skipped. */
  readonly uuid: string;
  /**
   * Why the dispatch was skipped:
   * - "creature_regressions": this creature's own consecutive-regression
   *   streak reached `skipTrainingAfterConsecutiveRegressions` (#2382).
   * - "population_no_progress": the whole population's consecutive
   *   no-progress streak reached `skipTrainingAfterPopulationNoProgress`.
   * - "population_regressions": the whole population's consecutive
   *   **regression** streak reached `skipTrainingAfterPopulationRegressions`
   *   (GRQ #4717) — a stricter signal, cleared by a no-change.
   */
  readonly reason:
    | "creature_regressions"
    | "population_no_progress"
    | "population_regressions";
  /** The configured threshold that tripped. */
  readonly threshold: number;
  /**
   * The streak that met the threshold: per-creature regressions,
   * population-wide no-progress, or population-wide regressions, according to
   * `reason`.
   */
  readonly consecutiveNoProgress: number;
  /** Cumulative skipped dispatches for the run, including this one. */
  readonly totalSkipped: number;
}

/**
 * Emitted by `Creature.evolveRL()` at each milestone generation when the
 * caller opts in via `EvolveRLOptions.statistics === true` (Issue #2629).
 *
 * The schedule is geometric — `1, 2, 5, 10, 20, 50, 100, 200, 500, 1000`
 * followed by powers of ten beyond `1000`. See `EvolveRLStatistics.ts` for
 * the predicate, payload field semantics, and rationale.
 */
export interface EvolveRLMilestoneEvent {
  readonly kind: "evolverl_milestone";
  /** ISO-8601 timestamp when the event was emitted. */
  readonly timestamp: string;
  /** 1-based generation counter that just completed. */
  readonly generation: number;
  /** Best creature's mean return across the per-generation seed set. */
  readonly bestScore: number;
  /** Best creature's neuron count (input + hidden + output). */
  readonly bestNeurons: number;
  /** Best creature's synapse count. */
  readonly bestSynapses: number;
  /** Mean `step()` count across every episode in this generation. */
  readonly meanEpisodeSteps: number;
  /** Wall-clock duration of this generation in milliseconds. */
  readonly generationWallClockMs: number;
}

/**
 * Discriminated union of all training lifecycle events.
 *
 * Use the `kind` field to narrow the type:
 * ```ts
 * function handler(event: TrainingEvent) {
 *   switch (event.kind) {
 *     case "generation_complete":
 *       console.log(`Gen ${event.generation}: ${event.bestFitness}`);
 *       break;
 *     case "plateau_detected":
 *       console.log(`Stagnation for ${event.stagnationCount} generations`);
 *       break;
 *   }
 * }
 * ```
 */
export type TrainingEvent =
  | GenerationCompleteEvent
  | PlateauDetectedEvent
  | DiscoveryCompleteEvent
  | MemoryPressureEvent
  | SpeciesAdjustedEvent
  | PopulationResizedEvent
  | TrainingSkippedEvent
  | EvolveRLMilestoneEvent;

/**
 * Callback type for receiving structured training lifecycle events.
 *
 * Issue #1615: When registered via `onTrainingEvent` in NeatOptions,
 * this callback is invoked for each lifecycle event. The callback
 * should be non-blocking; exceptions thrown by the callback are
 * silently caught to avoid disrupting the training loop.
 */
export type TrainingEventCallback = (event: TrainingEvent) => void;
