/**
 * @module
 *
 * The main thread's half of the worker protocol. A {@link WorkerHandler} owns
 * one Deno Worker (or an in-process mock when `direct` is set) and exposes the
 * jobs evolution farms out to it — evaluate, train, discover, breed, compact,
 * and their variants — as promises.
 *
 * {@link RequestData} and {@link ResponseData} are the message contract with
 * `WorkerProcessor.ts`, which runs the other half inside the worker. Reach for
 * this module when adding a new kind of worker job: the request/response pair
 * must be extended on both sides.
 *
 * Lifecycle (spawn, in-flight request tracking, termination) is inherited from
 * `WorkerHandlerBase`. The handler is deliberately loud about start-up
 * problems: a worker that fails to initialise rejects its pending work with the
 * captured error rather than hanging or reporting an empty result.
 */
import { assert } from "@std/assert";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";
import { addTag, getTag } from "@stsoftware/tags/mod";
import type { CostName } from "@costs";
import type { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type {
  CreatureExport,
  CreatureTrace,
} from "@architecture/CreatureInterfaces.ts";
import type {
  CoordinatedStructuralCandidate,
} from "@architecture/ErrorGuidedStructuralEvolution/CoordinatedStructuralCandidate.ts";
import type {
  DiscoveryAnalysisOutcome,
  RemovalCandidate,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import type {
  CandidateHarmfulNeuron,
  CandidateNeuron,
  CandidateSquash,
  CandidateSynapse,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { BreedingSubPhaseTiming } from "@config/TrainingEvent.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import type { NeatConfig } from "@config/NeatConfig.ts";
import type { RequiredOutputRange } from "@config/OutputRangeConfig.ts";
import type { RequiredRustScorerConfig } from "@config/RustScorerConfig.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import type { WasmCacheConfig } from "@config/WasmCacheConfig.ts";
import type { RecordCoverageReport } from "@architecture/ErrorGuidedStructuralEvolution/RecordCoverage.ts";
import { getLogger } from "@utils/Logger.ts";
import { openWorkerDiscoveryGpuLifecycle } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import { clearForGc } from "@utils/ReleasableRef.ts";
import type {
  CoreCompactRefusal,
  CoreCompactVariantsRequest,
  CoreCompactVariantsSuccess,
} from "@wasm/WasmCompactCreature.ts";
import {
  getInitTimeoutMs,
  WorkerHandlerBase,
} from "@workers/WorkerHandlerBase.ts";
import type { WorkerInterface } from "@workers/WorkerInterface.ts";
import {
  loadWasmActivationInitPayloadAsync,
} from "@workers/WasmActivationPayload.ts";
import { isWasmActivationAvailable } from "@wasm/mod.ts";
import { MockWorker } from "@multithreading/workers/MockWorker.ts";

// Re-export shared types for backwards compatibility.
export type {
  WasmActivationInitPayload,
} from "@workers/WasmActivationPayload.ts";
export {
  fetchWasmForWorkers,
  isWasmActivationPayloadAvailable,
  loadWasmActivationInitPayload,
  loadWasmActivationInitPayloadAsync,
} from "@workers/WasmActivationPayload.ts";

/**
 * Data structure for requests sent to workers.
 *
 * Defines the format of messages sent from the main thread to worker threads
 * for various operations like evaluation, training, and discovery.
 */
export interface RequestData {
  /** Unique identifier for the task */
  taskID: number;
  /** Debug flag for verbose logging */
  debug?: boolean;
  /** Initialization data for worker setup */
  initialize?: {
    /** Directory containing the dataset */
    dataSetDir: string;
    /** Name of the cost function to use */
    costName: CostName;
    /**
     * When true, enables verbose NEAT-AI-Discovery logging inside the worker
     * by exporting `NEAT_AI_DISCOVERY_VERBOSE=1` before any discovery calls.
     *
     * Note (29-Dec-2025): This is only best-effort - it requires env permissions
     * in the worker runtime. When unavailable, discovery still runs, just without
     * Rust verbose logs.
     */
    discoveryVerbose?: boolean;
    /**
     * Issue #4200: the parent's teardown latch. The worker adopts it, so once
     * the parent begins teardown the worker starts no new GPU probe, native
     * Discovery analysis or Discovery library load. Omitted for a direct
     * (in-process) worker, which must not bind the parent isolate to it.
     */
    discoveryTeardownLatch?: SharedArrayBuffer;
    /** Parent-owned native admission ID; zero refuses GPU work on old builds. */
    discoveryGpuLifecycleId?: number;
    /**
     * Optional WASM activation bootstrap payload.
     *
     * When provided, the worker will synchronously initialise the WASM
     * activation module during startup, ensuring worker-side scoring/training
     * uses the same WASM activation implementation as the main thread.
     */
    wasmActivation?:
      import("../../workers/WasmActivationPayload.ts").WasmActivationInitPayload;
    /**
     * Issue #1567: Optional WASM cache configuration to apply at startup.
     *
     * When provided, the worker will set its LRU cache caps to match the
     * main thread configuration, preventing mismatches between main-thread
     * and worker-side cache sizing.
     */
    wasmCache?: WasmCacheConfig;
    /**
     * Issue #1620: Optional per-output range constraints.
     *
     * When provided, the worker applies an additive penalty to the
     * evaluation error for outputs that fall outside the specified ranges.
     */
    outputRanges?: ReadonlyArray<RequiredOutputRange>;
    /**
     * Issue #3865: the run's resolved Rust scorer config.
     *
     * When provided, the worker scores with this config rather than
     * re-deriving one from its own `NEAT_AI_RUST_SCORER_*` environment, so an
     * explicit `NeatOptions.rustScorer` reaches the per-creature path and the
     * two scoring call sites cannot drift apart.
     */
    rustScorer?: RequiredRustScorerConfig;
    /**
     * Per-output weights for the weighted MSE / RMSE. When provided, the
     * worker scores with `rust_scorer --output-weights`; there is no WASM
     * fallback for a weighted request.
     */
    outputWeights?: readonly number[];
  };
  /** Creature evaluation request */
  evaluate?: {
    /** Creature export object (passed directly, no JSON serialisation) */
    creature: CreatureExport;
    /** Whether to use feedback loop evaluation */
    feedbackLoop: boolean;
  };
  /** Creature training request */
  train?: {
    /** Creature export object (passed directly, no JSON serialisation) */
    creature: CreatureExport;
    /** Training configuration options */
    options: TrainOptions;
  };
  /** Echo request for testing worker communication */
  echo?: {
    /** Message to echo back */
    message: string;
    /** Duration to wait before responding */
    ms: number;
  };
  /** Creature discovery request */
  discover?: {
    /** Creature export object (passed directly, no JSON serialisation) */
    creature: CreatureExport;
    /** NEAT configuration (frozen, concrete values) */
    config: NeatConfig;
  };
  /**
   * Issue #1567: Dynamically update WASM cache caps in a running worker.
   *
   * Allows the main thread to reduce cache limits under memory pressure
   * without restarting workers.
   */
  configureCache?: WasmCacheConfig;
  /**
   * Issue #1567: Request current cache statistics from the worker.
   *
   * When true, the worker responds with its current cache occupancy
   * and configured limits, giving the main thread visibility into
   * worker-side memory consumption.
   */
  requestCacheStats?: boolean;
  /** Creature breeding request (Issue #1026) */
  breed?: {
    /** Independent random stream for a seeded breeding request. */
    seed?: number;
    /** Mother creature export object (passed directly, no JSON serialisation) */
    mother: CreatureExport;
    /** The mother's score, which her export does not hold. */
    motherScore?: number;
    /** Father creature export object (passed directly, no JSON serialisation) */
    father: CreatureExport;
    /** Genetic compatibility threshold for crossover */
    geneticCompatibilityThreshold: number;
    /** Whether to create forward-only offspring */
    forwardOnly: boolean;
  };
  /**
   * Both compaction variants of one creature (Issue #4316). The main thread
   * builds the request and turns the answer into Creatures.
   */
  compactVariants?: {
    /** Core's `compact_creature` variants request */
    request: CoreCompactVariantsRequest;
  };
}

/**
 * Data structure for responses received from workers.
 *
 * Defines the format of messages sent from worker threads back to the main thread
 * containing results of various operations.
 */
export interface ResponseData {
  /** Unique identifier for the task */
  taskID: number;
  /** Debug flag for verbose logging */
  debug?: boolean;
  /** Duration of the operation in milliseconds */
  duration: number;
  /**
   * Error details when the worker failed to process the request.
   *
   * Issue #1761: Standardised error field consistent with the intelligent
   * design worker, preserving error name, message, and stack trace.
   */
  error?: {
    /** Error name (when available) */
    name?: string;
    /** Error message */
    message: string;
    /** Stack trace (when available) */
    stack?: string;
  };
  /** Initialization response */
  initialize?: {
    /** Status of the initialization */
    status: string;
    /** Error message when status is not OK (Issue #1260) */
    error?: string;
  };
  /** Evaluation response */
  evaluate?: {
    /** Error value from the evaluation */
    error: number;
  };
  /** Training response */
  train?: {
    /** Unique identifier for the training session */
    ID: string;
    /** Trained creature export object (passed directly, no JSON serialisation) */
    creature: CreatureExport;
    /** Error value after training */
    error: number;
    /** Trace data object (passed directly, no JSON serialisation) */
    trace: CreatureTrace;
    /** Optional compact creature representation */
    compact?: CreatureExport;
    /** Optional backtracked creature representation */
    backtracked?: CreatureExport;
    /** Optional forward creature representation */
    forward?: CreatureExport;
    /**
     * `true` when a deadline-capable native trainer stopped the run at its
     * deadline (Issue #4119). Set only by such a trainer; absent for the
     * TypeScript loop and legacy engines, whose responses carry no such key.
     */
    timedOut?: TrainingResult["timedOut"];
    /**
     * The measure `error` was taken from (Issue #4119). Set only by a
     * deadline-capable native trainer; absent for the TypeScript loop and
     * legacy engines, whose responses carry no such key.
     */
    bestMeasure?: TrainingResult["bestMeasure"];
  };
  /** Echo response */
  echo?: {
    /** Echoed message */
    message: string;
  };
  /** Discovery response */
  discover?: {
    /** Unique identifier for the discovery session */
    ID: string;
    /** Optional helpful synapses to add */
    addHelpfulSynapses?: CandidateSynapse[];
    /** Optional helpful neurons to add */
    addHelpfulNeurons?: CandidateNeuron[];
    /**
     * Optional coordinated structural candidates (epistatic groups).
     *
     * These are ordered multi-op candidates emitted by the Rust discovery
     * engine. They must be applied together to have a chance of improving
     * fitness.
     */
    coordinatedStructuralCandidates?: CoordinatedStructuralCandidate[];
    /** Optional harmful synapse to remove */
    removeHarmfulSynapse?: CandidateSynapse;
    /** Optional harmful neurons to remove */
    removeHarmfulNeurons?: CandidateHarmfulNeuron[];
    /** Optional low-impact neurons to remove (from Rust focus ranking) */
    removalCandidates?: RemovalCandidate[];
    /**
     * Issue #3774: Pre-cap count of removal candidates when the wire payload
     * was truncated to {@link DISCOVERY_WIRE_REMOVAL_CANDIDATE_CAP}. Absent
     * when the full set fit on the wire.
     */
    removalCandidatesTotal?: number;
    /**
     * Issue #3774: On-disk checkpoint of the full `DiscoverResult`, written
     * before the worker→main return so an OOM on the wire path does not lose
     * completed analysis.
     */
    resultCheckpointPath?: string;
    /** Optional candidate activation functions */
    candidateSquashes?: CandidateSquash[];
    /** Time spent re-scoring candidates (ms) - set by DiscoveryRunner after evaluation */
    reScoringTime?: number;
    /**
     * Issue #1020: Improved creature JSON for direct addition to population.
     *
     * When discovery finds an improvement, the improved creature is included here
     * so it can be added directly to the population without applying changes to
     * the current fittest (which may have evolved during the discovery process).
     */
    improvedCreature?: CreatureExport;
    /**
     * Issue #2737: Set to `true` when the worker's discovery run aborted at
     * the analysis-extension boundary because the V8 heap was at
     * MemoryMonitor CRITICAL pressure. The candidate fields above are
     * `undefined` in this case. The parent thread translates this signal
     * into a `"heap_critical_skip"` `discovery_complete` outcome so callers
     * can distinguish a memory-pressure skip from a genuine `"no_change"`
     * result.
     */
    heapAbortedAtExtensionBoundary?: boolean;
    /**
     * How far the analysis phase got. The parent thread maps a non-`"completed"`
     * value to an `"analysis_incomplete"` discovery_complete outcome
     * (Issue #4245).
     */
    analysisOutcome?: DiscoveryAnalysisOutcome;
    /** Record-phase figures of a `skipped-record-coverage` result (GRQ #5914). */
    recordCoverage?: RecordCoverageReport;
  };
  /**
   * Issue #1567: Response after applying cache configuration.
   */
  configureCache?: {
    /** Status of the configuration change */
    status: string;
  };
  /**
   * Issue #1567: Worker cache statistics response.
   */
  cacheStats?: {
    /** Current number of entries in the activation LRU cache */
    activationCacheCount: number;
    /** Configured maximum for activation LRU cache */
    activationCacheMax: number;
    /** Current number of entries in the compilation cache */
    compilationCacheSize: number;
    /** Configured maximum for compilation cache */
    compilationCacheMax: number;
  };
  /** Breeding response (Issue #1026) */
  breed?: {
    /** Offspring creature export object (undefined if breeding failed) */
    offspring?: CreatureExport;
    /** Whether breeding succeeded */
    success: boolean;
    /**
     * Issue #2324: Sub-phase timing from the worker's breeding operation.
     * Only present when breeding succeeded and the worker captured timing.
     */
    subPhaseTiming?: BreedingSubPhaseTiming;
  };
  /** Compaction variants response (Issue #4316) */
  compactVariants?: {
    /** Core's answer: both variants, or its refusal */
    answer: CoreCompactVariantsSuccess | CoreCompactRefusal;
  };
}

// Re-export WorkerInterface for backwards compatibility.
export type { WorkerInterface } from "@workers/WorkerInterface.ts";

/**
 * Manages communication with worker threads for parallel processing.
 *
 * Extends WorkerHandlerBase for shared lifecycle management (Issue #1600).
 *
 * @example
 * ```ts
 * const worker = new WorkerHandler("./data", "MSE", false);
 * const result = await worker.evaluate(creature, false);
 * getLogger().info(`Evaluation error: ${result.evaluate?.error}`);
 * ```
 */
export class WorkerHandler
  extends WorkerHandlerBase<RequestData, ResponseData> {
  /**
   * Creates a new WorkerHandler instance.
   *
   * @param dataSetDir - Directory containing the dataset
   * @param costName - Name of the cost function to use
   * @param direct - Whether to use direct (mock) worker or Web Worker
   * @param wasmCache - Issue #1567: Optional WASM cache configuration to propagate to the worker
   * @param outputRanges - Issue #1620: Optional per-output range constraints for fitness penalty
   * @param rustScorer - Issue #3865: Optional resolved Rust scorer config to propagate to the worker
   * @param outputWeights - Optional per-output weights for the weighted MSE / RMSE, applied by `rust_scorer`
   */
  constructor(
    dataSetDir: string,
    costName: CostName,
    direct: boolean,
    wasmCache?: WasmCacheConfig,
    outputRanges?: ReadonlyArray<RequiredOutputRange>,
    rustScorer?: RequiredRustScorerConfig,
    outputWeights?: readonly number[],
  ) {
    let rejectInitError: ((err: Error) => void) | null = null;
    const initErrorPromise: Promise<never> = new Promise((_, reject) => {
      rejectInitError = reject;
    });

    const discoveryVerbose = (() => {
      try {
        const value = Deno.env.get("NEAT_AI_DISCOVERY_VERBOSE");
        if (!value) return false;
        const normalised = value.trim().toLowerCase();
        return normalised === "1" || normalised === "true" ||
          normalised === "yes";
      } catch {
        return false;
      }
    })();

    const workerUrl = new URL("./deno/worker.ts", import.meta.url).href;

    // Temporary variable for initWorkerError capture before super() completes.
    let capturedInitError: Error | undefined;
    const onInitError = (err: Error) => {
      if (!capturedInitError) capturedInitError = err;
      rejectInitError?.(err);
      rejectInitError = null;
    };

    const workerLabel = "worker-" +
      (++WorkerHandler.nextWorkerIDForConstruction);
    const worker = WorkerHandlerBase.createWorkerOrMock<RequestData>(
      direct,
      workerUrl,
      workerLabel,
      () => new MockWorker() as unknown as WorkerInterface<RequestData>,
      onInitError,
    );

    const INIT_RESPONSE_TIMEOUT_MS = getInitTimeoutMs();

    // Build init ready promise via deferred pattern since super() must be
    // called before we can use `this`.
    let resolveInitReady!: (value: ResponseData) => void;
    let rejectInitReady!: (err: Error) => void;
    const initReady = new Promise<ResponseData>((resolve, reject) => {
      resolveInitReady = resolve;
      rejectInitReady = reject;
    });

    super(worker, initReady);

    // Transfer captured init error.
    this.initWorkerError = capturedInitError;

    // Now perform async initialisation.
    (async () => {
      // Issue #2112: Gracefully handle WASM payload load failure.
      // For direct/mock workers the main thread's WASM is shared, so
      // a missing payload is non-fatal when WASM is already loaded.
      let wasmPayload:
        | import("../../workers/WasmActivationPayload.ts").WasmActivationInitPayload
        | undefined;
      try {
        wasmPayload = await loadWasmActivationInitPayloadAsync();
      } catch (wasmErr) {
        if (direct && isWasmActivationAvailable()) {
          getLogger().warn(
            "[WorkerHandler] WASM payload load failed but WASM is available in the main thread; proceeding without payload for direct worker.",
          );
        } else {
          throw wasmErr;
        }
      }
      if (!direct && !this.discoveryTeardownLatch.hasBegun()) {
        this.discoveryGpuLifecycle = openWorkerDiscoveryGpuLifecycle();
      }
      const data: RequestData = {
        taskID: this.taskID++,
        initialize: {
          dataSetDir: dataSetDir,
          costName: costName,
          discoveryVerbose,
          discoveryTeardownLatch: direct
            ? undefined
            : this.discoveryTeardownLatch.buffer,
          discoveryGpuLifecycleId: direct
            ? undefined
            : this.discoveryGpuLifecycle?.id ?? 0,
          wasmActivation: wasmPayload,
          wasmCache,
          outputRanges: outputRanges && outputRanges.length > 0
            ? outputRanges
            : undefined,
          rustScorer,
          outputWeights,
        },
      };

      const result = await this.createInitSequence(
        data,
        initErrorPromise,
        INIT_RESPONSE_TIMEOUT_MS,
        workerLabel,
      );
      // Init complete: do not allow init error to affect anything else.
      rejectInitError = null;
      assert(
        result.initialize?.status === "OK",
        result.initialize?.error ?? "Worker initialization failed",
      );
      return result;
    })().then(resolveInitReady, (error: unknown) => {
      this.beginTeardown();
      this.releaseDiscoveryGpuLifecycle();
      rejectInitReady(
        error instanceof Error ? error : new Error(String(error)),
      );
    });
  }

  /** Static counter used during construction (before super assigns workerID). */
  private static nextWorkerIDForConstruction = 0;

  echo(message: string, ms: number) {
    const data: RequestData = {
      taskID: this.taskID++,
      echo: {
        message: message,
        ms: ms,
      },
    };

    return this.makePromiseDeferred(data);
  }

  evaluate(creature: Creature, feedbackLoop: boolean) {
    const data: RequestData = {
      taskID: this.taskID++,
      evaluate: {
        creature: creature.exportJSON(),
        feedbackLoop,
      },
    };

    return this.makePromiseDeferred(data, () => {
      // Clear large creature data after structured clone completes.
      // The worker now has its own deep copy; the main thread no longer
      // needs the original export, so release it to reduce GC pressure.
      clearForGc(data.evaluate!, "creature");
    });
  }

  train(creature: Creature, options: TrainOptions) {
    return this.trainTracked(creature, options, CreatureUtil.makeUUID(creature))
      .response;
  }

  /**
   * Dispatch a training task and expose its task id (GRQ #4489).
   *
   * The task id is what lets the caller cancel the request when the task is
   * given up on. Without it, NEAT's stuck-task watchdog could only forget its
   * own bookkeeping while the worker request stayed in flight for the rest of
   * the run — every abandoned task then reported no error, no timing and no
   * partial result.
   *
   * The label names the task in its failure if the worker is quarantined while
   * the task is still queued, so it is not reported with another task's reason
   * (Issue #4095).
   *
   * @param creature the creature to train
   * @param options training options for the worker
   * @param label the caller's identity for the task, e.g. the creature uuid
   * @returns the dispatched task id and the response promise
   */
  trainTracked(
    creature: Creature,
    options: TrainOptions,
    label: string,
  ): { taskID: number; response: Promise<ResponseData> } {
    const json = creature.exportJSON();

    delete json.tags;

    addTag(
      json,
      "untrained-error",
      `${getTag(creature, "error")}`,
    );
    addTag(
      json,
      "untrained-score",
      `${creature.score}`,
    );

    const data: RequestData = {
      taskID: this.taskID++,
      train: {
        creature: json,
        options: options,
      },
    };

    // Issue #2161: Track train as a long-running task.
    this.incrementLongRunningTaskCount();
    const response = this.makePromiseDeferred(data, () => {
      // Clear large creature data after structured clone completes.
      clearForGc(data.train!, "creature");
    }, label).finally(() => {
      this.decrementLongRunningTaskCount();
    });

    return { taskID: data.taskID, response };
  }

  discover(creature: Creature, config: NeatConfig) {
    // Strip non-cloneable properties so postMessage structured clone succeeds.
    // Logger and RNG instances are process-local and cannot be cloned.
    const configForWorker = { ...config } as Record<string, unknown>;
    delete configForWorker.logger;
    delete configForWorker.rng;

    const data: RequestData = {
      taskID: this.taskID++,
      discover: {
        creature: creature.exportJSON(),
        config: configForWorker as NeatConfig,
      },
    };

    getLogger().info(
      `[WorkerHandler] Posting discovery request to worker (taskID: ${data.taskID})`,
    );

    // Issue #2161: Track discover as a long-running task.
    this.incrementLongRunningTaskCount();
    // The creature uuid labels the task so a quarantine of this worker names
    // it (Issue #4095).
    return this.makePromiseDeferred(data, () => {
      // Clear large creature data after structured clone completes.
      clearForGc(data.discover!, "creature");
    }, CreatureUtil.makeUUID(creature)).finally(() => {
      this.decrementLongRunningTaskCount();
    });
  }

  /**
   * Dynamically update WASM cache caps in the worker.
   *
   * Issue #1567: Allows the main thread to adjust worker cache limits
   * at runtime, e.g. under memory pressure.
   *
   * @param config - Cache configuration to apply
   * @returns Promise resolving to the response data
   */
  configureCache(config: WasmCacheConfig) {
    const data: RequestData = {
      taskID: this.taskID++,
      configureCache: config,
    };

    return this.makePromiseDeferred(data);
  }

  /**
   * Request current cache statistics from the worker.
   *
   * Issue #1567: Gives the main thread visibility into worker-side
   * cache occupancy and configured limits.
   *
   * @returns Promise resolving to the response data with cache stats
   */
  requestCacheStats() {
    const data: RequestData = {
      taskID: this.taskID++,
      requestCacheStats: true,
    };

    return this.makePromiseDeferred(data);
  }

  /**
   * Breeds two creatures to produce offspring.
   *
   * Issue #1026: Parallelise breeding loop using worker pool.
   *
   * @param mother - The mother creature
   * @param father - The father creature
   * @param geneticCompatibilityThreshold - Threshold for genetic compatibility
   * @param forwardOnly - Whether to create forward-only offspring
   * @returns Promise resolving to the response data
   */
  breed(
    mother: Creature,
    father: Creature,
    geneticCompatibilityThreshold: number,
    forwardOnly: boolean,
  ) {
    // Allocate before dispatch so worker scheduling cannot choose the seed.
    const seed = seedForElsewhere();
    const data: RequestData = {
      taskID: this.taskID++,
      breed: {
        seed,
        mother: mother.exportJSON(),
        motherScore: mother.score,
        father: father.exportJSON(),
        geneticCompatibilityThreshold,
        forwardOnly,
      },
    };

    return this.makePromiseDeferred(data, () => {
      // Clear large creature data after structured clone completes.
      clearForGc(data.breed!, "mother");
      clearForGc(data.breed!, "father");
    });
  }

  /**
   * Run core's variants compaction in the worker (Issue #4316): one synchronous
   * call which would otherwise hold the main thread.
   *
   * @param request - The request built by `compactVariantsRequest`; the caller
   *   keeps its own reference for reading the answer
   * @returns Promise resolving to the response data
   */
  compactVariants(request: CoreCompactVariantsRequest) {
    const data: RequestData = {
      taskID: this.taskID++,
      compactVariants: { request },
    };

    return this.makePromiseDeferred(data, () => {
      // Release the message's reference after the structured clone.
      clearForGc(data.compactVariants!, "request");
    });
  }
}
