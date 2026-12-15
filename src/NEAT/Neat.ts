/**
 * Neat.ts - Central class for the NEAT algorithm.
 *
 * Issue #1599: Refactored from 1,312 lines into a ~420-line facade.
 * Responsibilities are delegated to focused modules in src/neat/:
 * - NeatEvolution.ts   - Core evolution loop
 * - NeatScheduling.ts  - Discovery and training task scheduling
 */

import { ensureDirSync } from "@std/fs";
import { blue } from "@std/fmt/colors";
import { format } from "@std/fmt/duration";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { DeDuplicator } from "@architecture/DeDuplicator.ts";
import { Fitness } from "@architecture/Fitness.ts";
import { AdaptiveFineTuneTracker } from "@blackbox/AdaptiveFineTuneTracker.ts";
import { Breed } from "@breed/Breed.ts";
import { createNeatConfig, type NeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import type {
  ResponseData,
  WorkerHandler,
} from "@multithreading/workers/WorkerHandler.ts";
import { WorkerPool } from "@multithreading/WorkerPool.ts";
import type { CrisprInterface } from "@reconstruct/CRISPR.ts";
import { Genus } from "@neat/Genus.ts";
import {
  computeHardDeadlineTS,
  type EvolveTerminationReason,
  shouldAbandonInFlight,
} from "@neat/HardDeadline.ts";
import type { EventLoopWatchdogPhase } from "@neat/EventLoopWatchdog.ts";
import {
  createCooperativeYield,
  type EvolutionWork,
} from "@neat/EvolutionWork.ts";
import { Mutator } from "@neat/Mutator.ts";
import { MCMCState } from "@neat/MCMCState.ts";
import { MutationOperatorTelemetry } from "@neat/MutationOperatorTelemetry.ts";
import { EvaluationArchive } from "@archive/EvaluationArchive.ts";
import { TrainingGainLog } from "@archive/TrainingGainLog.ts";
import { EvolutionControl } from "@neat/EvolutionControl.ts";
import { PreSelection } from "@neat/PreSelection.ts";
import { createOffspringScreen } from "@neat/OffspringScreen.ts";
import { PlateauDetector } from "@neat/PlateauDetector.ts";
import { RandomImmigrants } from "@neat/RandomImmigrants.ts";
import { SpeciesPlateauDetector } from "@neat/SpeciesPlateauDetector.ts";
import { TrainingRegressionTracker } from "@neat/TrainingRegressionTracker.ts";
import type { TrainingTaskHandle } from "@neat/TrainingTaskHandle.ts";
import { SquashEffectivenessTracker } from "@neat/SquashEffectivenessTracker.ts";
import {
  type DiscoveryReplayDirResult,
  DiscoveryReplayQueue,
} from "@neat/DiscoveryReplayQueue.ts";
import { getLogger } from "@utils/Logger.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import {
  isPastTrainingDeadline,
  TRAINING_TASK_WATCHDOG_GRACE_MS,
} from "@neat/PerTaskTrainingTimeout.ts";
import { configureSharedSubnetworkIndex } from "@discovery/SubnetworkHashIndex.ts";
import {
  isSeedWarmupStructuralLockActive,
  readCurrentGenerationFromCreature,
  readWarmupGenerationsFromCreature,
} from "@architecture/CreatureFactory.ts";
import { finaliseExactZero } from "@wasm/WasmCompactCreature.ts";

// Extracted modules
import * as evolution from "@neat/NeatEvolution.ts";
import type { EvolveResult } from "@neat/NeatEvolution.ts";
import * as scheduling from "@neat/NeatScheduling.ts";

/**
 * Default cap on a single {@link Neat.awaitInFlightTasks} wait, in ms. The
 * effective wait is the smaller of this and the time left before the hard
 * deadline (Issue #2896).
 */
export const AWAIT_IN_FLIGHT_TIMEOUT_MS = 30_000;

/**
 * Issue #4107: the reason in `Training <id> discarded: <reason>` for a merged
 * training result whose generation the hard deadline abandoned.
 */
const DISCARD_REASON_ABANDONED_PAST_HARD_DEADLINE =
  "generation abandoned past the hard deadline";

/**
 * NEAT (NeuroEvolution of Augmenting Topologies) implementation.
 *
 * This class implements the NEAT algorithm for evolving neural networks.
 * NEAT is a genetic algorithm that evolves both the topology and weights
 * of neural networks simultaneously.
 *
 * @example
 * ```ts
 * const neat = new Neat(2, 1, options, workers);
 * const result = await neat.evolve();
 * ```
 */
export class Neat {
  /** Number of input neurons in the networks */
  readonly input: number;
  /** Number of output neurons in the networks */
  readonly output: number;
  /** Configuration settings for the NEAT algorithm */
  readonly config: NeatConfig;
  /** Array of worker handlers for parallel processing */
  readonly workers: WorkerHandler[];
  /**
   * Handlers used for fitness evaluation and parallel breeding (Issue #2244).
   * When the pool is partitioned, this is the fast prefix only — the same
   * threads that never run discovery or training — so breeding does not queue
   * behind long-running heavy work.
   */
  readonly fastWorkerHandlers: WorkerHandler[];
  /** Fitness evaluation system */
  readonly fitness: Fitness;

  /** Timestamp when evolution should end (if timeout is set) */
  readonly endTimeTS: number;
  /**
   * The run's clock (ms since epoch). Anchors {@link endTimeTS} and
   * {@link hardDeadlineTS}, closes fine-tune's admission at the end time, and
   * paces the cooperative yield slices. Production leaves it at `Date.now`;
   * `evolveDir` and `evolveRL` pass `EvolveDirDeps.now`, so a test
   * drives all of them from one injected clock (Issue #4231).
   */
  readonly runNow: () => number;
  /** The injected clock, when one was given; undefined in production. */
  private readonly injectedNow: (() => number) | undefined;
  /**
   * Absolute hard-deadline timestamp — the wall-clock cap past which all
   * in-flight work must be abandoned (Issue #2895). 0 when no timeout is set.
   * Enforcement lands in follow-up sub-issues; this is shared plumbing.
   */
  readonly hardDeadlineTS: number;
  /**
   * Named in-generation phase currently blocking the evolve loop (GRQ #4141).
   * The hard-deadline watchdog reports this name *while* a stall is in
   * progress so `abandoning 0 in-flight task(s)` after the fact is not the
   * only signal. `undefined` when no tracked phase is running.
   */
  inFlightPhase: string | undefined = undefined;
  /**
   * Abort controller for the current {@link inFlightPhase}. Watchdog abort
   * interrupts a stall inside fitness (or another named phase) without
   * killing the process.
   */
  private inFlightAbort: AbortController | undefined = undefined;
  /**
   * Off-main-thread watchdog observer installed by {@link setPhaseObserver}
   * (Issue #4096). `undefined` when no watchdog is armed.
   */
  private phaseObserver:
    | ((phase: EventLoopWatchdogPhase, operation?: string) => void)
    | undefined = undefined;
  /**
   * Why the most recent `evolve*` run stopped (GRQ #4141). Distinguishes
   * graceful over-run self-termination from the T+15 hard-deadline abandon.
   */
  terminationReason: EvolveTerminationReason | undefined = undefined;
  /** Current population of creatures */
  population: Creature[];
  /** Available CRISPR modifications for targeted evolution (read-only after init) */
  readonly CRISPRs: CrisprInterface[];

  /**
   * Current index into the CRISPRs array for round-robin cycling.
   * Issue #1669: Tracks which CRISPR to try next across generations.
   */
  crisprIndex = 0;
  /** Plateau detector for fitness stagnation detection (Issue #1039) */
  readonly plateauDetector: PlateauDetector;

  /**
   * Random-immigrants controller (Issue #2933). Decides when to inject
   * fresh genomes on a detected plateau. OFF by default; only injects when
   * `config.randomImmigrants.enabled`.
   */
  readonly randomImmigrants: RandomImmigrants;

  /**
   * Per-species plateau detector for stagnant-species retirement
   * (Issue #2454). Tracks each species' best raw fitness across
   * generations so stalled species can be halved or dropped from
   * breeding-quota allocation.
   */
  readonly speciesPlateauDetector: SpeciesPlateauDetector;

  /** Issue #2200: MCMC temperature state for Metropolis-Hastings acceptance */
  readonly mcmcState: MCMCState;

  /**
   * Issue #2457: Per-role squash effectiveness tracker.
   *
   * Owned by Neat so the histogram (and pending commits) survive across
   * generations. Passed into each Mutator constructed in `evolve()` so the
   * same tracker drives ModSquash sampling for the entire run.
   */
  readonly squashEffectivenessTracker: SquashEffectivenessTracker;

  /**
   * Issue #3971: Per-operator mutation outcome telemetry. Owned by Neat so
   * pending attributions survive the per-generation Mutator rebuild, and
   * shared with `Fitness` so evaluation wall-clock lands on the operators that
   * produced the creature being evaluated.
   */
  readonly mutationOperatorTelemetry: MutationOperatorTelemetry;

