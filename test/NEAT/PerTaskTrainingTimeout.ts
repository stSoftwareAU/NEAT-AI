/**
 * How long a training task may take (Issues #3053 and #3166). The rules are
 * tested in `neat-ai/src/budget/tests.rs`; here TypeScript gets the answers.
 */
import { assertEquals } from "@std/assert";
import {
  capTrainingMinutes,
  minutesLeft,
  overdueTraining,
  TRAINING_TASK_WATCHDOG_GRACE_MS,
  trainingDeadline,
} from "@neat/PerTaskTrainingTimeout.ts";

const NOW = 1_000_000_000_000;
const MINUTE = 60_000;

Deno.test("minutesLeft - 0 when the run has no end, and -1 when none is left", () => {
  assertEquals(minutesLeft(NOW, 0), 0);
  assertEquals(minutesLeft(NOW, NOW + 10 * MINUTE), 10);
  assertEquals(minutesLeft(NOW, NOW - 10 * MINUTE), -1);
});

Deno.test("capTrainingMinutes - a cap shortens what the run has left", () => {
  assertEquals(capTrainingMinutes(180, 3), 3);
  assertEquals(capTrainingMinutes(180, undefined), 180);
  assertEquals(capTrainingMinutes(0, 5), 5, "a run with no end");
  assertEquals(capTrainingMinutes(-1, 5), -1, "a run with nothing left");
});

Deno.test("trainingDeadline - the first limit counts, and has to leave enough time", () => {
  const [soon, late] = [NOW + MINUTE, NOW + 9 * MINUTE];
  const own = NOW + 5 * MINUTE;
  assertEquals(trainingDeadline(NOW, 5, {}), { deadline: own, enough: true });
  assertEquals(
    trainingDeadline(NOW, 5, { end: late, hard: soon }),
    { deadline: soon, enough: true },
  );
  assertEquals(
    trainingDeadline(NOW, 5, { end: NOW + 93, hard: 0 }),
    { deadline: NOW + 93, enough: false },
  );
  assertEquals(trainingDeadline(NOW, 0, {}), { deadline: 0, enough: true });
});

Deno.test("overdueTraining - tells which tasks are past the grace", () => {
  const now = NOW + TRAINING_TASK_WATCHDOG_GRACE_MS;
  const deadlines = [0, NOW - 1, NOW];
  assertEquals(overdueTraining(deadlines, now), [false, true, false]);
  assertEquals(overdueTraining(deadlines, NOW, 0), [false, true, false]);
  assertEquals(overdueTraining([], now), []);
});
