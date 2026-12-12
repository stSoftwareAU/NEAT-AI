/**
 * @module
 *
 * Helpers for working with the AI
 *
 * This module provides various utilities and classes to facilitate the development,
 * manipulation, and evolution of AI entities within the NEAT (NeuroEvolution of Augmenting Topologies) framework.
 *
 * Backends (e.g. WASM, future GPU) are implementation details; callers use the same API and do not
 * initialise or configure backends (Issue #1256).
 *
 * @example
 * ```ts
 * import { Creature } from "./mod.ts";
 *
 * const creature = new Creature(2, 1);
 * creature.evolveDir('.training',{});
 * ```
 */

/**
 * Creature Class
 *
 * This class represents an AI entity in the system. It encapsulates the neural network and its associated behaviors.
 *
 * @see {@link module:src/Creature}
 */
export { Creature, CURRENT_CREATURE_SEMANTIC_VERSION } from "@creature";
export { exportSnapshotJSON } from "@creature/CreatureSerialization.ts";

/**
 * Creature Factory (Issue #2794)
 *
 * Builds a smarter *initial* creature from problem metadata (input /
 * output dimensions, cost name, declared value ranges) or — optionally —
 * from a training-set scan that adds dead-feature pruning and output
 * bias warm-start. Same evolution thereafter; the factory just hands
 * `evolveDir` a better starting point.
 *
 * @see {@link module:src/architecture/CreatureFactory}
 */
export {
  creatureForDataset,
  creatureForProblem,
  DEAD_FEATURE_VARIANCE_THRESHOLD,
  HIGH_DIMENSIONAL_INPUT_THRESHOLD,
  pickHiddenCapacity,
  pickOutputSquashForProblem,
  rescaleWeightsForInit,
  scanTrainingData,
  targetInitStddev,
} from "@architecture/CreatureFactory.ts";
export type {
  DatasetFactoryOptions,
  DatasetScan,
  NumericRange,
  ProblemSpec,
} from "@architecture/CreatureFactory.ts";

/**
 * Episode-rollout API.
 *
 * - {@link EpisodeAdapter} (abstract class, Issue #2626) is the class-shaped
 *   contract for `Creature.evolveRL()` and the milestone reinforcement-learning
 *   rewrite. New code should subclass this.
 * - {@link LegacyEpisodeAdapter} (interface, Issue #2611) is the original
 *   `evolveEnv()` adapter shape. Retained until the runner sub-issue
 *   replaces `evolveEnv()`. {@link EpisodicOptions} extends `NeatOptions`
 *   with the trial-averaging and reward-mapping knobs specific to that
 *   legacy episode-based fitness path.
 */
export { EpisodeAdapter } from "@creature/EpisodeAdapter.ts";
export type { StepResult } from "@creature/EpisodeAdapter.ts";
export {
  DEFAULT_MAX_STEPS,
  DEFAULT_WALL_CLOCK_MS,
} from "@creature/EpisodeAdapter.ts";
export type {
  EpisodeResult,
  TruncationReason,
} from "@creature/EpisodeRunner.ts";
export type { EvolveRLOptions } from "@creature/CreatureTraining.ts";
// Issue #3210: whole-run per-phase timing totals returned by the evolve* fns.
export type { PhaseTimingTotals } from "@creature/PhaseTimingTotals.ts";
export type { EvolveRLMilestone } from "@creature/EvolveRLStatistics.ts";
// Issue #3422: run-level tuning statistics recorded on every evolve* result.
export type {
  EvolveResult,
  EvolveRunStatistics,
  HardwareDescriptors,
  OptionsEcho,
  ScoreImprovementMilestone,
  ScoreImprovementMilestones,
} from "@creature/EvolveRunStatistics.ts";
// Issue #3779: run-level training-outcome totals (improvements, regressions,
// no-change, skipped) recorded on every evolve* result.
export type { TrainingOutcomeTotals } from "@creature/TrainingOutcomeTotals.ts";
export type {
  EpisodeTrialsEvent,
  EpisodicOptions,
  LegacyEpisodeAdapter,
} from "@creature/EpisodicFitnessTypes.ts";
export { defaultRewardToError } from "@creature/EpisodicFitnessTypes.ts";

/**
 * Creature Interfaces
 *
 * `CreatureExport` is the serialised wire shape — UUID-keyed neuron identity,
 * no runtime state — and is what `Creature.exportJSON()` produces.
 * `CreatureTrace` extends it: neurons and synapses that have accumulated
 * back-propagation state additionally carry a `trace` object. Nothing is
 * traced until the creature has been run through `activateAndTrace()` and
 * `propagate()`, so `traceJSON()` on a fresh creature is just a plain export.
 *
 * @see {@link module:src/architecture/CreatureInterfaces}
 */
export type {
  CreatureExport,
  CreatureTrace,
} from "@architecture/CreatureInterfaces.ts";

/**
 * Creature Utilities
 *
 * Two static helpers. `CreatureUtil.makeUUID()` derives a creature's UUID from
 * its structure alone, so two structurally identical creatures always get the
 * same UUID (and an existing UUID is returned unchanged).
 * `CreatureUtil.shuffle()` reorders an `Int32Array` in place (Fisher–Yates)
 * using the injected random number generator, optionally over only the leading
 * `length` elements so pooled buffers need no `subarray` view.
 *
 * @see {@link module:src/architecture/CreatureUtils}
 */
export { CreatureUtil } from "@architecture/CreatureUtils.ts";

/**
 * NEAT-AI Options
 *
 * `NeatOptionsInput` is the shape a caller supplies: every numeric field also
 * accepts a `string`, so argv and environment values can be passed straight
 * through without pre-parsing. `NeatOptions` is the same surface with those
 * fields already narrowed to `number`. Neither type is validated — parsing,
 * defaulting and range checking happen in {@link createNeatConfig}, which
 * returns a frozen `NeatConfig`. Do not trust either until it has been through
 * that call.
 *
 * @see {@link module:src/config/NeatOptions}
 */
