/**
 * @module
 *
 * The public configuration surface for a training run — everything
 * `Creature.train` / `trainDir` accept beyond the dataset itself.
 *
 * {@link TrainArguments} is the fully-resolved shape (every field present) and
 * extends `BackPropagationArguments`, so learning-rate and gradient settings
 * sit alongside training-loop settings such as `iterations`, `targetError`,
 * `log`, cross-validation, data fuzzing/quantisation, predictive coding and
 * synthetic synapses. {@link TrainOptions} is the caller-facing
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
 * - `normaliseGradients`
 * - `trainingSampleRate` → `maxRecords` when `< 1` (seeded random sample
 *   across files; `disableRandomSamples: true` takes each file's leading
 *   prefix — NEAT-AI-Backpropagation#77)
 * - `disableRandomSamples` / seed (`NEAT_AI_BACKPROP_SEED` override)
 * - `traceStore` → CreatureTrace artefacts (NEAT-AI-Backpropagation#78)
 * - `syntheticSynapses` — TypeScript generates synapses before the call;
 *   Rust trains the resulting topology
 * - `outputWeights` → `outputWeights` (a weighted MSE / RMSE), only to a
 *   library that advertises the `outputWeights` capability; any other library
 *   is refused with a `RustTrainDirError` (`OUTPUT_WEIGHTS`)
 *
 * **Refused with a `RustTrainDirError` naming the reason** (Issue #4241; each
 * used to divert silently to the TypeScript / WASM loop): `predictiveCoding`,
 * `dropoutRate > 0`, `gradientOrthogonalisation: "muon"`, `feedbackLoop`, a
 * recurrent creature (`forwardOnly !== true`), a cost other than MSE, a
 * creature with a frozen neuron or synapse (`FROZEN`, Issue #4240; call
 * `unfreezeAll()` first), and a `hardDeadlineTS` that has already passed.
 *
 * **TypeScript-only orchestration (Rust path ignores today)**
 * - `log`, `targetError` (FFI unlocks honouring these without re-spawning;
 *   not wired yet)
 * - Most other `BackPropagationArguments` (e.g. `sparseRatio`,
 *   `generations`, L1/L2, `batchSize`) are not ABI fields yet
 *
 * **Task deadline (Issue #4119)**: `trainingTimeOutMinutes` and
 * `hardDeadlineTS` feed one effective deadline, the earlier of `hardDeadlineTS`
 * and now + `trainingTimeOutMinutes` (whichever are set), computed once when
 * training is set up (on the scheduler path `hardDeadlineTS` already is that
 * deadline, Issue #4118) and floored to whole milliseconds. That deadline is
 * what is forwarded as `deadlineEpochMs`, and only when the library advertises
 * the `deadline` capability; otherwise the native trainer does not enforce it.
 * A deadline-capable library stops within an epoch when that deadline passes.
 * Mid-epoch cancellation for `targetError` remains a follow-up.
 */
import type { BackPropagationArguments } from "@propagate/BackPropagation.ts";
import type { PredictiveCodingConfig } from "@config/PredictiveCodingConfig.ts";

export interface TrainArguments extends BackPropagationArguments {
  /** If set to n, will output the training status every n iterations (log : 1 will log every iteration) */
  log: number;

  /** The target error to reach, once the network falls below this error, the process is stopped. Default: 0.05, Range 0..1 */
  targetError: number;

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
   * The predictive-coding trainer applies the same per-file selection, chosen
   * once per run so every iteration is measured on the same records (Issue
   * #4180).
   *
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
   *
   * Issue #4146: the predictive-coding trainer also stops at that same
   * effective deadline, checked after every sample.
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
   * Predictive Coding configuration.
   *
   * Issue #1556: When predictiveCoding.enabled is true, training uses
   * local Hebbian learning rules driven by prediction error minimisation
   * instead of standard backpropagation.
   *
   * `trainDir` refuses it (`RustTrainDirError`, `PREDICTIVE_CODING`):
   * predictive coding is not backpropagation and has no Rust trainer yet
   * (Issue #4241).
   */
  predictiveCoding: PredictiveCodingConfig;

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
   * (`src/costs/OutputWeights.ts`): non-empty, every weight finite and
   * greater than zero, cost MSE or RMSE, and one weight per creature output.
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