  /**
   * Issue #3929: the run's evaluation archive, or `undefined` when
   * `evaluationArchive.enabled` is false (the default). Owned by Neat so a
   * single append-only file spans the whole run and its per-generation
   * reference creature can be set from the evolution loop.
   */
  readonly evaluationArchive: EvaluationArchive | undefined;

  /**
   * Issue #3934: the run's training-gain log, or `undefined` when
   * `trainingGainLog.enabled` is false (the default). Owned by Neat because a
   * training event spans the scheduler (dispatch) and the worker completion
   * (outcome), which are two different call sites in the same run.
   */
  readonly trainingGainLog: TrainingGainLog | undefined;

  /**
   * Issue #3931: the run's model-management policy — which creatures earn an
   * exact evaluation, and when the cheap path has drifted far enough to be
   * abandoned. Owned by Neat so its canary history and escalation span the
   * whole run rather than a single generation.
   */
  readonly evolutionControl: EvolutionControl;

  /**
   * Issue #3932: the run's offspring pre-selection stage — how large a surplus
   * the breeder is asked for, and which cheap screen cuts it back before
   * anyone pays for a true evaluation. Owned by Neat so a screen that learns
   * from exact scores keeps what it learnt across generations.
   */
  readonly preSelection: PreSelection;

  /** Adaptive fine-tune population tracker (Issue #1323) */
  readonly fineTuneTracker: AdaptiveFineTuneTracker;

  /**
   * Discovery replay queue for non-blocking background replay of cached
   * discoveries against new fittest creatures (Issue #997).
   */
  readonly discoveryReplayQueue: DiscoveryReplayQueue;

  /**
   * Fast worker pool (Issue #2244): same handlers as fitness evaluation.
   * Discovery and training use {@link Neat.heavyWorkerPool} only.
   */
  readonly fastWorkerPool: WorkerPool;

  /**
   * Heavy worker pool (Issue #2244): discovery and training scheduling only.
   * When not partitioned (e.g. `threads <= 2`), this is the same instance as
   * {@link Neat.fastWorkerPool}.
   */
  readonly heavyWorkerPool: WorkerPool;

  /**
   * Alias of {@link Neat.fastWorkerPool} for backwards compatibility (Issue #2244).
   */
  readonly workerPool: WorkerPool;

  /**
   * Current effective population size, adjusted by adaptive population sizing.
   *
   * Issue #2316: Tracks the population size across generations when adaptive
   * sizing is enabled. Initialised to `config.populationSize` and updated
   * each generation by `computeAdaptivePopulationSize()`.
   */
  effectivePopulationSize: number;

  /**
   * Seed warm-up generation count from the initial creature tag.
   * Zero means warm-up is disabled (default behaviour).
   */
  warmupGenerations = 0;

  /**
   * Lineage-accumulated generation count — the single source of truth for how
   * many generations this lineage has evolved across **all** runs, not a
   * per-run counter (Issue #2908).
   *
   * Production runs last ~15 min at ~1 min/generation, so the count must
   * persist across runs to ever reach a `warmupGenerations` of 1440. It is:
   * - seeded monotonically from the saved `currentGeneration` tag at load
   *   (`populatePopulation` folds the tag in via `Math.max`, never lowering it);
   * - strictly ascending during a run (the only mid-run writer is the
   *   per-generation increment at the start of `evolve`);
   * - never reset or lowered by any path.
   *
   * The on-disk tag name remains `currentGeneration`.
   */
  currentGeneration = 0;

  /**
   * Generations this **run** has actually completed (Issue #3940).
   *
   * Distinct from {@link Neat.currentGeneration}, which accumulates across every
   * run of the lineage: this one starts at 0 for each `Neat` instance and is
   * incremented once a generation has been evaluated end to end. It is the
   * floor the hard-deadline cap consults — a run with nothing banked has no
   * winner to return, so the hard-deadline cap never abandons the first
   * generation; generation 1 is bounded instead by its own, larger
   * first-generation bound ({@link abandonWedgedFirstGeneration}, Issue #4053).
   */
  generationsCompleted = 0;

  /**
   * Issue #2947: tracks whether the warm-up → warm structural-lock-lift
   * transition has already been logged this run, so the transition line is
   * emitted at most once. Seeded `true` in `populatePopulation` when the
   * lineage resumes already warm (lock lifted on resume), so only a genuine
   * mid-run lift produces the log line.
   */
  warmupLockLiftLogged = false;

  /**
   * Issue #4267: seeded creatures whose exact-zero finalisation the seed
   * warm-up structural lock deferred.
   *
   * `creatureForDataset` zeroes the synapses from dead inputs but, while the
   * lock is active (Issue #2828), leaves the zeroed edges in place so the seed
   * keeps its trainable topology. This run's seed boundary must not remove them
   * before the lock lifts, so the creatures are remembered here and finalised
   * by {@link finaliseDeferredWarmupSeeds} at the first generation whose lock
   * has been released.
   */
  private warmupDeferredFinalisation: Creature[] = [];

  /** Data directory for discovery replay (Issue #997) */
  dataDir?: string;

  /** Count of critical-level evictions; used to throttle memory log noise (Issue #1565). */
  memoryCriticalEvictionCount?: number;

  /** Count of warning-level evictions; used to throttle memory log noise (Issue #2070). */
  memoryWarningEvictionCount?: number;

  // Scheduling state - accessed by extracted scheduling/evolution modules
  doNotStartMore = false;
  private cleanUpDelayCount = 0;
  additionalGenerationCount = 0;
  private discoveryWaitGenerations = 0;
  private maxDiscoveryWaitGenerations = 0;
  // Issue #2871: bound the finish-up wait for optional training tasks the same
  // way discovery is bounded, so an orphaned (never-settling) training promise
  // can never wedge the run from finalizing and checking in the best creature.
  private trainingWaitGenerations = 0;
  private maxTrainingWaitGenerations = 0;
  // Issue #3166: once the wall-clock deadline passes, grant one bounded grace
  // cycle before force-abandoning in-flight tasks. A worker that hit its own
  // per-task timeout has already returned cooperatively; its result-handling
  // microtask only needs one finish-up cycle (during which
  // `awaitInFlightTasks` drains settled promises) to remove itself. Without the
  // grace, such a task is mislabelled "stuck" and force-abandoned the instant
  // the deadline passes. `false` until the grace has been used for this run.
  private trainingWallClockGraceUsed = false;
  private discoveryWallClockGraceUsed = false;
  trainingInProgress = new Map<string, Promise<void>>();
  /**
   * Issue #3053: per-task absolute wall-clock deadline (epoch ms) for each
   * in-flight training task, keyed by creature UUID. Drives the incremental
   * stuck-task watchdog ({@link abandonStuckTrainingTasks}) so an individual
   * task is abandoned promptly when it overruns its own cap, rather than only
   * in a single batch at the hard deadline. A value of `0` means "no per-task
   * deadline" (the watchdog ignores it).
   */
  trainingDeadlines = new Map<string, number>();
  /**
   * GRQ #4489: the worker request behind each in-flight training task, keyed
   * by creature UUID.
   *
   * Abandoning a task used to mean forgetting it: the maps above were cleared
   * while the worker request stayed in flight, unsettled, for the rest of the
   * run. Keeping the worker and its task id lets the watchdog cancel the work
   * it has given up on, so the task reports a per-task reason instead of
   * silence and the worker that swallowed it is taken out of service.
   */
  trainingTasks = new Map<string, TrainingTaskHandle>();
  discoveryInProgress = new Map<string, Promise<void>>();
  discoveryComplete: ResponseData[] = [];
  trainingComplete: ResponseData[] = [];
  /**
   * Issue #4099: whether the over-run stop has spent its single merge pass.
   * See {@link claimOverrunMergePass}.
   */
  overrunMergePassUsed = false;
  /**
   * Issue #4107: the training results `evolve()` has merged this generation
   * whose generation has not committed yet, as train ID to result duration in
   * ms (if any). `processCompletedResults` fills it; the commit logs
   * `Training <id> completed` for each and clears it, through
   * {@link commitMergedTraining} (Issue #4099: only a committed task gets the
   * completed line, so each task ends with exactly one terminal line). A
   * hard-deadline abandon drops those creatures, and the abandoned `evolve()`
   * may never reach its commit guard (it can wait forever on breeding requests
   * the teardown's worker termination dropped), so the teardown names whatever
   * is left too: see {@link discardMergedUncommittedTraining}.
   */
  readonly mergedUncommittedTrainIDs = new Map<string, number | undefined>();
  /**
   * Issue #3435: monotonic abandon token, bumped whenever in-flight
   * discovery/training work is abandoned past the hard deadline
   * ({@link abandonInFlightPastHardDeadline}). Each scheduled task captures the
   * token at schedule time; a late-resolving promise whose captured token no
   * longer matches discards its (potentially large) result payload instead of
   * re-inflating {@link discoveryComplete} / {@link trainingComplete} after the
   * run has already shed the work.
   */
  abandonEpoch = 0;
  alreadyScheduledMap = new Map<string, number>();
  /**
   * Issue #2382: tracks per-creature training regression history so
   * {@link scheduleTraining} can skip creatures that have consecutively
   * regressed instead of spending heavy worker cycles on another rollback.
   */
  readonly trainingRegressionTracker: TrainingRegressionTracker =
    new TrainingRegressionTracker();
  lastDiscoveryDurationMS = 0;
  readonly MIN_DISCOVERY_TIME_MINUTES = 2;

