/**
 * @module
 *
 * The public configuration surface for a training run — everything
 * `Creature.train` / `trainDir` accept beyond the dataset itself.
 *
 * {@link TrainArguments} is the fully-resolved shape (every field present) and
 * extends `BackPropagationArguments`, so learning-rate and gradient settings
 * sit alongside training-loop settings such as `iterations`, `targetError`,
 * `log`, cross-validation, data fuzzing/quantisation and synthetic synapses. {@link TrainOptions} is the caller-facing
 * `Partial<TrainArguments>`: supply only what you want to override and the
 * training code fills in the documented defaults.
 *
 * This module holds the interface pair and its per-field documentation only —
 * default values and validation live with the code that consumes them.
 *
 * ## Rust `trainDir` (`neat_ai_backpropagation`) — what is honoured
 *
 * `trainDir` runs only on the in-process Rust trainer
 * (`libneat_ai_backpropagation` over Deno FFI; see `RustTrainDirBridge.ts` /
 * `NativeBackpropLibrary.ts`). There is no CLI or TypeScript / WASM fallback
 * (Issue #4241): a missing library throws a `RustTrainDirError`.
 *
 * **Forwarded / applied by Rust**
 * - `iterations` → epochs
 * - `learningRate`, `learningRateStrategy`, `learningRateDecay`
 * - `maximumBiasAdjustmentScale`, `maximumWeightAdjustmentScale`
 * - `trainer: "ordinary"` → `variational: { mode: "ordinary" }`, requiring
 *   the variational v1 capability; omitted leaves native mode selection intact
 * - `normaliseGradients`
 * - `trainingSampleRate` → `maxRecords` when `< 1` (seeded random sample
 *   across files; `disableRandomSamples: true` takes each file's leading
 *   prefix — NEAT-AI-Backpropagation#77)
 * - `disableRandomSamples` / seed (`NEAT_AI_BACKPROP_SEED` override)
 * - `traceStore` → CreatureTrace artefacts (NEAT-AI-Backpropagation#78)
 * - `targetError` → the trainer stops after the epoch whose best error meets
 *   it, when the library advertises the `targetError` capability (Issue
 *   #4241); an older library trains every epoch and the run warns once
 * - `syntheticSynapses` — TypeScript generates synapses before the call;
 *   Rust trains the resulting topology
 * - `outputWeights` → `outputWeights` (a weighted MSE / RMSE), only to a
 *   library that advertises the `outputWeights` capability; any other library
 *   is refused with a `RustTrainDirError` (`OUTPUT_WEIGHTS`)
 *
 * **Refused with a `RustTrainDirError` naming the reason** (Issue #4241; each
 * used to divert silently to the TypeScript / WASM loop): `dropoutRate > 0`,
 * `gradientOrthogonalisation: "muon"`, `feedbackLoop`, a recurrent creature
 * (`forwardOnly !== true`), a cost other than MSE, MAE or RMSE, and
 * `sparseRatio` below 1 (`SPARSE`, Issue #4240: the Rust trainer updates
 * every neuron). A `hardDeadlineTS` that has already passed is not
 * refused: it reaches the trainer, which returns with the weights unchanged.
 *
 * **Frozen parts** (Issue #4240): a creature with a frozen neuron or synapse
 * trains; the trainer leaves each frozen bias and weight bit-identical and
 * keeps the marks. Only a library older than NEAT-AI-Backpropagation 0.1.63,
 * which would move them, refuses it (`FROZEN`).
 *
 * **Removed** (Issues #4240, #4241): the Rust trainer has no such setting, so
 * `trainDir` used to ignore each without a word. Setting one throws a
 * `ConfigurationError` (`REMOVED_OPTION`) before anything trains: `log`,
 * `generations`, `trainingMutationRate`, `limitBiasScale`,
 * `limitWeightScale`, `disableBiasAdjustment`, `disableWeightAdjustment`,
 * `batchSize`, `initialLearningRate`, `l1WeightDecay`, `l2WeightDecay`,
 * `l1BiasDecay`, `l2BiasDecay`, `warmRestartPeriod` and
 * `biasWeightCoordinationFactor`.
 *
 * **TypeScript-only orchestration**
 * - `plankConstant` — synthetic synapses smaller than this are pruned, and
 *   the trained creature is compacted with it, after the Rust trainer returns.
 *   A run whose deadline has passed before validation of the compacted copy
 *   starts is returned without that copy (Issues #4394, #4489)
 *
 * **Task deadline (Issue #4119)**: `trainingTimeOutMinutes` and
 * `hardDeadlineTS` feed one effective deadline, the earlier of `hardDeadlineTS`
 * and now + `trainingTimeOutMinutes` (whichever are set), computed once when
 * training is set up (on the scheduler path `hardDeadlineTS` already is that
 * deadline, Issue #4118) and floored to whole milliseconds. That deadline is
 * what is forwarded as `deadlineEpochMs`, and only when the library advertises
 * the `deadline` capability; otherwise the native trainer does not enforce it.
 * A deadline-capable library stops within an epoch when that deadline passes.
 */
import type { BackPropagationArguments } from "@propagate/BackPropagation.ts";

export interface TrainArguments extends BackPropagationArguments {
  /** The target error to reach, once the network falls below this error, the process is stopped. Default: 0.05, Range 0..1 */
  targetError: number;

