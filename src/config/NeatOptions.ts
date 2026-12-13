import type { Logger, LogLevel } from "@utils/Logger.ts";
import type { RandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import type { TrainingEventCallback } from "@config/TrainingEvent.ts";
import type { AdaptiveMutationThresholds } from "@config/AdaptiveMutationThresholds.ts";
import type { CompatibilityGatingConfig } from "@config/CompatibilityGatingConfig.ts";
import type { SelectionPressureConfig } from "@config/SelectionPressureConfig.ts";
import type { DiscoveryMinCandidatesPerCategory } from "@config/DiscoveryMinCandidatesPerCategory.ts";
import type { FineTunePopulationConfig } from "@config/FineTunePopulationConfig.ts";
import type { FitnessSharingConfig } from "@config/FitnessSharingConfig.ts";
import type { RandomImmigrantsConfig } from "@config/RandomImmigrantsConfig.ts";
import type { SpeciesStagnationConfig } from "@config/SpeciesStagnationConfig.ts";
import type { NeatArguments } from "@config/NeatArguments.ts";
import type { PlateauDetectionConfig } from "@neat/PlateauDetector.ts";
import type { QuantumStepConfig } from "@config/QuantumStepConfig.ts";
import type { BiasRegularisationConfig } from "@config/BiasRegularisationConfig.ts";
import type { MemoryConfig } from "@config/MemoryConfig.ts";
import type { DiscoveryCacheConfig } from "@config/DiscoveryCacheConfig.ts";
import type { DiskSpaceConfig } from "@config/DiskSpaceConfig.ts";
import type { WasmCacheConfig } from "@config/WasmCacheConfig.ts";
import type { WeightRegularisationConfig } from "@config/WeightRegularisationConfig.ts";
import type { OutputRange } from "@config/OutputRangeConfig.ts";
import type { WorkerThreadCapConfig } from "@config/WorkerThreadCapConfig.ts";
import type { MCMCConfig } from "@config/MCMCConfig.ts";
import type { AdaptivePopulationConfig } from "@config/AdaptivePopulationConfig.ts";
import type { ParallelEvaluationConfig } from "@config/ParallelEvaluationConfig.ts";
import type { SquashEffectivenessConfig } from "@config/SquashEffectivenessConfig.ts";
import type { SquashBudgetConfig } from "@config/SquashBudgetConfig.ts";
import type { RustScorerConfig } from "@config/RustScorerConfig.ts";
import type { RacingConfig } from "@config/RacingConfig.ts";
import type { EvaluationArchiveConfig } from "@config/EvaluationArchiveConfig.ts";
import type { EvolutionControlConfig } from "@config/EvolutionControlConfig.ts";
import type { PreSelectionConfig } from "@config/PreSelectionConfig.ts";
import type { TrainingGainLogConfig } from "@config/TrainingGainLogConfig.ts";

/** Converts number to number | string; recursively for plain numeric config objects. */
export type CoerceNumeric<T> = T extends number ? number | string
  : T extends readonly (infer _U)[] ? T
  : T extends object ? { [K in keyof T]: CoerceNumeric<T[K]> }
  : T;

/** Keys that are numeric scalars from CLI - coerce to allow string. Non-numeric/complex types are omitted. */
type NumericOptionKeys =
  | "creativeThinkingConnectionCount"
  | "dataSetPartitionBreak"
  | "trainingSampleRate"
  | "focusRate"
  | "targetError"
  | "costOfGrowth"
  | "iterations"
  | "populationSize"
  | "elitism"
  | "mutationRate"
  | "mutationAmount"
  | "timeoutMinutes"
  | "trainPerGen"
  | "trainingTaskTimeoutMinutes"
  | "log"
  | "trainingBatchSize"
  | "threads"
  | "maximumBiasAdjustmentScale"
  | "maximumWeightAdjustmentScale"
  | "structuralWeightScale"
  | "structuralNewbornGraceRounds"
  | "skipConnectionRate"
  | "skipMinRunLength"
  | "deepChainSquashBias"
  | "deepChainMinLength"
  | "sparseRatio"
  | "globalBreedingRate"
  | "diversityBreedingRate"
  | "geneticCompatibilityThreshold"
  | "interSpeciesCrossoverThreshold"
  | "syntheticAlignmentThreshold"
  | "discoverySampleRate"
  | "discoveryRecordTimeOutMinutes"
  | "discoveryMinRecordCoverage"
  | "discoveryAnalysisTimeoutMinutes"
  | "discoveryBatchSize"
  | "discoveryBufferSize"
  | "discoveryRustFlushRecords"
  | "discoveryRustFlushBytes"
  | "discoveryMaxNeurons"
  | "discoveryAnalysisChunkSize"
  | "discoveryAnalysisPerChunkMaxMs"
  | "discoveryDrainEveryNBatches"
  | "discoveryReplayMaxSingles"
  | "discoveryReplayMaxPairwise"
  | "discoveryReplayMaxTriples"
  | "discoveryReplayConcurrency"
  | "discoveryReplayTimeoutMinutes"
  | "discoveryReplayMinTimeMinutes"
  | "maxCRISPRsPerGeneration"
  | "maxDedupRetries"
  | "heavyTaskWorkerCount"
  | "maxConcurrentDiscoveries"
  | "skipTrainingAfterConsecutiveRegressions"
  | "skipTrainingAfterPopulationNoProgress"
  | "skipTrainingAfterPopulationRegressions";

/**
 * Options for NEAT configuration.
 * All properties are optional; defaults are applied in createNeatConfig().
 * For discoveryMinCandidatesPerCategory, adaptiveMutationThresholds and
 * plateauDetection, you can specify partial overrides and defaults will be merged in.
 */
export type NeatOptions =
  & Omit<
    Partial<NeatArguments>,
    | "discoveryMinCandidatesPerCategory"
    | "adaptiveMutationThresholds"
    | "plateauDetection"
    | "weightRegularisation"
    | "biasRegularisation"
    | "quantumStep"
    | "fineTunePopulation"
    | "discoveryCache"
    | "discoveryDiskSpace"
    | "wasmCache"
    | "rustScorer"
    | "racing"
    | "evaluationArchive"
    | "evolutionControl"
    | "preSelection"
    | "trainingGainLog"
    | "memory"
    | "workerThreadCap"
    | "mcmc"
    | "adaptivePopulation"
    | "parallelEvaluation"
    | "squashEffectiveness"
    | "squashBudget"
    | "fitnessSharing"
    | "randomImmigrants"
    | "speciesStagnation"
    | "compatibilityGating"
    | "selectionPressure"
    | "outputRanges"
    | "logger"
    | "rng"
    | "onTrainingEvent"
  >
  & {
    /** Partial overrides for minimum candidates per category (defaults applied if not specified) */
    discoveryMinCandidatesPerCategory?: DiscoveryMinCandidatesPerCategory;
    /** Partial overrides for adaptive mutation thresholds (defaults applied if not specified) */
    adaptiveMutationThresholds?: AdaptiveMutationThresholds;
    /** Partial overrides for plateau detection configuration (defaults applied if not specified) */
    plateauDetection?: PlateauDetectionConfig;
    /** Partial overrides for weight regularisation configuration (defaults applied if not specified) */
    weightRegularisation?: WeightRegularisationConfig;
    /** Partial overrides for bias regularisation configuration (defaults applied if not specified) */
    biasRegularisation?: BiasRegularisationConfig;
    /** Partial overrides for quantum step configuration (defaults applied if not specified) */
    quantumStep?: QuantumStepConfig;
    /** Partial overrides for fine-tune population configuration (defaults applied if not specified) */
    fineTunePopulation?: FineTunePopulationConfig;
    /** Partial overrides for discovery cache eviction configuration (defaults applied if not specified) */
    discoveryCache?: DiscoveryCacheConfig;
    /** Partial overrides for discovery disk space monitoring configuration (defaults applied if not specified) */
    discoveryDiskSpace?: DiskSpaceConfig;
    /** Partial overrides for WASM cache configuration (defaults applied if not specified) */
    wasmCache?: WasmCacheConfig;
    /**
     * Partial overrides for the external Rust scorer (Issue #3865).
     *
     * **Precedence: an explicit option beats the environment, and the
     * environment beats the built-in default.** A field set here wins outright;
     * a field left out falls through to the matching `NEAT_AI_RUST_SCORER_*`
     * variable, and then to the default. So `rustScorer: { enabled: false }`
     * keeps the native path off even when `NEAT_AI_RUST_SCORER_ENABLED=1` is
     * exported — the direction that would otherwise fail open silently.
     *
     * Omitting the key entirely resolves to exactly the env-derived config, so
     * a caller who sets nothing sees no behaviour change.
     */
    rustScorer?: RustScorerConfig;
    /**
     * Partial overrides for racing / early-exit scoring (Issue #3928).
     *
     * Off unless `enabled: true`. When on, native batch scoring abandons a
     * creature as soon as it cannot catch the leader; survivors still receive
     * an exact full-corpus score. See `docs/RACING.md`.
     */
    racing?: RacingConfig;
    /**
     * Partial overrides for the evaluation archive (Issue #3929).
     *
     * Off unless `enabled: true`. When on, every exact fitness evaluation is
     * appended to a versioned, size-bounded JSONL archive of
     * `(descriptor, score)` pairs. See `docs/EVALUATION_ARCHIVE.md`.
     */
    evaluationArchive?: EvaluationArchiveConfig;
    /**
     * Partial overrides for evolution control — model management (Issue #3931).
     *
     * `strategy: "none"` (the default) evaluates every creature exactly every
     * generation, as every build before this one did. See
     * `docs/EVOLUTION_CONTROL.md`.
     */
    evolutionControl?: EvolutionControlConfig;
    /**
     * Partial overrides for offspring pre-selection (Issue #3932).
     *
     * `ratio: 1` / `screen: "none"` (the defaults) breed exactly the offspring
     * the population budget calls for and screen none of them, as every build
     * before this one did. See `docs/PRE_SELECTION.md`.
     */
    preSelection?: PreSelectionConfig;
    /**
     * Partial overrides for the training-gain log (Issue #3934).
     *
     * `enabled: false` (the default) writes nothing and touches no disk, as
     * every build before this one did. See `docs/TRAINING_GAIN_LOG.md`.
     */
    trainingGainLog?: TrainingGainLogConfig;
    /** Partial overrides for memory monitoring configuration (defaults applied if not specified) */
    memory?: MemoryConfig;
    /** Partial overrides for worker thread cap configuration (defaults applied if not specified) */
    workerThreadCap?: WorkerThreadCapConfig;
    /** Partial overrides for MCMC acceptance configuration (defaults applied if not specified) */
    mcmc?: MCMCConfig;
    /** Partial overrides for adaptive population sizing configuration (defaults applied if not specified) */
    adaptivePopulation?: AdaptivePopulationConfig;
    /** Partial overrides for parallel evaluation configuration (defaults applied if not specified) */
    parallelEvaluation?: ParallelEvaluationConfig;
    /** Partial overrides for squash effectiveness tracker configuration (defaults applied if not specified) */
    squashEffectiveness?: SquashEffectivenessConfig;
    /** Opt-in squash budget / activation prior (Issue #3263). Empty allow-list = free mix (default). */
    squashBudget?: SquashBudgetConfig;
    /** Partial overrides for fitness sharing configuration (Issue #2453, defaults applied if not specified) */
    fitnessSharing?: FitnessSharingConfig;
    /** Partial overrides for random-immigrants configuration (Issue #2933, defaults applied if not specified) */
    randomImmigrants?: RandomImmigrantsConfig;
    /** Partial overrides for species stagnation configuration (Issue #2454, defaults applied if not specified) */
    speciesStagnation?: SpeciesStagnationConfig;
    /** Partial overrides for compatibility gating configuration (Issue #2455, defaults applied if not specified) */
    compatibilityGating?: CompatibilityGatingConfig;
    /** Partial overrides for selection-pressure configuration (Issue #2929, defaults applied if not specified) */
    selectionPressure?: SelectionPressureConfig;
    /**
     * Optional per-output range constraints (Issue #1620).
     *
     * When specified, creatures that produce outputs outside these ranges
     * receive a fitness penalty proportional to the excess. Each element
     * corresponds to one output neuron, in order.
     */
    outputRanges?: readonly OutputRange[];
    /**
     * Custom logger instance. When provided, all NEAT-AI log output is
     * routed through this logger instead of the default console logger.
     */
    logger?: Logger;
    /**
     * Log level filter when using the default console logger.
     * Ignored when a custom `logger` is provided.
     * Default: "info"
     */
    logLevel?: LogLevel;
    /**
     * Seed for reproducible random number generation.
     *
     * Issue #1400: When provided, all stochastic operations (mutation,
     * selection, breeding, shuffling) use a deterministic xoshiro256**
     * PRNG seeded with this value, and neuron UUIDs are drawn from the
     * seeded stream too (Issue #4261). With the same seed, starting
     * creature, data and options, `threads: 1`, `trainPerGen: 0` and no
     * `timeoutMinutes`, two runs produce the same champion. Background
     * training (`trainPerGen` > 0) merges its results in whichever
     * generation it finishes, and `timeoutMinutes` stops on the clock, so
     * the seed does not control either.
     *
     * When omitted, an unseeded RNG backed by `Math.random()` is used
     * for backward compatibility.
     */
    seed?: number;
    /**
     * Custom random number generator instance.
     *
     * Issue #1400: Advanced users can inject their own RNG implementation.
     * Takes precedence over `seed` when both are provided.
     */
    rng?: RandomNumberGenerator;
    /**
     * Optional callback for structured training lifecycle events.
     *
     * Issue #1615: When provided, this callback is invoked for each
     * lifecycle event (generation completion, plateau detection, discovery
     * outcomes, memory pressure, species adjustments). The callback is
     * fire-and-forget; exceptions are silently caught. When not provided,
     * no event overhead is incurred.
     */
    onTrainingEvent?: TrainingEventCallback;
  };

/**
 * Input options for createNeatConfig(), accepting unvalidated values from CLI/env.
 *
 * Numeric fields accept `string | number` so you can pass values directly from
 * bash scripts, argv, env vars, etc. without pre-parsing. createNeatConfig()
 * parses and validates everything; do not trust input until you have a NeatConfig.
 *
 * @example
 * ```ts
 * // From CLI arguments (unvalidated)
 * const config = createNeatConfig({
 *   trainingSampleRate: process.env.SAMPLE_RATE ?? "0.5",
 *   populationSize: parseInt(process.argv[2] ?? "50", 10),
 *   targetError: "0.05",
 * });
 * ```
 */
export type NeatOptionsInput =
  & Omit<
    NeatOptions,
    | NumericOptionKeys
    | "discoveryMinCandidatesPerCategory"
    | "adaptiveMutationThresholds"
    | "plateauDetection"
    | "weightRegularisation"
    | "biasRegularisation"
    | "quantumStep"
    | "fineTunePopulation"
    | "discoveryCache"
    | "discoveryDiskSpace"
    | "wasmCache"
    | "rustScorer"
    | "racing"
    | "evaluationArchive"
    | "evolutionControl"
    | "preSelection"
    | "trainingGainLog"
    | "memory"
    | "workerThreadCap"
    | "mcmc"
    | "adaptivePopulation"
    | "parallelEvaluation"
    | "squashEffectiveness"
    | "squashBudget"
    | "fitnessSharing"
    | "randomImmigrants"
    | "speciesStagnation"
    | "compatibilityGating"
    | "selectionPressure"
    | "outputRanges"
    | "logger"
    | "logLevel"
    | "seed"
    | "rng"
    | "onTrainingEvent"
  >
  & {
    [K in NumericOptionKeys]?: NonNullable<NeatOptions[K]> extends number
      ? number | string
      : NeatOptions[K];
  }
  & {
    discoveryMinCandidatesPerCategory?: CoerceNumeric<
      DiscoveryMinCandidatesPerCategory
    >;
    adaptiveMutationThresholds?: CoerceNumeric<AdaptiveMutationThresholds>;
    plateauDetection?: CoerceNumeric<PlateauDetectionConfig>;
    weightRegularisation?: CoerceNumeric<WeightRegularisationConfig>;
    biasRegularisation?: CoerceNumeric<BiasRegularisationConfig>;
    quantumStep?: CoerceNumeric<QuantumStepConfig>;
    fineTunePopulation?: CoerceNumeric<FineTunePopulationConfig>;
    discoveryCache?: CoerceNumeric<DiscoveryCacheConfig>;
    discoveryDiskSpace?: CoerceNumeric<DiskSpaceConfig>;
    wasmCache?: CoerceNumeric<WasmCacheConfig>;
    /** External Rust scorer configuration (Issue #3865). Numeric fields coerced from CLI. */
    rustScorer?: CoerceNumeric<RustScorerConfig>;
    /** Racing / early-exit configuration (Issue #3928). Numeric fields coerced from CLI. */
    racing?: CoerceNumeric<RacingConfig>;
    /** Evaluation archive configuration (Issue #3929). Numeric fields coerced from CLI. */
    evaluationArchive?: CoerceNumeric<EvaluationArchiveConfig>;
    /** Evolution-control configuration (Issue #3931). Numeric fields coerced from CLI. */
    evolutionControl?: CoerceNumeric<EvolutionControlConfig>;
    /** Offspring pre-selection configuration (Issue #3932). Numeric fields coerced from CLI. */
    preSelection?: CoerceNumeric<PreSelectionConfig>;
    /** Training-gain-log configuration (Issue #3934). Numeric fields coerced from CLI. */
    trainingGainLog?: CoerceNumeric<TrainingGainLogConfig>;
    memory?: CoerceNumeric<MemoryConfig>;
    workerThreadCap?: CoerceNumeric<WorkerThreadCapConfig>;
    /** MCMC acceptance configuration (Issue #2199). Numeric fields coerced from CLI. */
    mcmc?: CoerceNumeric<MCMCConfig>;
    adaptivePopulation?: CoerceNumeric<AdaptivePopulationConfig>;
    /** Parallel evaluation configuration (Issue #1862). Numeric fields coerced from CLI. */
    parallelEvaluation?: CoerceNumeric<ParallelEvaluationConfig>;
    /** Squash effectiveness tracker configuration (Issue #2457). Numeric fields coerced from CLI. */
    squashEffectiveness?: CoerceNumeric<SquashEffectivenessConfig>;
    /** Opt-in squash budget / activation prior (Issue #3263). No numeric fields to coerce. */
    squashBudget?: SquashBudgetConfig;
    /** Fitness sharing configuration (Issue #2453). Numeric fields coerced from CLI. */
    fitnessSharing?: CoerceNumeric<FitnessSharingConfig>;
    /** Random-immigrants configuration (Issue #2933). Numeric fields coerced from CLI. */
    randomImmigrants?: CoerceNumeric<RandomImmigrantsConfig>;
    /** Species stagnation configuration (Issue #2454). Numeric fields coerced from CLI. */
    speciesStagnation?: CoerceNumeric<SpeciesStagnationConfig>;
    /** Compatibility gating configuration (Issue #2455). Numeric fields coerced from CLI. */
    compatibilityGating?: CoerceNumeric<CompatibilityGatingConfig>;
    /** Selection-pressure configuration (Issue #2929). Numeric fields coerced from CLI. */
    selectionPressure?: CoerceNumeric<SelectionPressureConfig>;
    /** Per-output range constraints (Issue #1620). Numeric fields coerced from CLI. */
    outputRanges?: readonly CoerceNumeric<OutputRange>[];
    /** Custom logger instance (not coerced — functions cannot come from CLI). */
    logger?: Logger;
    /** Log level filter for the default console logger. */
    logLevel?: LogLevel;
    /** Seed for reproducible random number generation. Accepts string from CLI. */
    seed?: number | string;
    /** Custom RNG instance (not coerced — functions cannot come from CLI). */
    rng?: RandomNumberGenerator;
    /** Optional callback for structured training lifecycle events (Issue #1615). */
    onTrainingEvent?: TrainingEventCallback;
  };
