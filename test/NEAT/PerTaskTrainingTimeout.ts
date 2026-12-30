/** How long a training task may take (Issues #3053, #3166 and #4498). */

import { assertEquals } from "@std/assert";
import {
  capTrainingMinutes,
  minutesLeft,
  overdueTraining,
  TRAINING_TASK_WATCHDOG_GRACE_MS,
  trainingDeadline,
} from "@neat/PerTaskTrainingTimeout.ts";

const isPastTrainingDeadline = (
  deadline: number,
  now: number,
  grace?: number,
) => overdueTraining([deadline], now, grace)[0];

/** Whether a run that has so much time left has too little to train in. */
const isTrainingBudgetTooSmall = (budgetMs: number) =>
  !trainingDeadline(1_000_000, 0, { hard: 1_000_000 + budgetMs }).enough;

Deno.test("capTrainingMinutes - cap clamps a large remaining run", () => {
  // 180 minutes left in the run, but a single task may only run 3 minutes.
  assertEquals(capTrainingMinutes(180, 3), 3);
});

Deno.test("capTrainingMinutes - remaining wins when it is smaller", () => {
  // Only 2 minutes left in the run — never schedule a task longer than that.
  assertEquals(capTrainingMinutes(2, 5), 2);
});

Deno.test("capTrainingMinutes - no cap returns the remaining run unchanged", () => {
  assertEquals(capTrainingMinutes(180, 0), 180);
  assertEquals(capTrainingMinutes(180, undefined), 180);
});

Deno.test("capTrainingMinutes - negative remaining sentinel propagates", () => {
  // -1 means "no remaining run budget"; the cap must not turn it positive.
  assertEquals(capTrainingMinutes(-1, 5), -1);
});

Deno.test("capTrainingMinutes - zero remaining (no run deadline) uses the cap", () => {
  // 0 means no overall run deadline; a configured cap still bounds the task.
  assertEquals(capTrainingMinutes(0, 5), 5);
  // No cap and no run deadline → no timeout (0).
  assertEquals(capTrainingMinutes(0, 0), 0);
});

Deno.test("capTrainingMinutes - fractional cap rounds up to at least one minute", () => {
  // A sub-minute cap still yields at least a 1-minute floor so the worker
  // makes forward progress before the timeout trips.
  assertEquals(capTrainingMinutes(180, 0.5), 1);
  assertEquals(capTrainingMinutes(180, 2.4), 3);
});

Deno.test("isPastTrainingDeadline - trips only once now passes deadline + grace", () => {
  const deadline = 1_000_000;
  assertEquals(isPastTrainingDeadline(deadline, deadline + 100, 1000), false);
  assertEquals(isPastTrainingDeadline(deadline, deadline + 1000, 1000), false);
  assertEquals(isPastTrainingDeadline(deadline, deadline + 1001, 1000), true);
});

Deno.test("isPastTrainingDeadline - a non-positive deadline never trips", () => {
  assertEquals(isPastTrainingDeadline(0, 1_000_000, 0), false);
  assertEquals(isPastTrainingDeadline(-1, 1_000_000, 0), false);
});

Deno.test("isPastTrainingDeadline - defaults to the watchdog grace constant", () => {
  const deadline = 1_000_000;
  // Inside the default grace → not past; just beyond it → past.
  assertEquals(
    isPastTrainingDeadline(
      deadline,
      deadline + TRAINING_TASK_WATCHDOG_GRACE_MS,
    ),
    false,
  );
  assertEquals(
    isPastTrainingDeadline(
      deadline,
      deadline + TRAINING_TASK_WATCHDOG_GRACE_MS + 1,
    ),
    true,
  );
});

// ============================================================================
// Issue #3166: reject implausibly small (sub-second) training budgets
// ============================================================================

Deno.test("isTrainingBudgetTooSmall - flags sub-second and non-positive budgets", () => {
  // The GRQ-16 millisecond budgets are all rejected.
  assertEquals(isTrainingBudgetTooSmall(16), true);
  assertEquals(isTrainingBudgetTooSmall(93), true);
  assertEquals(isTrainingBudgetTooSmall(0), true);
  assertEquals(isTrainingBudgetTooSmall(-250), true);
  // Just under and just over the default floor.
  assertEquals(isTrainingBudgetTooSmall(999), true);
  assertEquals(isTrainingBudgetTooSmall(1_000), false);
});

Deno.test("isTrainingBudgetTooSmall - a plausible or unbounded budget is accepted", () => {
  assertEquals(isTrainingBudgetTooSmall(60_000), false);
  // No timeout configured (infinite budget) is never too small.
  assertEquals(trainingDeadline(1_000_000, 0, {}).enough, true);
});

Deno.test("minutesLeft - whole minutes, or -1 when none is left", () => {
  const now = 1_000_000;
  assertEquals(minutesLeft(now, 0), 0, "a run with no end");
  assertEquals(minutesLeft(now, now + 600_000), 10);
  assertEquals(minutesLeft(now, now + 29_000), -1);
  assertEquals(minutesLeft(now, now - 600_000), -1);
});

Deno.test("trainingDeadline - no task starts once its run has nothing left", () => {
  assertEquals(trainingDeadline(1_000_000, -1, {}).enough, false);
});