  /**
   * @param input - Number of input neurons
   * @param output - Number of output neurons
   * @param options - NEAT configuration options
   * @param workers - All workers, ordered `[fast..., heavy...]` when
   *   `fastWorkers` is provided — heavy suffix must match
   *   `workers.slice(fastWorkers.length)`. Parallel breeding uses only
   *   {@link Neat.fastWorkerHandlers} (same as fitness) so it never queues
   *   behind discovery or training on heavy threads.
   * @param fastWorkers - Issue #2244/#2245: Prefix of `workers` dedicated to
   *   fitness evaluation. Heavy handlers are `workers.slice(fastWorkers.length)`.
   *   When omitted, all workers serve both roles (single shared pool).
   * @param clock - Issue #4231: the run's injected clock. `startMS` anchors the
   *   end time and the hard deadline; `now` is the run's clock. Omitted in
   *   production, which reads `Date.now`.
   */
  constructor(
    input: number,
    output: number,
    options: NeatOptions,
    workers: WorkerHandler[],
    fastWorkers?: WorkerHandler[],
    clock?: { now: () => number; startMS: number },
  ) {
    this.input = input;
    this.output = output;
    this.workers = workers;

    this.config = createNeatConfig(options);

    // Issue #2531: size the in-process subnetwork hash index according to the
    // configured limit (default 50,000; 0 disables indexing). This is a
    // process-global secondary cache, so the most recent constructor wins.
    configureSharedSubnetworkIndex(this.config.subnetworkIndexSize);

    const fastHandlers = fastWorkers ?? this.workers;
    this.fastWorkerHandlers = fastHandlers;

    // Issue #2245: Use fast-pool workers for fitness evaluation when available.
    // Fast-pool workers are dedicated to evaluation and never run discovery
    // or training, eliminating the need for isRunningLongTask() filtering.
    this.fitness = new Fitness(
      fastHandlers,
      this.config.costOfGrowth,
      this.config.feedbackLoop,
      this.config.parallelEvaluation,
      undefined,
      // Issue #2745: Forward the configured cost name to the batch rust
      // scorer so the native scorer computes the same cost as the TS
      // training loop instead of silently defaulting to MSE.
      this.config.costName,
      // Issue #3854: the batch scorer bypasses the workers, so it can neither
      // apply the `outputRanges` penalty nor resolve a `customCost` module.
      // Both keep the generation on the per-creature worker path.
      this.config.outputRanges,
      this.config.customCost !== undefined,
      // Issue #3865: hand fitness the run's resolved scorer config so the batch
      // call site reads the same value the per-creature path is given, instead
      // of each re-deriving it from the environment.
      this.config.rustScorer,
      // Issue #3928: racing (early exit) is a scoring-path policy, so it rides
      // the same seam as the scorer config rather than being re-derived.
      this.config.racing,
      // Issue #3928: racing must leave enough creatures scoring to completion
      // to fill every elite slot with an exact score.
      this.config.elitism,
      // The batch scorer applies the weighted MSE; the workers get the same
      // weights through WorkerHandler.
      this.config.outputWeights,
    );

    this.population = [];
    this.config.creatures.forEach((c) => {
      const n = Creature.fromJSON(c);
      this.population.push(n);
    });

    this.injectedNow = clock?.now;
    this.runNow = clock?.now ?? Date.now;
    const startTS = clock?.startMS ?? Date.now();
    this.endTimeTS = options.timeoutMinutes
      ? startTS + Math.max(1, options.timeoutMinutes) * 60_000
      : 0;
    // Issue #2895: shared absolute hard cap (endTimeTS + clamped grace). 0 when
    // no timeout is configured, mirroring endTimeTS.
    this.hardDeadlineTS = computeHardDeadlineTS(
      startTS,
      options.timeoutMinutes ?? 0,
    ) ?? 0;
    this.CRISPRs = Neat.deepCloneAndShuffle(this.config.CRISPRs);

    this.plateauDetector = new PlateauDetector(this.config.plateauDetection);

    // Issue #2933: Random-immigrants controller. A no-op when
    // `randomImmigrants.enabled` is false.
    this.randomImmigrants = new RandomImmigrants(this.config.randomImmigrants);

    // Issue #2454: Per-species stagnation detector. The detector is a
    // no-op when `speciesStagnation.enabled` is false.
    this.speciesPlateauDetector = new SpeciesPlateauDetector(
      this.config.speciesStagnation,
    );

    // Issue #2200: Initialise MCMC temperature state
    this.mcmcState = new MCMCState(this.config.mcmc);

    // Issue #2457: Initialise the per-role squash effectiveness tracker.
    this.squashEffectivenessTracker = new SquashEffectivenessTracker(
      this.config.squashEffectiveness,
    );

    // Issue #3971: Per-operator mutation telemetry, shared with fitness so an
    // offspring's evaluation cost is attributed to the operators that made it.
    this.mutationOperatorTelemetry = new MutationOperatorTelemetry();
    this.fitness.setMutationTelemetry(this.mutationOperatorTelemetry);

    // Issue #3929: the archive exists only when it is asked for — the default
    // run constructs nothing and touches no disk.
    this.evaluationArchive = this.config.evaluationArchive.enabled
      ? new EvaluationArchive(this.config.evaluationArchive)
      : undefined;
    this.fitness.setEvaluationArchive(this.evaluationArchive);

    // Issue #3934: same opt-in discipline as the archive above — the default
    // run constructs nothing and touches no disk.
    this.trainingGainLog = this.config.trainingGainLog.enabled
      ? new TrainingGainLog(this.config.trainingGainLog)
      : undefined;

    // Issue #3931: constructed always — with `strategy: "none"` it decides
    // "exact" every generation, which is what the loop already did.
    this.evolutionControl = new EvolutionControl(this.config.evolutionControl);

    // Issue #3932: constructed always — with `ratio: 1` it asks the breeder
    // for exactly the offspring the population budget calls for and screens
    // none of them, which is what the loop already did. `screen: "sampled"`
    // throws here: the evolution loop has no cheap corpus evaluator to call
    // (Issue #3926 publishes the sampled corpus through the data pipeline), and
    // discarding offspring on a fabricated number is worse than refusing.
    this.preSelection = new PreSelection(
      this.config.preSelection,
      createOffspringScreen(this.config.preSelection),
    );

    this.fineTuneTracker = new AdaptiveFineTuneTracker(
      this.config.fineTunePopulation,
    );

    this.discoveryReplayQueue = new DiscoveryReplayQueue();

    // Issue #2316: Initialise effective population size from config.
    // Updated each generation when adaptive population sizing is enabled.
    this.effectivePopulationSize = this.config.populationSize;

    const partitioned = fastWorkers !== undefined &&
      fastWorkers.length < this.workers.length;
    const heavyHandlers = partitioned
      ? this.workers.slice(fastWorkers!.length)
      : fastHandlers;

    this.fastWorkerPool = new WorkerPool(fastHandlers);
    this.heavyWorkerPool = partitioned
      ? new WorkerPool(heavyHandlers)
      : this.fastWorkerPool;
    this.workerPool = this.fastWorkerPool;
  }

  setDataDir(dataDir: string): void {
    this.dataDir = dataDir;
    // Issue #2422: Propagate to Fitness so batch rust scoring can spawn
    // `rust_scorer` once per generation with the dataset directory.
    this.fitness.setDataDir(dataDir);
  }

  static deepCloneAndShuffle<T>(arr: T[]): T[] {
    if (arr.length === 0) return [];

    const cloned = JSON.parse(JSON.stringify(arr)) as T[];

    const rng = getRandomNumberGenerator();
    for (let i = cloned.length - 1; i > 0; i--) {
      const j = Math.floor(rng.random() * (i + 1));
      [cloned[i], cloned[j]] = [cloned[j], cloned[i]];
    }
    return cloned;
  }

