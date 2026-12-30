/**
 * When a run stops. The rules are tested in `neat-ai/src/budget/tests.rs`; here
 * TypeScript gets the deadlines that Rust works out, and compares them with the
 * time. No test reads the clock (Issue #2888).
 */
import { assertEquals } from "@std/assert";
import { isPastRunDeadline, runDeadlines } from "@neat/HardDeadline.ts";

const START = 1_000_000_000_000;
const MINUTE = 60_000;

Deno.test("runDeadlines - a run has four deadlines", () => {
  const ten = START + 10 * MINUTE;
  const expected = {
    end: ten,
    overrun: ten,
    hard: ten + 10 * MINUTE,
    firstGeneration: ten + 50 * MINUTE,
  };
  assertEquals(runDeadlines(START, 10), expected);
  assertEquals(
    runDeadlines(START, 10, 2),
    { ...expected, overrun: ten + 10 * MINUTE },
    "it may start generations for twice its time",
  );
});

Deno.test("runDeadlines - they are 0 when the run has no time set", () => {
  const none = { end: 0, overrun: 0, hard: 0, firstGeneration: 0 };
  assertEquals(runDeadlines(START, 0), none);
  assertEquals(runDeadlines(START, undefined), none);
});

Deno.test("isPastRunDeadline - only with a generation done and a deadline set", () => {
  assertEquals(isPastRunDeadline(1, START, START + 1), true);
  assertEquals(isPastRunDeadline(1, START, START), false);
  assertEquals(isPastRunDeadline(0, START, START + 1), false);
  assertEquals(isPastRunDeadline(1, 0, START), false);
});
