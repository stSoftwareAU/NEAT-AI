/**
 * How long the training tasks of a run may take, as worked out in
 * `neat-ai/src/budget.rs`. A point in time is in epoch ms, and 0 when not set.
 */
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/**
 * How long after its own deadline a task may still answer, before it is
 * abandoned.
 */
export const TRAINING_TASK_WATCHDOG_GRACE_MS = 30_000;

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