export type { NeatOptions, NeatOptionsInput } from "@config/NeatOptions.ts";

/**
 * NEAT Configuration Factory
 *
 * Issue #3271: `createNeatConfig()` validates user `NeatOptions` and returns a
 * frozen `NeatConfig`. It is the symbol every `docs/config/` example imports,
 * so it must be reachable from the package root — not only from `src/`.
 *
 * @see {@link module:src/config/NeatConfig}
 */
export { createNeatConfig } from "@config/NeatConfig.ts";
export type { NeatConfig } from "@config/NeatConfig.ts";

/**
 * Output Range Constraints
 *
 * Issue #1620: Per-output range constraints for evolution. When specified,
 * creatures that produce outputs outside these ranges receive a fitness
 * penalty proportional to the excess.
 *
 * @see {@link module:src/config/OutputRangeConfig}
 */
export type {
  OutputRange,
  RequiredOutputRange,
} from "@config/OutputRangeConfig.ts";
export { DEFAULT_OUTPUT_RANGE_PENALTY_WEIGHT } from "@config/OutputRangeConfig.ts";
export { calculateOutputRangePenalty } from "@architecture/OutputRangePenalty.ts";

/**
 * Native Rust Scorer Configuration
 *
 * Issue #3865: `NeatOptions.rustScorer` routes dataset scoring through the
 * external `rust_scorer` binary. An explicit option beats the matching
 * `NEAT_AI_RUST_SCORER_*` environment variable, which beats the built-in
 * default.
 *
 * @see {@link module:src/config/RustScorerConfig}
 */
export type {
  RequiredRustScorerConfig,
  RustScorerConfig,
} from "@config/RustScorerConfig.ts";

/**
 * Racing / Early-Exit Configuration
 *
 * Issue #3928: `NeatOptions.racing` lets native batch scoring abandon a
 * creature mid-corpus once it cannot catch the leader, instead of paying the
 * whole corpus to establish that it is worse. Off by default; survivors keep
 * an exact full-corpus score, and abandoned creatures rank below every
 * fully-scored creature.
 *
 * @see {@link module:src/config/RacingConfig}
 */
export type {
  RacingConfig,
  RequiredRacingConfig,
} from "@config/RacingConfig.ts";

/**
 * Evaluation Archive
 *
 * Issue #3929: `NeatOptions.evaluationArchive` keeps every **exact** fitness
 * evaluation as a `(descriptor, score)` pair in an append-only, versioned,
 * size-bounded JSONL (JSON Lines) file — the training set a surrogate model has
 * to be fitted to. Off by default, and deliberately absent from the creature
 * export: this is run infrastructure, not part of a creature.
 *
 * Read an archive with `readEvaluationArchive`; interpret a `descriptor` slot
 * by its position in `DESCRIPTOR_V1_FIELD_NAMES`; score a fresh candidate
 * against a fitted model with `computeEvaluationDescriptor`.
 *
 * @see {@link module:src/config/EvaluationArchiveConfig}
 * @see {@link module:src/archive/EvaluationArchive}
 */
export type {
  EvaluationArchiveConfig,
  RequiredEvaluationArchiveConfig,
} from "@config/EvaluationArchiveConfig.ts";
export type { EvaluationArchiveRecord } from "@archive/EvaluationArchiveFormat.ts";
export { readEvaluationArchive } from "@archive/EvaluationArchiveFormat.ts";
export type { EvaluationArchiveErrorReason } from "@errors/EvaluationArchiveError.ts";
export { EvaluationArchiveError } from "@errors/EvaluationArchiveError.ts";
export {
  computeEvaluationDescriptor,
  DESCRIPTOR_V1_FIELD_NAMES,
  EVALUATION_DESCRIPTOR_LENGTH,
  EVALUATION_DESCRIPTOR_VERSION,
  NO_REFERENCE_DISTANCE,
} from "@archive/EvaluationDescriptor.ts";
/**
 * Issue #3931 — evolution control: the model-management policy of Jin (2011)
 * §4. It owns the per-generation question *is this creature worth an exact
 * evaluation?* and the guards that keep an approximate score out of every slot
 * that must hold ground truth: the elite band, `previousFittest`, the export,
 * and any ordering that would otherwise mix the two fidelities.
 *
 * Off by default (`strategy: "none"`): every creature is evaluated exactly,
 * every generation, and no creature carries a fidelity tag.
 *
 * @see {@link module:src/config/EvolutionControlConfig}
 * @see {@link module:src/NEAT/EvolutionControl}
 */
export type {
  EvolutionControlConfig,
  EvolutionControlStrategy,
  RequiredEvolutionControlConfig,
} from "@config/EvolutionControlConfig.ts";
export {
  DEFAULT_EVOLUTION_CONTROL_CONFIG,
  EVOLUTION_CONTROL_STRATEGIES,
  resolveEvolutionControlConfig,
} from "@config/EvolutionControlConfig.ts";
export type {
  CanaryReading,
  EvolutionControlReason,
  GenerationFidelity,
  GenerationPlan,
  GenerationSummary,
} from "@neat/EvolutionControl.ts";
export {
  EvolutionControl,
  orderingDivergence,
} from "@neat/EvolutionControl.ts";
export type { EvolutionControlErrorReason } from "@errors/EvolutionControlError.ts";
export { EvolutionControlError } from "@errors/EvolutionControlError.ts";
/**
 * Issue #3932 — offspring pre-selection: the surplus-and-screen lever of Jin
 * (2011) §4. Breeding produced exactly the offspring the population budget
 * called for and every one of them cost a full evaluation; this stage breeds a
 * surplus, ranks it with a cheap screen, and discards the rest before anyone
 * pays for them.
 *
 * Off by default (`ratio: 1`, `screen: "none"`): the breeder is asked for
 * exactly what the budget calls for and nothing is screened or discarded.
 *
 * @see {@link module:src/config/PreSelectionConfig}
 * @see {@link module:src/NEAT/PreSelection}
 */
