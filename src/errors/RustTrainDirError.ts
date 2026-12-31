/**
 * Typed error for a `trainDir` request the Rust trainer cannot run.
 *
 * Issue #4241: `trainDir` used to divert every request the Rust trainer did not
 * take to the TypeScript / WASM training loop, without a word, so a caller
 * could not tell which algorithm had trained its creature. Rust is now the only
 * trainer behind `trainDir`, and each of those diversions is this error
 * instead. {@link reason} names which one, so a caller can tell a request it
 * must change (`COST`, `DROPOUT`, …) from a host whose library is too old
 * (`LIBRARY_MISSING`). `evolveDir` throws both at start-up when it will train:
 * `LIBRARY_MISSING` with a library too old to have the training calls (Issue
 * #4489), and `COST` with a cost the Rust trainer does not take, before any
 * generation runs (Issue #4309).
 *
 * @module RustTrainDirError
 */

export type RustTrainDirErrorReason =
  /**
   * A cost the Rust trainer does not measure with (it takes MSE, MAE and
   * RMSE). `evolveDir` also throws it at start-up when `trainPerGen > 0` and
   * the cost is one the Rust trainer does not take, before the first generation
   * (Issue #4309).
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
  /** `trainer` names a trainer that does not exist. */
  | "VARIATIONAL"
  /**
   * The `libneat_ai` that was found is older than this package and cannot
   * train. `trainDir` throws it before any work, and `evolveDir` at start-up
   * when `trainPerGen > 0` (Issues #4489, #4620).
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