  /**
   * Compute the bounded number of finish-up generations to wait for an
   * optional in-flight phase (discovery or training) before abandoning it.
   *
   * Issue #2871: extracted from the discovery branch of {@link finishUp} so
   * training is bounded by the identical limiting-factor logic — the smaller
   * of an iteration-derived cap and a wall-clock-derived cap (Issue #2432).
   */
  private computeMaxWaitGenerations(
    iterations?: number,
    endTimeMS?: number,
    startTimeMS?: number,
    currentGeneration?: number,
  ): number {
    const DEFAULT_MAX_WAIT_MS = 5 * 60 * 1000;
    let maxWaitByIterations = 20;
    let maxWaitByTime = 20;

    if (iterations) {
      maxWaitByIterations = Math.max(1, Math.floor(iterations * 0.5));
    }

    if (startTimeMS && currentGeneration && currentGeneration > 0) {
      const elapsedMS = Date.now() - startTimeMS;
      const avgTimePerGeneration = elapsedMS / currentGeneration;

      if (avgTimePerGeneration > 0) {
        const maxGenerationsIn5Minutes = Math.max(
          1,
          Math.floor(DEFAULT_MAX_WAIT_MS / avgTimePerGeneration),
        );

        if (endTimeMS) {
          const remainingTimeMS = endTimeMS - Date.now();
          if (remainingTimeMS > 0) {
            const estimatedGenerations = Math.max(
              1,
              Math.floor(remainingTimeMS / avgTimePerGeneration),
            );
            maxWaitByTime = Math.floor(estimatedGenerations * 0.5);
          } else {
            // Issue #2432: wall-clock deadline already exceeded — keep the
            // grace window tight (1 generation) so a stuck task does not
            // silently extend the caller's --timeout into an unbounded
            // generation-count wait.
            maxWaitByTime = 1;
          }
        } else {
          maxWaitByTime = maxGenerationsIn5Minutes;
        }

        getLogger().info(
          `Avg time per generation: ${
            Math.round(avgTimePerGeneration)
          }ms, max wait: ${maxGenerationsIn5Minutes} generations in 5 minutes`,
        );
      }
    } else if (endTimeMS) {
      const remainingTimeMS = endTimeMS - Date.now();
      if (remainingTimeMS > 0) {
        const estimatedGenerations = Math.max(
          1,
          Math.floor(remainingTimeMS / 30000),
        );
        maxWaitByTime = Math.floor(estimatedGenerations * 0.5);
      } else {
        // Issue #2432: same wall-clock guard as above.
        maxWaitByTime = 1;
      }
    }

    return Math.max(1, Math.min(maxWaitByIterations, maxWaitByTime));
  }

  /**
   * Issue #4099: claim the over-run stop's single merge pass. The over-run
   * guard trips at the instant the time budget ends the last generation, so a
   * result that settled after that generation's processCompletedResults() is
   * still queued here. Returns true at most once per run, and only while a
   * settled training or discovery result is queued; the caller then runs one
   * more evolve(), bounded by the hard deadline like every generation, which
   * merges and commits it. A result that settles after that pass is discarded
   * at teardown. A failed training result (non-finite `train.error`) is not
   * mergeable, so it does not claim the pass; it is left for teardown, which
   * already skips it.
   */
  claimOverrunMergePass(): boolean {
    if (this.overrunMergePassUsed) return false;
    const t =
      this.trainingComplete.filter((r) =>
        r.train !== undefined && Number.isFinite(r.train.error)
      ).length;
    const d = this.discoveryComplete.length;
    if (t + d === 0) return false;
    this.overrunMergePassUsed = true;
    getLogger().info(
      `[Neat] Over-run stop: running one more generation to merge ${
        t + d
      } settled result(s) (training: ${t}, discovery: ${d}) before finishing`,
    );
    return true;
  }

  /**
   * @param now current epoch ms; injected by tests (#2888 policy), defaults to
   *   `Date.now`.
   */
  finishUp(
    iterations?: number,
    endTimeMS?: number,
    startTimeMS?: number,
    currentGeneration?: number,
    now: () => number = Date.now,
  ) {
    this.doNotStartMore = true;

    if (!this.cleanUpDelayCount) {
      if (
        this.discoveryInProgress.size > 0 || this.trainingInProgress.size > 0
      ) {
        this.cleanUpDelayCount = 2;
        getLogger().info(
          `Set training/discovery clean up count to ${this.cleanUpDelayCount}`,
        );
      }
    }

    if (this.discoveryInProgress.size > 0) {
      if (this.maxDiscoveryWaitGenerations === 0) {
        this.maxDiscoveryWaitGenerations = this.computeMaxWaitGenerations(
          iterations,
          endTimeMS,
          startTimeMS,
          currentGeneration,
        );
        getLogger().info(
          `Discovery timeout set to ${this.maxDiscoveryWaitGenerations} generations (based on limiting factor)`,
        );
      }

      this.discoveryWaitGenerations++;

      // Issue #2432: even after the generation-count wait was decided, the
      // wall-clock deadline takes precedence. If the caller's --timeout has
      // expired while we were waiting, do not let the generation count keep
      // the loop alive.
      const wallClockExpired = endTimeMS !== undefined && endTimeMS > 0 &&
        now() >= endTimeMS;

      // Issue #3166: on the first finish-up cycle after the wall-clock deadline
      // passes, grant one bounded grace cycle so a discovery task that has
      // already returned cooperatively can settle its result handler and remove
      // itself, rather than being force-abandoned (mislabelled "stuck") the
      // instant the deadline passes.
      if (wallClockExpired && !this.discoveryWallClockGraceUsed) {
        this.discoveryWallClockGraceUsed = true;
        getLogger().info(
          `[Neat] Wall-clock deadline passed; granting a bounded grace cycle ` +
            `for ${this.discoveryInProgress.size} in-flight discovery task(s) ` +
            `to return cooperatively before force-abandon`,
        );
        return false;
      }

      if (
        wallClockExpired ||
        this.discoveryWaitGenerations >= this.maxDiscoveryWaitGenerations
      ) {
        const stuckUUIDs = Array.from(this.discoveryInProgress.keys()).map(
          (uuid) => uuid.substring(Math.max(0, uuid.length - 8)),
        );
        const reason = wallClockExpired
          ? "wall-clock deadline expired"
          : `${this.discoveryWaitGenerations} generations`;
        getLogger().warn(
          `[Neat] Discovery timeout reached after ${reason}. Clearing stuck discoveries: ${
            stuckUUIDs.join(", ")
          }`,
        );

        this.discoveryInProgress.clear();
        this.discoveryWaitGenerations = 0;
        this.maxDiscoveryWaitGenerations = 0;
        this.discoveryWallClockGraceUsed = false;

        return false;
      }

      const inProgressUUIDs = Array.from(this.discoveryInProgress.keys()).map(
        (uuid) => uuid.substring(Math.max(0, uuid.length - 8)),
      );
      getLogger().info(
        `[Neat] Waiting for discovery to complete (${this.discoveryWaitGenerations}/${this.maxDiscoveryWaitGenerations}) - In progress: ${
          inProgressUUIDs.join(", ")
        }`,
      );

      return false;
    }

    // Issue #3053: sweep the incremental stuck-task watchdog first so tasks
    // that overran their own per-task cap are abandoned promptly, rather than
    // lingering until the generation-count or hard-deadline batch clear.
    this.abandonStuckTrainingTasks(now());

    if (this.trainingInProgress.size > 0) {
      // Issue #2871: training is an optional/best-effort phase. Bound the wait
      // exactly like discovery so an orphaned training promise that never
      // settles (e.g. a timed-out per-creature CPU score whose worker task is
      // never reaped) cannot keep the run from finalizing and checking in the
      // best-so-far creature.
      if (this.maxTrainingWaitGenerations === 0) {
        this.maxTrainingWaitGenerations = this.computeMaxWaitGenerations(
          iterations,
          endTimeMS,
          startTimeMS,
          currentGeneration,
        );
        getLogger().info(
          `Training timeout set to ${this.maxTrainingWaitGenerations} generations (based on limiting factor)`,
        );
      }

      this.trainingWaitGenerations++;

      // The wall-clock deadline takes precedence over the generation-count
      // wait: once the caller's --timeout has expired we must not let a stuck
      // training task keep the loop alive.
      const wallClockExpired = endTimeMS !== undefined && endTimeMS > 0 &&
        now() >= endTimeMS;

      // Issue #3166: on the first finish-up cycle after the wall-clock deadline
      // passes, grant one bounded grace cycle so a training task that has
      // already returned cooperatively (its worker hit its own per-task
      // timeout) can settle its result handler and remove itself, rather than
      // being force-abandoned (mislabelled "stuck") the instant the deadline
      // passes. `abandonStuckTrainingTasks` above still promptly clears tasks
      // that overran their own per-task deadline plus grace.
      if (wallClockExpired && !this.trainingWallClockGraceUsed) {
        this.trainingWallClockGraceUsed = true;
        getLogger().info(
          `[Neat] Wall-clock deadline passed; granting a bounded grace cycle ` +
            `for ${this.trainingInProgress.size} in-flight training task(s) ` +
            `to return cooperatively before force-abandon`,
        );
        return false;
      }

      if (
        wallClockExpired ||
        this.trainingWaitGenerations >= this.maxTrainingWaitGenerations
      ) {
        const reason = wallClockExpired
          ? "wall-clock deadline expired"
          : `${this.trainingWaitGenerations} generations`;
        const nowTS = now();

        // Issue #4207: a task still inside its own per-task deadline plus the
        // watchdog grace is not stuck. The per-task watchdog
        // (`abandonStuckTrainingTasks`, run at the top of this section)
        // abandons it at deadline + grace, so keeping it is finite; when the
        // run has a hard deadline, the guard below also ends the wait there. Tasks with no recorded
        // deadline, or a recorded `0` ("no per-task deadline", which
        // `isPastTrainingDeadline` never reports as past), are abandoned as
        // before: nothing else would ever end the wait for them (Issue #2871).
        const keep = new Set<string>();
        if (!(this.hardDeadlineTS > 0 && nowTS >= this.hardDeadlineTS)) {
          for (const uuid of this.trainingInProgress.keys()) {
            const deadlineTS = this.trainingDeadlines.get(uuid);
            if (
              deadlineTS !== undefined &&
              deadlineTS > 0 &&
              !isPastTrainingDeadline(
                deadlineTS,
                nowTS,
                TRAINING_TASK_WATCHDOG_GRACE_MS,
              )
            ) {
              keep.add(uuid);
            }
          }
        }

        const abandonUUIDs = Array.from(this.trainingInProgress.keys()).filter(
          (uuid) => !keep.has(uuid),
        );
        if (abandonUUIDs.length > 0) {
          getLogger().warn(
            `[Neat] Training timeout reached after ${reason}. Abandoning stuck training task(s): ${
              abandonUUIDs.map((uuid) =>
                uuid.substring(Math.max(0, uuid.length - 8))
              ).join(", ")
            }`,
          );
        }

        // GRQ #4489: cancel the requests as well as the bookkeeping, so each
        // task reports why it produced nothing instead of staying pending
        // behind a cleared map.
        for (const uuid of Array.from(this.trainingTasks.keys())) {
          if (keep.has(uuid)) continue;
          this.cancelTrainingWork(
            uuid,
            `training task abandoned: ${reason}`,
            false,
          );
        }

        for (const uuid of abandonUUIDs) {
          this.trainingInProgress.delete(uuid);
          this.trainingDeadlines.delete(uuid);
        }

        if (keep.size > 0) {
          getLogger().info(
            `[Neat] Waiting for ${keep.size} training task(s) still inside their own deadline + grace: ${
              Array.from(keep).map((uuid) =>
                uuid.substring(Math.max(0, uuid.length - 8))
              ).join(", ")
            }`,
          );
          return false;
        }

        this.trainingWaitGenerations = 0;
        this.maxTrainingWaitGenerations = 0;
        this.trainingWallClockGraceUsed = false;

        return false;
      }

      const trainingUUIDs = Array.from(this.trainingInProgress.keys()).map(
        (uuid) => uuid.substring(Math.max(0, uuid.length - 8)),
      );
      getLogger().info(
        `[Neat] Waiting for ${this.trainingInProgress.size} training task(s) ` +
          `to complete (${this.trainingWaitGenerations}/${this.maxTrainingWaitGenerations}) - In progress: ${
            trainingUUIDs.join(", ")
          }`,
      );
      return false;
    }

    if (this.cleanUpDelayCount > 0) {
      getLogger().info(
        `Waiting for training/discovery clean up ${this.cleanUpDelayCount}`,
      );
      this.cleanUpDelayCount--;
      return false;
    }
    if (this.additionalGenerationCount > 0) {
      // Issue #3823: decrement here, exactly like the `cleanUpDelayCount`
      // branch above. `NeatEvolution.evolve()` also decrements this counter,
      // but the finish-up wait loop does not always reach `evolve()` — the
      // over-run guard (#3795) at the top of the evolve loops stops starting
      // new generations and re-enters `finishUp` directly. Without a
      // decrement here that branch never clears, `awaitInFlightTasks()`
      // returns immediately (nothing is in flight), and the loop spins hot
      // flooding the log with this message until the hard deadline.
      this.additionalGenerationCount--;
      getLogger().info(
        `Waiting for additional generation${
          this.additionalGenerationCount > 0 ? "s" : ""
        }`,
      );
      return false;
    }
    // Issue #4099: a result that settled after the last generation's
    // processCompletedResults() is in neither in-progress map, so the checks
    // above miss it. Wait one more pass: the loop calls evolve() again, which
    // merges and clears the arrays, so this cannot spin. The over-run path
    // does not wait here: it claims its one merge pass through
    // claimOverrunMergePass() before calling finishUp, and a result still
    // queued after that pass is discarded at teardown.
    if (
      this.terminationReason !== "overrun" &&
      (this.trainingComplete.length > 0 || this.discoveryComplete.length > 0)
    ) {
      getLogger().info(
        `[Neat] Waiting for ${
          this.trainingComplete.length + this.discoveryComplete.length
        } settled result(s) (training: ${this.trainingComplete.length}, discovery: ${this.discoveryComplete.length}) to be merged before finishing`,
      );
      return false;
    }
    return true;
  }