export type {
  PreSelectionConfig,
  PreSelectionScreenName,
  RequiredPreSelectionConfig,
} from "@config/PreSelectionConfig.ts";
export {
  DEFAULT_PRE_SELECTION_CONFIG,
  MAX_PRE_SELECTION_RATIO,
  PRE_SELECTION_SCREENS,
  resolvePreSelectionConfig,
} from "@config/PreSelectionConfig.ts";
export type {
  PreSelectionOutcome,
  PreSelectionSummary,
  ScreenRank,
  SurvivorReason,
} from "@neat/PreSelection.ts";
export { PreSelection } from "@neat/PreSelection.ts";
export type {
  OffspringScreen,
  SampledEvaluator,
} from "@neat/OffspringScreen.ts";
export {
  createOffspringScreen,
  MIN_TRAINING_POINTS,
  SampledCorpusScreen,
  SurrogateScreen,
} from "@neat/OffspringScreen.ts";
export type { PreSelectionErrorReason } from "@errors/PreSelectionError.ts";
export { PreSelectionError } from "@errors/PreSelectionError.ts";
/**
 * Issue #3933 — the surrogate uncertainty guard. A surrogate makes
 * *consistent* mistakes and an evolutionary algorithm finds them, so a
 * prediction here is either a value with a **mandatory** uncertainty beside it
 * or a refusal: there is no shape that carries a number without its
 * confidence. Exact evaluations are allocated by an acquisition rule with an
 * enforced exploration floor rather than by predicted rank, candidates outside
 * the region the archive covers are refused a prediction, and a one-directional
 * signed bias disables the surrogate path for the rest of the run.
 *
 * On by default wherever a surrogate screen runs
 * (`preSelection.uncertainty.enabled`), and
 * [`docs/SURROGATE_UNCERTAINTY.md`](./docs/SURROGATE_UNCERTAINTY.md) states
 * that the surrogate path must not run in production without it.
 *
 * @see {@link module:src/config/SurrogateUncertaintyConfig}
 * @see {@link module:src/surrogate/SurrogateGuard}
 */
export type {
  AcquisitionRule,
  RequiredSurrogateUncertaintyConfig,
  SurrogateUncertaintyConfig,
} from "@config/SurrogateUncertaintyConfig.ts";
export {
  ACQUISITION_RULES,
  DEFAULT_SURROGATE_UNCERTAINTY_CONFIG,
  resolveSurrogateUncertaintyConfig,
} from "@config/SurrogateUncertaintyConfig.ts";
export type {
  OutOfDistributionVerdict,
  SurrogateVerdict,
  UncertainPrediction,
  UncertainSurrogate,
} from "@surrogate/UncertainSurrogate.ts";
export { assertVerdict, isPrediction } from "@surrogate/UncertainSurrogate.ts";
export {
  acquisitionValue,
  confidenceBound,
  expectedImprovement,
} from "@surrogate/Acquisition.ts";
export type {
  AllocatedSlot,
  Allocation,
  AllocationDiagnostics,
  AllocationReason,
} from "@surrogate/ExactEvaluationAllocator.ts";
export {
  allocateExactEvaluations,
  assertUncertaintyFloor,
} from "@surrogate/ExactEvaluationAllocator.ts";
export type {
  CoverageOptions,
  CoverageReading,
} from "@surrogate/CoverageRegion.ts";
export { CoverageRegion } from "@surrogate/CoverageRegion.ts";
export type { DriftReading } from "@surrogate/DriftMonitor.ts";
export { SignedBiasDriftMonitor } from "@surrogate/DriftMonitor.ts";
export type { SurrogateRunDiagnostics } from "@surrogate/SurrogateGuard.ts";
export { SurrogateGuard } from "@surrogate/SurrogateGuard.ts";
export type { SurrogateUncertaintyErrorReason } from "@errors/SurrogateUncertaintyError.ts";
export { SurrogateUncertaintyError } from "@errors/SurrogateUncertaintyError.ts";

/**
 * Issue #3934 — the training-gain log: the memetic-budget instrumentation of
 * Jin (2011) §5. Per-generation backpropagation is local search, and the rule
 * that allocates it (`selectTrainingCandidates`) spends the budget on the
 * creatures with the best *current* score. This records, per real training
 * event, the pre-training design point, the rank the rule chose it at, and the
 * gain the step realised — so the rule can be measured against outcomes.
 *
 * Off by default (`enabled: false`): nothing is recorded and no disk is
 * touched. It changes no selection behaviour.
 *
 * @see {@link module:src/config/TrainingGainLogConfig}
 * @see {@link module:src/archive/TrainingGainLog}
 */
export type {
  RequiredTrainingGainLogConfig,
  TrainingGainLogConfig,
} from "@config/TrainingGainLogConfig.ts";
export {
  DEFAULT_TRAINING_GAIN_LOG_CONFIG,
  resolveTrainingGainLogConfig,
  TRAINING_GAIN_LOG_FILE_NAME,
} from "@config/TrainingGainLogConfig.ts";
export type {
  TrainingDispatch,
  TrainingOutcome,
} from "@archive/TrainingGainLog.ts";
export { TrainingGainLog } from "@archive/TrainingGainLog.ts";
export type {
  TrainingEventOutcome,
  TrainingGainRecord,
} from "@archive/TrainingGainRecord.ts";
export {
  readTrainingGainLog,
  trainingErrorGain,
  trainingGain,
} from "@archive/TrainingGainRecord.ts";
export type { TrainingGainLogErrorReason } from "@errors/TrainingGainLogError.ts";
export { TrainingGainLogError } from "@errors/TrainingGainLogError.ts";
export type { RankedTrainingCandidate } from "@neat/TrainingCandidates.ts";
export { selectRankedTrainingCandidates } from "@neat/TrainingCandidates.ts";
export {
  assertExactScore,
  EXACT_SCORE_FIDELITY,
  isExactScore,
  markScoreFidelity,
  partialCorpusFidelity,
  refreshExactScoreFidelity,
  SCORE_FIDELITY_TAG,
  scoreFidelity,
} from "@architecture/ScoreFidelity.ts";

