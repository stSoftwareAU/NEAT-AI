/**
 * Typed error for score-fidelity breaches (Issue #3931).
 *
 * Every fault here is a case where an **approximate** number was about to be
 * used as though it were ground truth, or a fidelity that cannot describe a
 * real evaluation was offered. None of them is recoverable by coercion, and
 * none may be downgraded to a warning: a breach throws.
 *
 * @module ScoreFidelityError
 */

export type ScoreFidelityErrorReason =
  /** A creature holding an approximate score reached an exact-only slot. */
  | "APPROXIMATE_SCORE"
  /** A fidelity outside `(0, 1]`, or a non-finite one, was offered. */
  | "INVALID_FIDELITY";

export class ScoreFidelityError extends Error {
  override readonly name = "ScoreFidelityError";
  readonly reason: ScoreFidelityErrorReason;

  constructor(message: string, reason: ScoreFidelityErrorReason) {
    super(message);
    this.reason = reason;
  }
}