  /**
   * Issue #3053: incremental stuck-task watchdog.
   *
   * Abandons individual training tasks that have exceeded their own per-task
   * wall-clock deadline (plus a small grace), instead of waiting to clear the
   * whole batch at the hard deadline. The worker enforces each task's
   * `timeoutTS` itself (see {@link runSingleEpoch}) and settles its promise;
   * this watchdog only steps in for tasks whose worker promise never settles,
   * so a stuck task no longer keeps the run alive until the hard cap.
   *
   * Pure aside from the maps it mutates and `now`-injectable for deterministic
   * testing (#2888 policy).
   *
   * @param nowTS current epoch ms (injected for testing)
   * @param graceMS grace added to each deadline before abandoning
   * @returns the UUIDs abandoned this sweep
   */
  abandonStuckTrainingTasks(
    nowTS: number = Date.now(),
    graceMS: number = TRAINING_TASK_WATCHDOG_GRACE_MS,
  ): string[] {
    const abandoned: string[] = [];
    for (const [uuid, deadlineTS] of this.trainingDeadlines) {
      if (isPastTrainingDeadline(deadlineTS, nowTS, graceMS)) {
        this.trainingInProgress.delete(uuid);
        this.trainingDeadlines.delete(uuid);
        abandoned.push(uuid);
      }
    }
    if (abandoned.length > 0) {
      getLogger().warn(
        `[Neat] Stuck-task watchdog abandoning ${abandoned.length} training ` +
          `request(s) still unanswered after deadline + grace: ${
            abandoned
              .map((u) => u.substring(Math.max(0, u.length - 8)))
              .join(", ")
          }`,
      );
      // GRQ #4489: the work, not just the bookkeeping. A task still in flight
      // here is unanswered past deadline plus grace. Use the worker's
      // execution reports to distinguish an overrun from blocked delivery,
      // then cancel and take the unresponsive worker out of service.
      for (const uuid of abandoned) {
        this.cancelTrainingWork(
          uuid,
          `training task ${
            uuid.substring(Math.max(0, uuid.length - 8))
          } passed its per-task deadline without returning a result`,
          true,
        );
      }
    }
    return abandoned;
  }

  /**
   * Give up on the worker request behind an abandoned training task
   * (GRQ #4489).
   *
   * Settling the request is what turns `outcome=abandoned … reason=
   * watchdog-abandoned` — no error, no timing, no partial result — into a
   * reported per-task failure, and it releases the worker slot the task was
   * holding.
   *
   * @param uuid creature UUID of the abandoned task
   * @param reason operator-facing reason, carried into the failure
   * @param quarantineWorker true when the worker itself is suspect (it
   *   swallowed a task past its deadline), false when the run is simply
   *   shedding work it no longer has time for
   * @returns true when a request was still in flight and was cancelled
   */
  private cancelTrainingWork(
    uuid: string,
    reason: string,
    quarantineWorker: boolean,
  ): boolean {
    const handle = this.trainingTasks.get(uuid);
    if (!handle) return false;
    this.trainingTasks.delete(uuid);

    if (quarantineWorker) {
      reason = handle.worker.trainingTimeoutReason?.(handle.taskID, reason) ??
        reason;
    }
    const cancelled = handle.worker.cancelTask(handle.taskID, reason);
    if (cancelled && quarantineWorker) {
      handle.worker.quarantine(reason);
    }
    return cancelled;
  }

  /**
   * Mark the evolve loop as inside a named phase so the hard-deadline
   * watchdog can report a stall *while it is happening* (GRQ #4141).
   */
  enterInFlightPhase(phase: string): AbortSignal {
    this.inFlightPhase = phase;
    this.inFlightAbort = new AbortController();
    return this.inFlightAbort.signal;
  }

  /** Clear the named in-generation phase when the work returns. */
  leaveInFlightPhase(): void {
    this.inFlightPhase = undefined;
  }

  /** Cooperative interrupt for the current {@link inFlightPhase}. */
  interruptInFlightPhase(): void {
    this.inFlightAbort?.abort();
  }

  /**
   * Install (or clear, with `undefined`) the observer that receives generation
   * phase markers. The evolve entry points wire this to the off-main-thread
   * watchdog so its breach line names the phase (Issue #4096).
   */
  setPhaseObserver(
    observer:
      | ((phase: EventLoopWatchdogPhase, operation?: string) => void)
      | undefined,
  ): void {
    this.phaseObserver = observer;
  }