export type {
  DescriptorCollisionGroup,
  DescriptorCollisionReport,
} from "@archive/DescriptorCollisions.ts";
export {
  DEFAULT_COLLISION_TOLERANCE,
  formatDescriptorCollisionReport,
  reportDescriptorCollisions,
} from "@archive/DescriptorCollisions.ts";

/**
 * MCMC Acceptance Criterion
 *
 * Issue #2199: Markov Chain Monte Carlo (MCMC) temperature-based acceptance
 * for Metropolis-Hastings mutation acceptance. Instead of unconditionally
 * accepting all mutations, MCMC acceptance allows worse-fitness moves with
 * a probability that decreases as temperature cools, enabling the population
 * to escape local optima early and converge later.
 *
 * @see {@link module:src/config/MCMCConfig}
 */
export type {
  DiversityAwareMCMCConfig,
  MCMCConfig,
  RequiredDiversityAwareMCMCConfig,
  RequiredMCMCConfig,
} from "@config/MCMCConfig.ts";
export {
  DEFAULT_DIVERSITY_AWARE_MCMC_CONFIG,
  DEFAULT_MCMC_CONFIG,
} from "@config/MCMCConfig.ts";

/**
 * Adaptive Population Sizing
 *
 * Issue #1863: Automatically adjust population size based on
 * diversity metrics and convergence progress.
 *
 * @see {@link module:src/config/AdaptivePopulationConfig}
 */
export type {
  AdaptivePopulationConfig,
  RequiredAdaptivePopulationConfig,
} from "@config/AdaptivePopulationConfig.ts";
export { DEFAULT_ADAPTIVE_POPULATION_CONFIG } from "@config/AdaptivePopulationConfig.ts";

/**
 * Selection-pressure configuration (Issue #2929)
 *
 * Exposes the previously hardcoded selection-pressure knobs — the POWER
 * selection exponent, the tournament size and probability, and the
 * adaptive-tournament bounds — through the standard config surface. Every
 * default reproduces the prior behaviour exactly.
 *
 * @see {@link module:src/config/SelectionPressureConfig}
 */
export type {
  RequiredSelectionPressureConfig,
  SelectionPressureConfig,
} from "@config/SelectionPressureConfig.ts";
export { DEFAULT_SELECTION_PRESSURE_CONFIG } from "@config/SelectionPressureConfig.ts";

/**
 * Parallel Batch Creature Evaluation
 *
 * Issue #1862: Controls topology-aware grouping and concurrency
 * limits for population fitness evaluation. Topology grouping
 * clusters same-structure creatures to maximise WASM cache hits.
 *
 * @see {@link module:src/config/ParallelEvaluationConfig}
 */
export type {
  ParallelEvaluationConfig,
  RequiredParallelEvaluationConfig,
} from "@config/ParallelEvaluationConfig.ts";
export { DEFAULT_PARALLEL_EVALUATION_CONFIG } from "@config/ParallelEvaluationConfig.ts";

/**
 * Cost Interface
 *
 * This interface defines the contract for cost functions used in neural network training.
 * External programs can implement this interface to create custom cost functions.
 *
 * @see {@link module:src/costs/CostInterface}
 */
export type { CostInterface } from "@costs/CostInterface.ts";

/**
 * Costs Class
 *
 * This class provides a registry for cost functions used in neural network training.
 *
 * @see {@link module:src/Costs}
 */
export { Costs } from "@costs";

/**
 * Cost → TaskDescriptor mapping helper
 *
 * Pure helper that maps a configured cost name to the structural descriptor
 * sent to Discovery. Built-in costs map to their canonical descriptor; custom
 * costs collapse to the `OTHER` sentinel without leaking their real name.
 *
 * @see {@link module:src/costs/CostTaskDescriptor}
 */
export {
  costNameToTaskDescriptor,
  OTHER_COST_NAME,
  OTHER_TASK_DESCRIPTOR,
} from "@costs/CostTaskDescriptor.ts";
export type {
  CostRange,
  CostTopology,
  DescriptorCostName,
  OutputSquashFamily,
  TaskDescriptor,
} from "@costs/CostTaskDescriptor.ts";

/**
 * Selection strategies
 *
 * Registry of the three parent-selection strategies NEAT-AI recognises:
 * `FITNESS_PROPORTIONATE` (roulette wheel), `POWER` (a uniform random number
 * raised to an exponent before indexing the fitness-sorted population) and
 * `TOURNAMENT`. Pass one as `NeatOptions.selection`; when it is omitted
 * {@link createNeatConfig} draws one of the three at random from the seeded
 * RNG, so a run is only reproducible if the strategy is pinned or the seed is
 * fixed. The exponent and the tournament size/probability are tuned through
 * `SelectionPressureConfig`, not by editing these objects.
 *
 * @see {@link module:src/methods/Selection}
 */
export { Selection } from "@methods/Selection.ts";

/**
 * Mutation operators
 *
 * Frozen registry of the named structural and parametric operators
 * (`ADD_NODE`, `SUB_NODE`, `ADD_CONN`, `SUB_CONN`, `MOD_WEIGHT`, `MOD_BIAS`,
 * `MOD_SQUASH`, `SWAP_NODES`, and the recurrent `ADD_SELF_CONN` /
 * `SUB_SELF_CONN` / `ADD_BACK_CONN` / `SUB_BACK_CONN`), plus two ready-made
 * sets: `Mutation.FFW` — the feed-forward-safe subset that omits every
 * recurrent operator — and `Mutation.ALL`. {@link createNeatConfig} defaults
 * `NeatOptions.mutation` to `Mutation.FFW`.
 *
 * @see {@link module:src/methods/Mutation}
 */
