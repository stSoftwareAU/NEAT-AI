/**
 * Typed error for a `trainDir` request the Rust trainer cannot run.
 *
 * Issue #4241: `trainDir` used to divert every request the Rust trainer did not
 * take to the TypeScript / WASM training loop, without a word, so a caller
 * could not tell which algorithm had trained its creature. Rust is now the only
 * trainer behind `trainDir`, and each of those diversions is this error
 * instead. {@link reason} names which one, so a caller can tell a request it
 * must change (`COST`, `DROPOUT`, …) from a host that lacks the library
 * (`LIBRARY_MISSING`). `evolveDir` throws `LIBRARY_MISSING` too, at start-up,
 * when it will train and the library cannot be loaded, or is too old to have
 * the training calls (Issues #4262, #4489). It also
 * throws `COST` at start-up when it will train with a cost the Rust trainer
 * does not take, before any generation runs (Issue #4309).
 *
 * @module RustTrainDirError
 */

export type RustTrainDirErrorReason =
  /**
   * A cost the Rust trainer does not measure with (it takes MSE, MAE and
   * RMSE), or one the loaded library does not advertise. `evolveDir` also
   * throws it at start-up when `trainPerGen > 0` and the cost is one the Rust
   * trainer does not take, before the first generation (Issue #4309).
   */
  | "COST"
  /** `dropoutRate > 0`. */
  | "DROPOUT"
  /** `gradientOrthogonalisation: "muon"`. */
  | "MUON"
  /** A recurrent creature (`forwardOnly !== true`). */
  | "RECURRENT"
  /** `feedbackLoop: true`. */
  | "FEEDBACK_LOOP"
  /**
   * `sparseRatio` below 1: the Rust trainer updates every neuron, so a sparse
   * ratio would be ignored (Issue #4240).
   */
  | "SPARSE"
  /**
   * A frozen neuron or synapse, with a loaded library older than
   * NEAT-AI-Backpropagation 0.1.63, which would move frozen values
   * (Issue #4240). A current library keeps them in place.
   */
  | "FROZEN"
  /**
   * `outputWeights` was set but the loaded library does not advertise the
   * output-weights capability for the request's cost, so it would train
   * unweighted.
   */
  | "OUTPUT_WEIGHTS"
  /** Explicit trainer is invalid or the library cannot select ordinary mode. */
  | "VARIATIONAL"
  /**
   * `libneat_ai_backpropagation` could not be resolved or opened, or the
   * `libneat_ai` that was found has no `training.*` calls and is older than
   * this package. Both are thrown by `evolveDir`'s start-up check when
   * `trainPerGen > 0` (Issues #4262, #4489).
   */
  | "LIBRARY_MISSING";

export class RustTrainDirError extends Error {
  override readonly name = "RustTrainDirError";
  readonly reason: RustTrainDirErrorReason;

  constructor(message: string, reason: RustTrainDirErrorReason) {
    super(message);
    this.reason = reason;
  }
}