  /**
   * Reports the generation phase to the off-main-thread watchdog so its breach
   * line names it (Issue #4096). Phases may overlap in time; the marker is the
   * phase the main thread most recently entered. An observer that throws must
   * not take the run down, so the error is logged once and swallowed.
   */
  markPhase(phase: EventLoopWatchdogPhase, operation?: string): void {
    if (!this.phaseObserver) return;
    try {
      this.phaseObserver(phase, operation);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      getLogger().warn(
        `EventLoopWatchdog phase observer failed (phase "${phase}"): ${message}`,
      );
    }
  }

  /** Run-scoped work admission and pre-operation diagnostics. */
  evolutionWork(
    phaseSource: EventLoopWatchdogPhase | (() => EventLoopWatchdogPhase),
    epoch: number,
  ): EvolutionWork {
    const phaseOf = typeof phaseSource === "function"
      ? phaseSource
      : () => phaseSource;
    let latestProgress: string | undefined;
    return {
      abandoned: () => this.isRunAbandonedSince(epoch),
      yield: createCooperativeYield(this.injectedNow),
      report: (operation, creature, progress) => {
        if (progress !== undefined) latestProgress = progress;
        const detail =
          `operation=${operation} generation=${this.currentGeneration}` +
          (latestProgress ? ` progress=${latestProgress}` : "") +
          (creature
            ? ` neurons=${creature.neurons.length} synapses=${creature.synapses.length}`
            : "");
        this.markPhase(phaseOf(), detail);
        getLogger().debug(`[EvolutionWork] ${detail}`);
      },
    };
  }

  /**
   * Poll the hard-deadline watchdog with an injectable clock (GRQ #4141).
   * Tests drive a stall without real waits; production uses {@link Date.now}.
   */
  pollHardDeadlineWatchdog(nowTS: number = Date.now()): boolean {
    return this.abandonInFlightPastHardDeadline(this.hardDeadlineTS, nowTS);
  }

  /**
   * Issue #2896: enforce the absolute T+15 hard cap during the finish-up cycle.
   *
   * When `hardDeadlineMS` is set (non-zero) and already in the past, abandon all
   * in-flight discovery/training bookkeeping — so the abandoned promises cannot
   * be re-awaited — and signal the caller to break out of the evolve loop, even
   * when {@link finishUp} would still ask for more wait generations. The
   * caller's post-loop sequence (worker termination, best-creature restore and
   * `writeCreatures`) still runs because the break lands there.
   *
   * Issue #3940: the cap is floored at one completed generation
   * ({@link generationsCompleted}) — the same floor
   * {@link shouldStopStartingGenerations} applies. This is the single
   * chokepoint every enforcement path goes through (the evolve loops, the
   * in-fitness watchdog via {@link pollHardDeadlineWatchdog}), so a run whose
   * first generation is slower than `timeoutMinutes + grace` finishes that
   * generation instead of returning an unscored population. Generation 1 is
   * bounded instead by its own, larger first-generation bound
   * ({@link abandonWedgedFirstGeneration}, Issue #4053).
   *
   * @param hardDeadlineMS Absolute hard-deadline epoch ms (0/unset = no cap).
   * @returns `true` when the cap was exceeded and the loop must break.
   */
  abandonInFlightPastHardDeadline(
    hardDeadlineMS: number,
    nowTS: number = Date.now(),
  ): boolean {
    if (
      !shouldAbandonInFlight(this.generationsCompleted, hardDeadlineMS, nowTS)
    ) {
      return false;
    }

    const discoveryCount = this.discoveryInProgress.size;
    const trainingCount = this.trainingInProgress.size;
    const abandoned = discoveryCount + trainingCount;
    const stalledPhase = this.inFlightPhase;

    // GRQ #4470: name *what* is being abandoned, not just how many. A silent
    // discovery/training child is the fault this line has to identify, and the
    // operator reading the log has only the UUID suffixes to go on.
    const abandonedUUIDs = [
      ...this.discoveryInProgress.keys(),
      ...this.trainingInProgress.keys(),
    ].map((uuid) => uuid.substring(Math.max(0, uuid.length - 8)));
    const abandonedDetail = `${abandoned} in-flight task(s) ` +
      `(${discoveryCount} discovery, ${trainingCount} training): ` +
      abandonedUUIDs.join(", ");

    if (stalledPhase) {
      // A stall inside fitness (or another named phase) is not an in-flight
      // *task*. Reporting `abandoning 0 in-flight task(s)` after the fact
      // hid GRQ-26's 1h 54m fitness hang. Name the phase *while* interrupting.
      getLogger().warn(
        `[Neat] Hard deadline (timeoutMinutes + grace) exceeded — ` +
          `stalled in ${stalledPhase}; interrupting` +
          (abandoned > 0 ? ` and abandoning ${abandonedDetail}` : ""),
      );
      this.interruptInFlightPhase();
    } else {
      getLogger().warn(
        `[Neat] Hard deadline (timeoutMinutes + grace) exceeded — abandoning ` +
          (abandoned > 0 ? abandonedDetail : "0 in-flight task(s)"),
      );
    }

    this.shedInFlightWork(
      "hard-deadline",
      "hard deadline (timeoutMinutes + grace) exceeded",
    );
    return true;
  }

  /**
   * Issue #4053: abandon a first generation that outlived
   * `computeFirstGenerationDeadlineTS`. Called by evolveDir. Unlike the
   * hard-deadline path it does not require a completed generation. Cancelled
   * training tasks keep their schedule-time captures because cancelled tasks
   * skip capture removal (GRQ #4794 in NeatScheduling).
   *
   * @param elapsedMS Wall-clock milliseconds since the run started.
   */
  abandonWedgedFirstGeneration(elapsedMS: number): void {
    const discoveryCount = this.discoveryInProgress.size;
    const trainingCount = this.trainingInProgress.size;
    const stalledPhase = this.inFlightPhase;
    const ids = [
      ...this.discoveryInProgress.keys(),
      ...this.trainingInProgress.keys(),
    ].map((uuid) => uuid.substring(Math.max(0, uuid.length - 8)));
    const elapsedSeconds = Math.round(elapsedMS / 1000);

    getLogger().error(
      `[Neat] First generation wedged after ${elapsedSeconds}s ` +
        `(first-generation bound passed) — ` +
        (stalledPhase ? `stalled in ${stalledPhase}; ` : "") +
        `in-flight: ${ids.length ? ids.join(", ") : "none"} ` +
        `(${discoveryCount} discovery, ${trainingCount} training) — ` +
        `abandoning generation 1; no generation was evolved`,
    );

    if (stalledPhase) {
      this.interruptInFlightPhase();
    }

    this.shedInFlightWork(
      "first-generation-wedged",
      `first generation wedged after ${elapsedSeconds}s (Issue #4053)`,
    );
  }

  private shedInFlightWork(
    reason: EvolveTerminationReason,
    cancelReason: string,
  ): void {
    this.terminationReason = reason;
    this.doNotStartMore = true;
    // GRQ #4489: shed the training work itself, not only the bookkeeping —
    // an unsettled request holds its worker slot past the deadline.
    for (const uuid of Array.from(this.trainingTasks.keys())) {
      this.cancelTrainingWork(uuid, cancelReason, false);
    }
    this.discoveryInProgress.clear();
    this.trainingInProgress.clear();
    this.trainingDeadlines.clear();
    // Issue #3435: invalidate every task scheduled before this abandon so their
    // late-resolving promises discard their result blobs rather than re-inflate
    // the complete queues after we have deliberately shed the work.
    this.abandonEpoch++;
  }

  /**
   * Issue #3435: true when the run has abandoned in-flight work since a task was
   * scheduled at `scheduledEpoch`. Used by the discovery/training completion
   * handlers to discard late results instead of pushing them into the complete
   * queues.
   */
  isRunAbandonedSince(scheduledEpoch: number): boolean {
    return scheduledEpoch !== this.abandonEpoch;
  }

  /**
   * Issue #3435: record a completed discovery unless the task was abandoned
   * since it was scheduled. A completion is discarded when either the run was
   * abandoned past the hard deadline (`scheduledEpoch` no longer current) or the
   * task is no longer tracked in {@link discoveryInProgress} (e.g. cleared by
   * abandon). Discarded completions leave the maps untouched — the entry has
   * already been removed by abandon, or belongs to a newer task for the same
   * UUID that must not be clobbered.
   *
   * @returns `true` when the result was recorded, `false` when discarded.
   */
  recordDiscoveryComplete(
    uuid: string,
    scheduledEpoch: number,
    result: ResponseData,
  ): boolean {
    if (
      this.isRunAbandonedSince(scheduledEpoch) ||
      !this.discoveryInProgress.has(uuid)
    ) {
      return false;
    }
    this.discoveryComplete.push(result);
    this.discoveryInProgress.delete(uuid);
    return true;
  }

  /**
   * Issue #3435: record a completed training result unless the task was
   * abandoned since it was scheduled. Mirrors {@link recordDiscoveryComplete}
   * for the training maps, also releasing the per-task deadline on success.
   *
   * @returns `true` when the result was recorded, `false` when discarded.
   */
  recordTrainingComplete(
    uuid: string,
    scheduledEpoch: number,
    result: ResponseData,
  ): boolean {
    if (
      this.isRunAbandonedSince(scheduledEpoch) ||
      !this.trainingInProgress.has(uuid)
    ) {
      return false;
    }
    this.trainingComplete.push(result);
    this.trainingInProgress.delete(uuid);
    this.trainingDeadlines.delete(uuid);
    return true;
  }