export { Mutation } from "@neat/Mutation.ts";

/**
 * CRISPR Class
 *
 * This class provides methods for targeted genetic modifications, inspired by the CRISPR gene-editing technology.
 *
 * @see {@link module:src/reconstruct/CRISPR}
 */
export {
  CRISPR,
  CRISPR_DEFAULT_FIRST_DNA_OUTPUT_INDEX,
  type CrisprInterface,
  FROM_RELATIVE_DEMOTED_OUTPUT,
} from "@reconstruct/CRISPR.ts";
export { CrisprError } from "@errors/CrisprError.ts";
export type { CrisprErrorCode } from "@errors/CrisprError.ts";
export { BreedExhaustionError } from "@errors/BreedExhaustionError.ts";
export type { BreedExhaustionReason } from "@errors/BreedExhaustionError.ts";
export { DatasetError } from "@errors/DatasetError.ts";
export type { DatasetErrorReason } from "@errors/DatasetError.ts";

/**
 * Issue #3926 — which corpus fidelity a run scored against. Fitness is
 * evaluated over every record of the dataset directory it is given, so a
 * cheaper fitness comes from pointing the run at a smaller corpus (one
 * NEAT-AI-Refinery published), not from a scorer flag. These read the
 * `manifest.json` beside such a corpus so the effective fitness sample rate is
 * recorded rather than guessed. Distinct from `trainingSampleRate`, which
 * samples records for backpropagation only.
 */
export {
  assertFitnessCorpusSampleRate,
  DEFAULT_SAMPLE_RATE_SIGMAS,
  FITNESS_CORPUS_MANIFEST_FILE,
  readFitnessCorpusProvenance,
} from "@architecture/FitnessCorpusProvenance.ts";
export type {
  FitnessCorpusProvenance,
  SampleRateAgreementOptions,
} from "@architecture/FitnessCorpusProvenance.ts";
export { ScorerStrictError } from "@errors/ScorerStrictError.ts";
export type { ScorerStrictReason } from "@errors/ScorerStrictError.ts";
// Issue #4241: trainDir runs only on the Rust trainer; a request it cannot
// take (or a host without libneat_ai_backpropagation) throws this.
export { RustTrainDirError } from "@errors/RustTrainDirError.ts";
export type { RustTrainDirErrorReason } from "@errors/RustTrainDirError.ts";
export { WorkerInitFailedError } from "@errors/WorkerInitFailedError.ts";
export { validateDNA } from "@reconstruct/validateDNA.ts";

/**
 * Upgrade Class
 *
 * Static repair helpers for creature exports — it does not evolve anything.
 * `Upgrade.correct(json, input)` widens an export to a larger input count and
 * returns a validated `Creature`; it throws if asked to shrink the input count.
 * A creature that already passes `validate()` is returned **untouched** — the
 * structural repair pass runs only when validation actually fails, and shouts
 * when it does (Issue #3845). When it does fire it repairs the element the
 * failing rule named and refuses its own result — throwing a `RepairError`
 * rather than returning a creature worse than it was given (Issue #3848, see
 * `docs/REPAIR_CONTRACT.md`). `Upgrade.CRISPR(dna)` migrates legacy CRISPR (targeted
 * gene-editing, see `docs/GLOSSARY.md`) data to the current format: it renames
 * the old `nodes`/`connections` keys to `neurons`/`synapses`, defaults any
 * `mode` other than `insert` to `append`, and resolves UUID endpoints to
 * runtime integer ids.
 *
 * @see {@link module:src/reconstruct/Upgrade}
 */
export { Upgrade } from "@reconstruct/Upgrade.ts";

/**
 * Connect unconnected input neurons
 *
 * "Missing" means an input neuron with no outgoing synapse — such an input can
 * never influence an output. Each one is given a new connection to a randomly
 * chosen neuron, drawn from the injected random number generator, with a small
 * random weight (scale `0.1`) so the existing behaviour is barely disturbed.
 * Returns the creature unchanged when no input is missing; otherwise returns a
 * new, validated creature.
 *
 * @see {@link module:src/reconstruct/ConnectMissing}
 */
export { randomConnectMissing } from "@reconstruct/ConnectMissing.ts";

/**
 * Typed Array Topology
 *
 * Issue #1957: Typed array representation of creature topology for reduced
 * GC pressure and WASM-compatible memcpy serialisation.
 *
 * @see {@link module:src/architecture/TypedTopology}
 */
export { TypedTopology } from "@architecture/TypedTopology.ts";

/**
 * Neuron wire format
 *
 * `NeuronExport` is the interface — not a class — for a neuron as it crosses a
 * process or machine boundary: identity is the stable `uuid`, and the runtime
 * integer `id` is omitted from new exports (Issue #1958).
 *
 * @see {@link module:src/architecture/NeuronInterfaces}
 */
export { type NeuronExport } from "@architecture/NeuronInterfaces.ts";

/**
 * Synapse wire format
 *
 * `SynapseExport` is the interface — not a class — for a connection on the
 * wire: endpoints are the stable `fromUUID` / `toUUID` strings, matching a
 * neuron `uuid` or the `input-N` / `output-N` sentinels. The `fromId` / `toId`
 * integers are runtime-only and are omitted from public snapshots; call
 * {@link normaliseCreatureExport} to populate them.
 *
 * @see {@link module:src/architecture/SynapseInterfaces}
 */
export { type SynapseExport } from "@architecture/SynapseInterfaces.ts";

