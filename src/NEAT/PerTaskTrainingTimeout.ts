/**
 * How long the training tasks of a run may take, as worked out in
 * `neat-ai/src/budget.rs`. A point in time is in epoch ms, and 0 when not set.
 */
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/**
 * How long after its own deadline a task may still answer, before the watchdog
 * ({@link Neat.abandonStuckTrainingTasks}) abandons it.
 */
export const TRAINING_TASK_WATCHDOG_GRACE_MS = 30_000;

/**
 * The whole minutes that a run has left when it stops at `end`: 0 when it has no
 * end, and -1 when there is less than one.
 */
export function minutesLeft(now: number, end: number): number {
  return callNeatAi<{ minutes: number }>("budget.left", { now, end }).minutes;
}

/**
 * What one task may take of the `minutes` that its run has left, so that a task
 * that is stuck does not use them all (Issue #3053).
 */
export function capTrainingMinutes(
  minutes: number,
  cap: number | undefined,
): number {
  return callNeatAi<{ minutes: number }>("budget.cap", { minutes, cap })
    .minutes;
}

/**
 * When a task that starts at `now` has to stop: after its `minutes`, or at the
 * first of the `limits` of its run. It is `enough` when there is time to train
 * in (Issue #3166).
 */
export function trainingDeadline(
  now: number,
  minutes: number,
  limits: { end?: number; hard?: number },
): { deadline: number; enough: boolean } {
  return callNeatAi("budget.train", { now, minutes, ...limits });
}

/** Which of the tasks with these deadlines are past them by more than `grace`. */
export function overdueTraining(
  deadlines: readonly number[],
  now: number,
  grace: number = TRAINING_TASK_WATCHDOG_GRACE_MS,
): boolean[] {
  return callNeatAi<{ overdue: boolean[] }>("budget.overdue", {
    deadlines,
    now,
    grace,
  }).overdue;
}