  /**
   * Issue #4099: give every training and discovery task still in flight at
   * teardown a terminal line. An interrupted (SIGTERM) stop breaks out of the
   * evolve loop before `finishUp()` or any abandon runs, so a scheduled task
   * can be left in {@link trainingInProgress} / {@link discoveryInProgress}
   * with no completed, failed or abandoned line. The workers have been
   * terminated by now, which drops their pending requests, so these tasks will
   * never settle: each is logged by task ID and its bookkeeping cleared.
   * {@link abandonEpoch} is bumped so a promise that does settle later is
   * discarded rather than re-inflating the complete queues.
   *
   * Hard-deadline and first-generation abandons already cleared the maps
   * ({@link shedInFlightWork}), so those tasks are not named twice.
   *
   * @returns the number of in-flight tasks abandoned
   */
  abandonInFlightAtTeardown(): number {
    let abandoned = 0;
    for (const uuid of this.trainingInProgress.keys()) {
      getLogger().warn(
        `Training ${
          uuid.substring(Math.max(0, uuid.length - 8))
        } abandoned at teardown: the run ended before it settled`,
      );
      abandoned++;
    }
    for (const uuid of this.discoveryInProgress.keys()) {
      getLogger().warn(
        `Discovery ${
          uuid.substring(Math.max(0, uuid.length - 8))
        } abandoned at teardown: the run ended before it settled`,
      );
      abandoned++;
    }
    if (abandoned > 0) {
      this.trainingInProgress.clear();
      this.trainingDeadlines.clear();
      this.trainingTasks.clear();
      this.discoveryInProgress.clear();
      this.abandonEpoch++;
    }
    return abandoned;
  }

  /**
   * Issue #4099: drop every completed result that was never merged, logging
   * each one by task ID. Called at teardown, after the last `finishUp()` has
   * returned, so a result that settled too late to be merged is reported
   * rather than silently lost. Results are still queued here when the run
   * ended without a final `evolve()` pass to merge them: the over-run and
   * hard-deadline paths, an interrupted (SIGTERM) stop, and a result that
   * settled while the teardown was persisting. The normal path merges them
   * first. Call {@link abandonInFlightAtTeardown} first so a task still in
   * flight cannot settle into the queues being cleared here.
   *
   * A failed training task is queued as a stub with `train.error === Infinity`
   * (see `recordTrainingTaskFailure`). That stub has already logged its own
   * `Training failed for creature …` terminal line, so it is neither logged nor
   * counted here, though it is still cleared. `processCompletedResults` skips
   * the same entries.
   *
   * Issue #4107: a training result already merged into a generation that never
   * committed has left `trainingComplete`, so it is named here through
   * {@link discardMergedUncommittedTraining}: a hard-deadline abandon can leave
   * the abandoned `evolve()` waiting forever before its own discard line.
   *
   * @returns the number of results discarded
   */
  discardUnprocessedResults(): number {
    const abandonedPastDeadline = this.terminationReason === "hard-deadline" ||
      this.terminationReason === "first-generation-wedged";
    // A generation that threw part-way through processCompletedResults() has
    // recorded a task as merged while it is still queued in trainingComplete;
    // name such a task once, by the merged line, and skip its queued entry.
    const namedAsMerged = new Set(this.mergedUncommittedTrainIDs.keys());
    let discarded = this.discardMergedUncommittedTraining(
      abandonedPastDeadline
        ? DISCARD_REASON_ABANDONED_PAST_HARD_DEADLINE
        : "its generation ended before it committed",
    );
    for (const r of this.trainingComplete) {
      if (r.train !== undefined && !Number.isFinite(r.train.error)) continue;
      if (r.train !== undefined && namedAsMerged.has(r.train.ID)) continue;
      getLogger().warn(
        `Training ${
          r.train?.ID ?? "unknown"
        } discarded at teardown: it settled after the last generation's results were processed`,
      );
      discarded++;
    }
    for (const r of this.discoveryComplete) {
      getLogger().warn(
        `Discovery ${
          r.discover?.ID ?? "unknown"
        } discarded at teardown: it settled after the last generation's results were processed`,
      );
      discarded++;
    }
    this.trainingComplete.length = 0;
    this.discoveryComplete.length = 0;
    return discarded;
  }

  /**
   * Issue #4099: log `Training <id> completed` for each training task merged
   * into the generation that has just committed, then forget them. Called by
   * `evolve()` at the commit. Logged whatever `verbose` says, so the count
   * matches the unconditional `scheduled` line.
   *
   * @returns the number of training tasks logged as completed
   */
  commitMergedTraining(): number {
    const committed = this.mergedUncommittedTrainIDs.size;
    for (const [id, duration] of this.mergedUncommittedTrainIDs) {
      getLogger().info(
        `Training ${blue(id)} completed ${
          duration ? "after " + format(duration, { ignoreZero: true }) : ""
        }`,
      );
    }
    this.mergedUncommittedTrainIDs.clear();
    return committed;
  }

  /**
   * Issue #4107: log `Training <id> discarded: <reason>` once for each training
   * result merged into a generation that has not committed, then forget them.
   * Called by `evolve()` when the hard deadline abandons its generation, and by
   * the teardown ({@link discardUnprocessedResults}) for an abandoned `evolve()`
   * that never reached that point. Whichever runs first names a task; the map
   * is cleared, so the other finds nothing and no task is named twice.
   *
   * @param reason why the generation's creatures were dropped
   * @returns the number of training tasks named
   */
  discardMergedUncommittedTraining(
    reason: string = DISCARD_REASON_ABANDONED_PAST_HARD_DEADLINE,
  ): number {
    const discarded = this.mergedUncommittedTrainIDs.size;
    for (const trainID of this.mergedUncommittedTrainIDs.keys()) {
      getLogger().warn(`Training ${trainID} discarded: ${reason}`);
    }
    this.mergedUncommittedTrainIDs.clear();
    return discarded;
  }