  /**
   * Select the ordinary native trainer explicitly, including bias updates.
   * Unset: omit `variational` and let the library select its trainer.
   * Requires variational capability v1 listing ordinary; otherwise trainDir
   * refuses the request before training with reason `VARIATIONAL`.
   */
  trainer?: "ordinary";

  /**
   * Sets the amount of iterations the process will maximally run,
   * even when the target error has not been reached. Default: 2
   *
   * Note: Need to run at least 2 iterations to allow rollback if training makes the network worse.
   */
  iterations: number;

  /**
   * Directory to store network trace JSON when an iteration makes the error
   * worse (TypeScript path writes `failed/<uuid>.json`).
   *
   * Rust trainer: forwarded as `traceStore` (NEAT-AI-Backpropagation#78).
   */
  traceStore?: string;

  /**
   * The percentage of observations that will be used for training. Range 0..1.
   *
   * TypeScript path: per-file random sample via `selectFileSampleIndexes`
   * unless `disableRandomSamples` is set.
   * Rust path: forwarded as `maxRecords` / `--max-records` when this is
   * `< 1`. Default is a seeded random draw across files; set
   * `disableRandomSamples: true` for a deterministic per-file prefix
   * (NEAT-AI-Backpropagation#77).
   */
  trainingSampleRate: number;

  /**
   * The maximum number of minutes to train for.
   *
   * Issue #4119: on the Rust path this is honoured through the task's one
   * effective deadline, the earlier of {@link hardDeadlineTS} and now +
   * `trainingTimeOutMinutes` (whichever are set), computed once when training
   * is set up. It reaches a deadline-capable native trainer only via that
   * deadline.
   */
  trainingTimeOutMinutes: number;

  /**
   * Absolute hard deadline (epoch milliseconds) at which training must stop.
   *
   * Issue #2899: A scheduled fine-tuning task may sit in the worker queue
   * after being scheduled with a relative {@link trainingTimeOutMinutes}
   * budget. The relative budget is otherwise anchored when the worker
   * dequeues the task, so a queued task can run past the run's wall-clock
   * deadline. Carrying the absolute deadline lets the worker clamp the
   * relative budget to `min(now + trainingTimeOutMinutes, hardDeadlineTS)`.
   *
   * Issue #4118: the scheduler (`scheduleTraining`) now carries the task's own
   * effective absolute deadline in this field — min(scheduling time +
   * trainingTimeOutMinutes, run hard deadline) — fixed once at scheduling, so
   * the worker's clamp cannot be renewed by queue or setup delay. Other callers
   * may still pass the run's overall deadline.
   *
   * A plain number so it survives `Worker.postMessage`. When absent,
   * behaviour is unchanged (direct `creature.train()` callers are
   * unaffected).
   *
   * Issue #4119: the task's effective deadline (the earlier of this and
   * now + {@link trainingTimeOutMinutes}, whichever are set, computed once when
   * training is set up; on the scheduler path this already is that deadline,
   * Issue #4118) is forwarded, floored to whole milliseconds, to
   * `libneat_ai_backpropagation` as `deadlineEpochMs` only when the library
   * advertises the `deadline` capability v1 (NEAT-AI-Backpropagation issue
   * #214, crate 0.1.50 or later). A library without it runs with no deadline
   * field, NEAT-AI logs a warning once per library, and the stuck-task
   * watchdog is the only stop.
   *
   * Issue #4241: a `hardDeadlineTS` already past when `trainDir` starts goes
   * to the trainer like any other; a deadline-capable trainer returns at once
   * with the weights unchanged.
   */
  hardDeadlineTS?: number;

  /**
   * Enable feedback loop where the previous result feeds back into the next interaction.
   * Useful for time-series forecasting and recurrent neural networks.
   * More information: https://www.mathworks.com/help/deeplearning/ug/design-time-series-narx-feedback-neural-networks.html
   *
   * `trainDir` refuses it (`RustTrainDirError`, `FEEDBACK_LOOP`): the Rust
   * trainer does not support it (Issue #4241).
   */
  feedbackLoop: boolean;

  /**
   * Enable synthetic synapse generation during training.
   *
   * Issue #1923: When true, dense inter-layer synapses are generated
   * before backpropagation begins. After training, near-zero synthetic
   * synapses are pruned and orphaned neurons cleaned up. This allows
   * backpropagation to discover useful connections that NEAT's
   * evolutionary process may not have found.
   *
   * Default: false (opt-in). Generation/prune stay in TypeScript; the Rust
   * trainer then trains the expanded topology.
   */
  syntheticSynapses: boolean;

  /**
   * Per-output weights for a weighted MSE (or RMSE): one positive finite
   * weight per creature output, in output order. The trainer multiplies each
   * output's squared error by its weight and averages over the outputs, both
   * for the gradient and for the error it reports.
   *
   * Validated by the same rules as the evolve option
   * (`src/costs/OutputWeights.ts`): a non-empty array of numbers and cost
   * MSE or RMSE. Core validates that each weight is finite and greater than
   * zero after Float32 conversion, with one weight per creature output.
   * Sent to `libneat_ai_backpropagation` as `outputWeights` only when the
   * library advertises the `outputWeights` capability; any other library is
   * refused with a `RustTrainDirError` (`OUTPUT_WEIGHTS`) before training.
   * There is no TypeScript fallback.
   *
   * During `evolveDir`, the per-generation training tasks carry the run's
   * `NeatOptions.outputWeights`.
   *
   * Default: unset (plain, unweighted cost).
   */
  outputWeights?: readonly number[];
}

export type TrainOptions = Partial<TrainArguments>;