/**
 * Normalise Legacy CreatureExport
 *
 * Issue #1958: Ensures legacy CreatureExport objects (with UUID strings)
 * have integer `id`, `fromId`, and `toId` fields populated. Call this
 * before passing manually-constructed CreatureExport data to functions
 * that expect integer IDs.
 */
export {
  normaliseCreatureExport,
  normalised,
} from "@architecture/NormaliseCreatureExport.ts";

/**
 * Clear stale synapse roles after a squash change on an export (Issue #4185).
 *
 * For downstream callers that substitute squashes on exports: a neuron that is
 * no longer `IF` loses the `condition` / `positive` / `negative` roles on its
 * inward synapses, and rows that then share a source are summed. The effective
 * squash, including an output-squash pin, decides whether anything is cleared.
 */
export { clearStaleSynapseRoles } from "@architecture/StaleSynapseRoles.ts";

/**
 * Compensated hidden-neuron removal through NEAT-AI-core (Issue #4221).
 *
 * For external candidate-selection callers (Intelligent Design, custom
 * pruning policies) that have already chosen a suspect hidden neuron.
 * {@link corePruneNeuron} hands the `CreatureExport` and the neuron's wire UUID
 * to core's `prune_neuron` (Issue #3975), which folds the caller's measured
 * mean activation into each target's bias, removes the neuron, cascades away
 * survivors left with no path, and validates the result. The input export is
 * never mutated. Core's refusals (for example `PROTECTED_NEURON` for an input
 * or output) come back as `{ ok: false }`; targets core could not compensate
 * are listed in `uncompensated`. There is no TypeScript fallback: an
 * unavailable bundle or a malformed answer throws {@link WasmError}.
 *
 * @see {@link module:src/wasm/WasmPruneNeuron}
 */
export { corePruneNeuron } from "@wasm/WasmPruneNeuron.ts";
export type {
  PruneBiasFold,
  PruneNeuronOutcome,
  PruneNeuronRefusal,
  PruneNeuronStats,
  PruneNeuronSuccess,
  PruneProxyStats,
  PruneUncompensated,
  PruneWeightShare,
} from "@wasm/WasmPruneNeuron.ts";
export type { PruneReport } from "@wasm/WasmPruneShared.ts";
export { WasmError } from "@errors/WasmError.ts";
export type { WasmErrorReason } from "@errors/WasmError.ts";

/**
 * Upgrade to version 2.0.0
 *
 * Migrates a creature export whose `semanticVersion` starts with `1.` to
 * `2.0.0` by expanding the activation functions deprecated in that release —
 * `HYPOT` and `HYPOTv2` — into equivalent `SQUARE`/`SQRT`/`IDENTITY`
 * sub-networks, so the upgraded creature adds neurons and synapses. Throws
 * when the creature is already at `2.x` or higher, so it is not safe to call
 * unconditionally — check `semanticVersion` first.
 *
 * @see {@link module:src/upgrade/UpgradeTwo}
 */
export { upgradeTwo } from "@upgrade/UpgradeTwo.ts";

/**
 * Discovery formatting utilities
 *
 * These utilities format discovery evaluation summaries consistently.
 * Use them when logging evaluation results yourself after disabling
 * the library's internal logging with `discoveryDisableEvaluationSummaryLogging: true`.
 *
 * @see {@link module:src/discovery/DiscoveryRunner}
 */
export {
  formatErrorDelta,
  formatPercentWithSignificantDigits,
} from "@discovery/DiscoveryRunner.ts";

/**
 * Discovery evaluation summary type
 *
 * @see {@link module:src/discovery/DiscoveryRunner}
 */
export type { DiscoveryEvaluationSummary } from "@discovery/DiscoveryRunner.ts";

/**
 * Discovery GPU probe.
 *
 * Issue #3692: discovery's synapse/neuron analysis is GPU-only — there is no
 * CPU fallback. Call this before relying on discovery proposals to learn which
 * wgpu backend was selected, or why none was. The probe never throws: without
 * the Rust library, or without FFI permission, it reports
 * `{ available: false, reason }`. The result is cached after the first probe.
 * With `NEAT_AI_DISCOVERY_GPU=off` the probe is skipped and reports
 * `{ available: false, reason }` naming the variable (Issue #4200).
 *
 * @see {@link module:docs/GPU_ACCELERATION}
 */
export { getGpuBackendInfo } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";

export type { GpuBackendInfo } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";

/**
 * Discovery cleanup utilities for orphaned temp directory management.
 *
 * Issue #1702: Provides functions to detect and clean up orphaned discovery
 * temp directories left behind by crashed or killed processes.
 */
export {
  cleanOrphanedDiscoveryDirs,
  forceCleanAllDiscoveryDirs,
} from "@discovery/DiscoveryCleanup.ts";

/**
 * Disk Space Monitoring
 *
 * Issue #1703: Provides utilities to check disk space before and during
 * discovery operations, with configurable warning and critical thresholds.
 */
export {
  checkDiskSpace,
  estimateRequiredDiskSpaceMB,
  getAvailableDiskSpaceMB,
  logDiscoveryDiskUsage,
  measureDirectorySize,
  preFlightDiskSpaceCheck,
} from "@discovery/DiskSpaceMonitor.ts";

export type {
  DirectorySizeResult,
  DiskSpaceCheckResult,
} from "@discovery/DiskSpaceMonitor.ts";

export type {
  DiskSpaceConfig,
  RequiredDiskSpaceConfig,
} from "@config/DiskSpaceConfig.ts";

export { DEFAULT_DISK_SPACE_CONFIG } from "@config/DiskSpaceConfig.ts";

/**
 * Intelligent Design Module
 *
 * This module provides utilities for optimising neural network creatures by
 * systematically testing different squash (activation) functions for each neuron
 * and applying tacit knowledge (learned neuron-to-squash mappings).
 *
 * @see {@link module:src/intelligentDesign/mod}
 */
