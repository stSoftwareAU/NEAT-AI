/**
 * When a training task is overdue (Issue #3166). The rules are
 * tested in `neat-ai/src/budget/tests.rs`; here TypeScript gets the answers.
 */
import { assertEquals } from "@std/assert";
import {
  overdueTraining,
  TRAINING_TASK_WATCHDOG_GRACE_MS,
} from "@neat/PerTaskTrainingTimeout.ts";

const NOW = 1_000_000_000_000;

Deno.test("overdueTraining - tells which tasks are past the grace", () => {
  const now = NOW + TRAINING_TASK_WATCHDOG_GRACE_MS;
  const deadlines = [0, NOW - 1, NOW];
  assertEquals(overdueTraining(deadlines, now), [false, true, false]);
  assertEquals(overdueTraining(deadlines, NOW, 0), [false, true, false]);
  assertEquals(overdueTraining([], now), []);
});
