/**
 * TrainingTimeout.ts — The one absolute timeout of a training run.
 *
 * Issue #4240: moved here from `TrainingOutcome.ts` when the TypeScript
 * training loop that file served was deleted.
 */

import { trainingTimeout } from "@architecture/training/RustTrainingPolicy.ts";

/**
 * Computes the absolute timeout timestamp (epoch ms) for a training run. The
 * rule is Rust's `training.timeout`.
 *
 * Issue #2899: the relative budget ({@link trainingTimeOutMinutes}) is
 * anchored at worker start, which drifts when the task waited in the worker
 * queue. When an absolute {@link hardDeadlineTS} is supplied it clamps the
 * relative budget so the run stops at the hard deadline regardless of queue
 * delay. A `trainingTimeOutMinutes` of `0` means "no relative budget"; an
 * absent/zero `hardDeadlineTS` leaves the relative computation unchanged.
 *
 * Issue #4118: the scheduler calls this once at scheduling time and forwards
 * the result as `hardDeadlineTS`, so on the worker the clamp returns that
 * deadline unchanged.
 *
 * Issue #4119: a run's timeout is resolved once, by `prepareTraining`, whose
 * `training.settings` call applies the same rule.
 *
 * @param now - current epoch ms (injected for deterministic testing)
 * @param trainingTimeOutMinutes - relative budget in minutes (0 = none)
 * @param hardDeadlineTS - absolute hard deadline epoch ms (0/undefined = none)
 * @returns the timeout timestamp in epoch ms, or 0 for no timeout
 */
export function computeTimeoutTS(
  now: number,
  trainingTimeOutMinutes: number,
  hardDeadlineTS?: number,
): number {
  return trainingTimeout(now, trainingTimeOutMinutes, hardDeadlineTS);
}