export {
  alternativeSquashes,
  // The Issue #3827 structural gate, reachable from the package root. A
  // downstream application that applies its own squash substitution — keyed by
  // neuron uuid, because the integer id is not stable across generations —
  // cannot call the copy of the gate applied inside `makeModifiedCreature*`,
  // and so rebuilds the very `IF` neurons this library's validator refuses.
  // One rule, exported once.
  canAdoptSquash,
  cleanKnowledge,
  combineImprovements,
  combineKnowledge,
  getNeuronsToTest,
  getValidNeuronSquashes,
  makeModifiedCreature,
  makeModifiedCreatureWithPrevious,
  safeWriteJson,
  safeWriteJsonSync,
  scanForSquashImprovements,
  shuffle,
  squashSubstitutionBlockedReason,
  STRUCTURALLY_CONSTRAINED_SQUASHES,
  WorkerHandler as IntelligentDesignWorkerHandler,
} from "@intelligentDesign/mod.ts";
export type {
  BestNeuronSquash,
  TacitKnowledgeMap,
} from "@intelligentDesign/mod.ts";

/**
 * Plateau Detection Module
 *
 * Issue #1039: Fitness plateau detection with stagnation response.
 * Detects when evolution stagnates and automatically increases mutation
 * rate to help escape local optima.
 *
 * @see {@link module:src/NEAT/PlateauDetector}
 */
export {
  DEFAULT_PLATEAU_DETECTION,
  detectPlateau,
  PlateauDetector,
} from "@neat/PlateauDetector.ts";
export type {
  PlateauDetectionConfig,
  RequiredPlateauDetectionConfig,
} from "@neat/PlateauDetector.ts";

export { Species } from "@neat/Species.ts";
export { Genus } from "@neat/Genus.ts";

/**
 * WASM Cache Control
 *
 * Issue #1338, #1504, #1581: Control the WASM activation LRU cache size, query
 * occupancy, and flush all cached entries. Data-generation workloads that touch
 * many creatures should lower the cache cap (e.g. 64–128) to reduce WASM heap
 * retention, and call {@link disposeAllCachedWasmActivations} between training
 * runs to fully free WASM linear memory.
 *
 * @see {@link module:src/wasm/WasmCreatureActivationLRU}
 */
export {
  disposeAllCachedWasmActivations,
  getCachedWasmActivationCount,
  getMaxCachedWasmCreatureActivations,
  getWasmActivationLruStats,
  resetWasmActivationLruStats,
  setMaxCachedWasmCreatureActivations,
} from "@wasm/WasmCreatureActivationLRU.ts";

/**
 * Cache Diagnostics
 *
 * Issue #1616: Unified cache diagnostics API. Call {@link getCacheStats}
 * to retrieve hit/miss rates, eviction counts, and size metrics for all
 * instrumented caches. Use these metrics to tune cache configuration
 * (e.g. WasmCacheConfig, distance cache size) for your workload.
 *
 * @see {@link module:src/cache/CacheStats}
 * @see {@link module:src/cache/getCacheStats}
 */
export type { CacheStats } from "@cache/CacheStats.ts";
export { getCacheStats } from "@cache/getCacheStats.ts";

/**
 * Distance Cache Tuning (Issue #1293)
 *
 * The distance cache stores pairwise genetic-compatibility scores keyed by
 * creature UUID pairs. Its size is not a `NeatOptions` / `NeatConfig` field;
 * it defaults to 10,000 entries and is tuned imperatively via
 * {@link setDistanceCacheMaxSize} — the distance-cache counterpart to
 * {@link setMaxCachedWasmCreatureActivations}. See
 * `docs/PERFORMANCE_TUNING.md` for sizing guidance.
 */
export { setDistanceCacheMaxSize } from "@breed/DistanceCache.ts";

/**
 * WASM preload for workers (Issue #1285, Issue #2545)
 *
 * Call {@link fetchWasmForWorkers} in the main thread before spawning workers
 * so WASM is fetched once and cached; workers then receive the cached payload
 * instead of each fetching separately.
 *
 * For *consumer-owned* Deno Workers that import NEAT-AI from JSR and may not
 * have `--allow-net` to `jsr.io` inside the worker scope, fetch the payload
 * with {@link loadWasmActivationInitPayloadAsync} in the parent, send the
 * resulting bytes to the worker via `postMessage`, and bootstrap WASM in the
 * worker by calling {@link initialiseWasmActivationFromPayload}. See
 * `docs/troubleshooting/WASM.md` for the full pattern.
 */
export {
  fetchWasmForWorkers,
  loadWasmActivationInitPayloadAsync,
} from "@multithreading/workers/WorkerHandler.ts";
export type { WasmActivationInitPayload } from "@workers/WasmActivationPayload.ts";
export { initialiseWasmActivationFromPayload } from "@workers/WasmWorkerInit.ts";
/**
 * The failure a worker task is settled with when its response can never
 * arrive — a wedged or crashed worker (GRQ #4489). Exported so a consumer can
 * tell "the worker never came back" from an ordinary training error.
 */
export { WorkerTaskCancelledError } from "@workers/WorkerTaskCancelledError.ts";
export type { WorkerTaskCancellation } from "@workers/WorkerTaskCancelledError.ts";

/**
 * Structured Logger
 *
 * Issue #1398: Configurable logging abstraction. Consumers can inject a custom
 * logger via NeatOptions or call setLogger() globally.
 *
 * @see {@link module:src/utils/Logger}
 */
export {
  createConsoleLogger,
  getLogger,
  setLogger,
  SILENT_LOGGER,
} from "@utils/Logger.ts";
export type { Logger, LogLevel } from "@utils/Logger.ts";