  /**
   * Issue #2240: Lightweight wait for in-flight discovery and training tasks.
   *
   * Instead of running full evolve() cycles while waiting for async tasks
   * to complete during the finish-up phase, this method awaits the actual
   * promises using Promise.race with a timeout. This avoids wasting worker
   * resources on unnecessary fitness evaluation, breeding, and mutation.
   *
   * @param timeoutMs - Maximum time to wait before returning (default 30s)
   * @param hardDeadlineTS - Absolute hard-deadline epoch ms (Issue #2896).
   *   Defaults to this instance's {@link hardDeadlineTS}. The effective wait is
   *   capped at `hardDeadlineTS - now()` (minimum 0) so the 30s default
   *   cannot push the finish-up wait past the T+15 cap. 0 disables the cap.
   * @param now - Clock used to measure the remaining budget (GRQ #4470).
   *   The evolve loop passes its own clock so the wait and the loop's deadline
   *   checks cannot disagree; defaults to {@link Date.now}.
   */
  async awaitInFlightTasks(
    timeoutMs = AWAIT_IN_FLIGHT_TIMEOUT_MS,
    hardDeadlineTS = this.hardDeadlineTS,
    now: () => number = Date.now,
  ): Promise<void> {
    const inFlightPromises: Promise<void>[] = [
      ...this.discoveryInProgress.values(),
      ...this.trainingInProgress.values(),
    ];

    if (inFlightPromises.length === 0) {
      return;
    }

    // Issue #2896: never wait past the absolute hard deadline. Cap the effective
    // timeout at the time remaining before the cap (minimum 0).
    const effectiveTimeoutMs = hardDeadlineTS > 0
      ? Math.min(timeoutMs, Math.max(0, hardDeadlineTS - now()))
      : timeoutMs;

    const discoveryCount = this.discoveryInProgress.size;
    const trainingCount = this.trainingInProgress.size;
    getLogger().info(
      `[Neat] Awaiting ${inFlightPromises.length} in-flight task(s) ` +
        `(${discoveryCount} discovery, ${trainingCount} training) ` +
        `with ${effectiveTimeoutMs}ms timeout`,
    );

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<void>((resolve) => {
      timeoutId = setTimeout(resolve, effectiveTimeoutMs);
    });

    try {
      // Wait until at least one task completes or timeout expires
      await Promise.race([
        Promise.race(inFlightPromises.map((p) => p.catch(() => {}))),
        timeoutPromise,
      ]);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // --- Delegated methods ---

  scheduleDiscovery(creature: Creature, timeOutMinutes: number) {
    scheduling.scheduleDiscovery(this, creature, timeOutMinutes);
  }

  scheduleTraining(
    creature: Creature,
    trainingTimeOutMinutes: number,
    selection?: scheduling.TrainingSelection,
  ) {
    scheduling.scheduleTraining(
      this,
      creature,
      trainingTimeOutMinutes,
      selection,
    );
  }

  logReplaySummary(result: DiscoveryReplayDirResult) {
    scheduling.logReplaySummary(this.config, result);
  }

  evolve(
    previousFittest?: Creature,
  ): Promise<EvolveResult> {
    return evolution.evolve(this, previousFittest);
  }

  /**
   * Write creature scores to the experiment store.
   *
   * Issue #2275: Converted to async I/O with directory creation caching.
   * Benchmarks showed 23-38% improvement over the previous synchronous
   * approach (which called ensureDirSync + Deno.writeTextFileSync per
   * creature). Directory creation is cached in a Set to skip redundant
   * ensureDirSync calls, and file writes use Deno.writeTextFile with
   * Promise.all batching to unblock the event loop.
   */
  async writeScores(creatures: Creature[]): Promise<void> {
    if (!this.config.experimentStore) {
      return;
    }

    const baseStorePath = this.config.experimentStore + "/score/";
    const writes: Promise<void>[] = [];

    // Issue #2279: Cache created directories to avoid redundant ensureDirSync()
    // calls. Many creatures share the same 3-character UUID prefix directory,
    // so a Set tracks which directories have already been created this batch.
    const createdDirs = new Set<string>();

    for (const creature of creatures) {
      const name = CreatureUtil.makeUUID(creature);
      const dirPath = baseStorePath + name.substring(0, 3);

      if (!createdDirs.has(dirPath)) {
        ensureDirSync(dirPath);
        createdDirs.add(dirPath);
      }

      const filePath = `${dirPath}/${name.substring(3)}.txt`;
      const scoreText = `${creature.score}`;

      writes.push(Deno.writeTextFile(filePath, scoreText));
    }

    await Promise.all(writes);
  }

  /**
   * Issue #4267: finalise the seeded creatures once, at the population-seed
   * boundary, before UUID deduplication and the first scoring pass.
   *
   * The imported population (`config.creatures`) and the primary seed are
   * finalised through NEAT-AI-core's narrow `exactZero` mode — the single owner
   * of exact-zero finalisation — because a legacy genome can carry exact-zero
   * edges that no earlier producer removed. The mutated clones built by
   * `populatePopulation` already end in `fix()`, which finalises, so they are
   * not repeated here.
   *
   * While the seed warm-up structural lock is active the primary seed's zeroed
   * dead-input edges are deliberately kept (`creatureForDataset` deferred them,
   * Issue #2828); they are remembered and finalised by
   * {@link finaliseDeferredWarmupSeeds} once the lock lifts.
   *
   * @param imported The population imported from `config.creatures` before the
   *   clones were built.
   * @param seed The primary seed creature that was adopted into the population.
   */
  private finaliseSeededCreatures(
    imported: readonly Creature[],
    seed: Creature,
  ): void {
    if (
      isSeedWarmupStructuralLockActive(
        this.warmupGenerations,
        this.currentGeneration,
      )
    ) {
      this.warmupDeferredFinalisation = [...imported, seed];
      return;
    }
    for (const creature of imported) finaliseExactZero(creature);
    finaliseExactZero(seed);
  }

  /**
   * Issue #4267: finalise the seed edges the warm-up structural lock deferred,
   * once it has lifted.
   *
   * Called at the first generation whose lock is released, before that
   * generation is scored. The lock predicate is read the same way every other
   * warm-up guard reads it, so a still-active lock leaves the seed untouched.
   * Only creatures still in the population are finalised: a deferred seed the
   * run has already replaced is left to its offspring, which are finalised by
   * their own producer boundaries.
   */
  public finaliseDeferredWarmupSeeds(): void {
    if (this.warmupDeferredFinalisation.length === 0) return;
    if (
      isSeedWarmupStructuralLockActive(
        this.warmupGenerations,
        this.currentGeneration,
      )
    ) {
      return;
    }
    const deferred = this.warmupDeferredFinalisation;
    this.warmupDeferredFinalisation = [];
    const live = new Set(this.population);
    for (const creature of deferred) {
      if (live.has(creature)) finaliseExactZero(creature);
    }
  }

  async populatePopulation(creature: Creature) {
    const epoch = this.abandonEpoch;
    const work = this.evolutionWork("mutation", epoch);
    this.warmupGenerations = readWarmupGenerationsFromCreature(creature);
    // Issue #4267: the population imported from `config.creatures` is already
    // in `this.population`; snapshot it before the mutated clones are built.
    const importedCreatures = [...this.population];

    // Issue #3138: gate every currentGeneration computation on the LOADED
    // creature's warm-up tag. When the loaded champion has graduated (no
    // `warmupGenerations` tag), warm-up is off for the whole call, so we skip
    // the population-max scan and the counter seeding entirely. This is the
    // "gate on the loaded creature only" rule: a still-warming immigrant in
    // `config.creatures` must never seed `currentGeneration` once the loaded
    // champion has graduated. The save boundary then strips both tags so the
    // output emerges warm-up-free.
    if (this.warmupGenerations > 0) {
      // Issue #2908: seed the lineage-accumulated generation counter
      // monotonically — fold the saved tag in via Math.max so no load path can
      // ever lower it (consistent with the monotonic tag write in #2831).
      // Issue #2945: also fold in the maximum currentGeneration across the whole
      // starting population (the prior champions loaded via config.creatures),
      // not just the primary seed. In production the primary seed is a tagless
      // factory template, so the accumulated lineage value lives only on those
      // population members — resuming from the seed alone restarts the counter
      // at 0 every run and the warm-up gate never lifts. Taking the maximum is
      // the cross-machine "always increase" point (Issue #3138): tagless clones
      // contribute 0 so they can never lower the counter.
      const populationMax = this.population.reduce(
        (m, c) => Math.max(m, readCurrentGenerationFromCreature(c)),
        0,
      );
      const seedGeneration = readCurrentGenerationFromCreature(creature);
      this.currentGeneration = Math.max(
        this.currentGeneration,
        seedGeneration,
        populationMax,
      );

      // Issue #2947: surface the resumed warm-up state exactly once at run start
      // so a frozen/resetting counter is obvious at a glance. The `source` makes
      // the #2945 bug self-evident: a tagless factory seed (source=population)
      // looks identical to a fresh start (source=none) without it.
      const lockActive = isSeedWarmupStructuralLockActive(
        this.warmupGenerations,
        this.currentGeneration,
      );
      let source: "primary-seed" | "population" | "none";
      if (this.currentGeneration <= 0) {
        source = "none";
      } else if (seedGeneration >= this.currentGeneration) {
        source = "primary-seed";
      } else if (populationMax >= this.currentGeneration) {
        source = "population";
      } else {
        source = "none";
      }
      getLogger().info(
        `warm-up: resumed currentGeneration=${this.currentGeneration} / ` +
          `warmupGenerations=${this.warmupGenerations} ` +
          `(lock ${lockActive ? "active" : "lifted"}, source=${source})`,
      );
      // Resuming already warm (lock lifted on resume) means no mid-run
      // transition will occur — suppress the lock-lift line so it only fires
      // on a genuine warm-up → warm transition during this run.
      this.warmupLockLiftLogged = !lockActive;
    }

    const mutator = new Mutator(
      this.config,
      undefined,
      undefined,
      this.squashEffectivenessTracker,
      // Issue #3971: seed mutations are proposals too — count them.
      this.mutationOperatorTelemetry,
    );
    mutator.setWarmupContext(this.warmupGenerations, this.currentGeneration);
    while (this.population.length < this.config.populationSize - 1) {
      const clonedCreature = creature.shallowClone();
      const creatures = [clonedCreature];
      // deno-lint-ignore no-await-in-loop
      if (!await mutator.mutateAsync(creatures, work)) {
        clonedCreature.dispose();
        this.markPhase("untracked");
        return;
      }
      work.report("population-repair", clonedCreature);
      // Issue #2302: Pass forwardOnly so self-connections are removed from
      // unmutated clones of forward-only creatures (fix() without the flag
      // preserves self-loops, which later crash prepareCreatureForBreeding).
      const isForwardOnly = creatures[0].forwardOnly === true ||
        (this.config.feedbackLoop !== true &&
          creatures[0].forwardOnly !== false);
      creatures[0].fix(isForwardOnly ? { forwardOnly: true } : undefined);
      this.population.push(creatures[0]);
    }

    this.population.unshift(creature);

    // Issue #4267: finalise the imported creatures and the primary seed once,
    // before UUID deduplication and scoring. While the seed warm-up structural
    // lock is active the zeroed dead-input edges are deferred to
    // `finaliseDeferredWarmupSeeds` rather than removed out from under the
    // warm-up window.
    this.finaliseSeededCreatures(importedCreatures, creature);

    const genus = new Genus();

    // Registration is performed cooperatively by the deduplicator.
    const breed = new Breed(genus, this.config);
    const deDuplicator = new DeDuplicator(breed, mutator);
    await deDuplicator.perform(
      this.population,
      this.evolutionWork("deduplication", epoch),
    );
    // Between phases: a stall after construction is not blamed on its last
    // operation.
    this.markPhase("untracked");
  }
}