/**
 * Random Number Generator
 *
 * Issue #1400: Reproducible random number generation with seeding support.
 * Pass a `seed` in NeatOptions for deterministic evolution runs, or inject
 * a custom RNG via the `rng` option.
 *
 * @see {@link module:src/utils/RandomNumberGenerator}
 */
export {
  createSeededRng,
  createUnseededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
export type { RandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";

/**
 * Structured Training Events
 *
 * Issue #1615: Structured event logging for training lifecycle. Register
 * an `onTrainingEvent` callback in NeatOptions to receive typed events
 * for generation completion, plateau detection, discovery outcomes,
 * memory pressure, and species adjustments.
 *
 * @see {@link module:src/config/TrainingEvent}
 */
export type {
  DiscoveryCompleteEvent,
  GenerationCompleteEvent,
  MemoryPressureEvent,
  PlateauDetectedEvent,
  SpeciesAdjustedEvent,
  TrainingEvent,
  TrainingEventCallback,
  TrainingSkippedEvent,
} from "@config/TrainingEvent.ts";

/**
 * Per-operator Mutation Telemetry
 *
 * Issue #3971: the shapes carried on `generation_complete.mutationOperators` —
 * per-operator proposal/outcome counters, score-delta distributions, and depth
 * buckets — so a consumer can name the type of that field.
 *
 * @see {@link module:src/NEAT/MutationOperatorReport}
 */
export type {
  MutationAttributionSummary,
  MutationDepthBucket,
  MutationMcmcTotals,
  MutationOperatorReport,
  MutationOperatorSummary,
  ScoreDeltaDistribution,
} from "@neat/MutationOperatorReport.ts";
export { MULTI_OPERATOR_ATTRIBUTION_NOTE } from "@neat/MutationOperatorReport.ts";

/**
 * Gradient-health probe (per-depth)
 *
 * Issue #3972: how much gradient actually reaches a neuron at depth *d*, and
 * which construct killed it when the answer is "none". Read-only and inert —
 * the creature is cloned and no training path calls it.
 *
 * @see {@link module:src/propagate/GradientDepthProbe}
 * @see docs/GRADIENT_DEPTH_PROBE.md
 */
export {
  depthPerNeuron,
  probeGradientDepth,
} from "@propagate/GradientDepthProbe.ts";
export type {
  GradientDepthProbeOptions,
  GradientDepthProfile,
  SerialChainProfile,
} from "@propagate/GradientDepthProbe.ts";
export type {
  GradientDepthBucket,
  ZeroGradientCause,
} from "@propagate/GradientDepthBuckets.ts";
export {
  findSerialChains,
  hiddenRunLengthAt,
  hiddenRunMembers,
  longestSerialChain,
} from "@propagate/SerialChains.ts";
export type {
  SerialChain,
  SerialChainMember,
} from "@propagate/SerialChains.ts";

/**
 * Configuration Presets
 *
 * Issue #1619: Pre-built configuration presets for common training
 * scenarios. Each preset is a `NeatOptions` object that can be spread
 * into user configuration:
 *
 * ```ts
 * const config = createNeatConfig({
 *   ...QUICK_START_PRESET,
 *   populationSize: 25, // override preset value
 * });
 * ```
 *
 * @see {@link module:src/presets/Presets}
 */
export {
  DISCOVERY_FOCUSED_PRESET,
  FAST_CONVERGENCE_PRESET,
  LARGE_NETWORK_PRESET,
  MEMORY_CONSTRAINED_PRESET,
  QUICK_START_PRESET,
} from "@presets/Presets.ts";

/**
 * Transfer Learning Module
 *
 * Issue #1861: Provides foundational transfer learning support:
 * - Checkpoint export/import for reusing trained creatures across tasks
 * - UUID mapping for different input/output configurations
 * - Weight freezing for fine-tuning imported creatures
 * - Population seeding with pre-trained creatures
 *
 * @see {@link module:src/transfer/mod}
 */
export {
  createSeededPopulation,
  exportCheckpoint,
  importCheckpoint,
} from "@transfer/mod.ts";
export type {
  CheckpointExportOptions,
  CheckpointImportOptions,
  CheckpointInterface,
  CheckpointMetadata,
  PopulationSeedingOptions,
} from "@transfer/mod.ts";

/**
 * ONNX Export Module
 *
 * Issue #1866: Export trained creatures as ONNX models for deployment
 * in standard ML pipelines. Maps NEAT topology to ONNX computational
 * graphs with standard operator representations.
 *
 * @see {@link module:src/onnx/mod}
 */
export {
  checkOnnxCompatibility,
  exportToOnnx,
  isSquashSupported,
} from "@onnx/mod.ts";
export type { OnnxCompatibilityResult, OnnxExportOptions } from "@onnx/mod.ts";

/**
 * Topology DOT / JSON export
 *
 * Issue #2417: Thin wrappers over the NEAT-AI-core `CompiledNetwork.to_dot`
 * and `CompiledNetwork.to_topology_json` bindings. Returns Graphviz DOT or
 * structured JSON for external tooling (renderers, snapshots, viewers)
 * without re-implementing the formatter on the TS side.
 *
 * @see {@link module:src/wasm/WasmTopologyExport}
 */
export {
  exportTopologyDot,
  exportTopologyJson,
} from "@wasm/WasmTopologyExport.ts";
export type {
  TopologyExportJson,
  TopologyExportNode,
  TopologyExportSynapse,
} from "@wasm/WasmTopologyExport.ts";

export { foldTracedConstants } from "@wasm/WasmCompactCreature.ts";
export type {
  TracedConstant,
  TracedConstantFoldRecord,
} from "@wasm/WasmCompactCreature.ts";

export { foldTracedConstantsIndexed } from "./src/wasm/WasmTracedConstantsIndexed.ts";
export type {
  IndexedTracedConstantsRequest,
  IndexedTracedConstantsResult,
} from "./src/wasm/WasmTracedConstantsIndexed.ts";
