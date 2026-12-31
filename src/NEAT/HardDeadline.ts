/**
 * When a run of evolution has to stop. The deadlines are worked out in
 * `neat-ai/src/budget.rs`; the loops here compare them with the clock.
 */
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/**
 * How many times the expected duration (`timeoutMinutes`) a run may last
 * before NEAT-AI stops starting new generations and finishes with the evolved
 * population (GRQ #4141).
 *
 * A factor of `1` means "elapsed > expected" — the 15-minute expected-duration
 * default itself is unchanged; only the breach action changes from warn-only
 * to self-termination. The 3-hour GRQ wall-clock cap is not this lever.
 */
export const DEFAULT_OVERRUN_ENFORCEMENT_FACTOR = 1;

/**
 * How often the in-generation hard-deadline watchdog polls while a phase
 * (especially fitness) is in flight. Injectable `now` keeps tests free of
 * real waits (#2888).
 */
export const HARD_DEADLINE_WATCHDOG_INTERVAL_MS = 1_000;

/**
 * Why an `evolve*` run stopped. Distinguishes graceful over-run
 * self-termination, the T+15 hard-deadline abandon path, the loud
 * abandon of a first generation that never settled (Issue #4053), and a run
 * that lost its last lane.
 */
export type EvolveTerminationReason =
  | "overrun"
  | "hard-deadline"
  // Generation 1 outlived its own first-generation bound — Issue #4053.
  | "first-generation-wedged"
  // Every lane was quarantined, so nothing can be scored any more (GRQ #4489).
  | "no-lanes"
  | "iterations"
  | "target-error"
  | "interrupted";

/** When a run stops, in epoch ms. All are 0 when it has no `timeoutMinutes`. */
export interface RunDeadlines {
  /** The run has had its `timeoutMinutes`, which count as one at least. */
  readonly end: number;
  /** No other generation starts (GRQ #4141). */
  readonly overrun: number;
  /**
   * The work under way is abandoned (Issue #2895): `timeoutMinutes` and as much
   * grace, which is from 1 to 15 minutes.
   */
  readonly hard: number;
  /**
   * The first generation is abandoned (Issue #4053). It may go on past `hard`
   * for four times `timeoutMinutes`, up to an hour, because a run without it
   * has no winner to publish.
   */
  readonly firstGeneration: number;
}

/**
 * The deadlines of a run that began at `start`.
 *
 * @param factor How many times over the run may take its time before no other
 * generation starts.
 */
export function runDeadlines(
  start: number,
  minutes: number | undefined,
  factor: number = DEFAULT_OVERRUN_ENFORCEMENT_FACTOR,
): RunDeadlines {
  return callNeatAi("budget.deadlines", { start, minutes, factor });
}

/**
 * Whether a run is past one of its deadlines, with a generation to show for it.
 * The first generation has a deadline of its own (Issues #3940 and #4053).
 */
export function isPastRunDeadline(
  generationsCompleted: number,
  deadlineMS: number,
  nowMS: number,
): boolean {
  return generationsCompleted > 0 && deadlineMS > 0 && nowMS > deadlineMS;
}

/**
 * Margin the event-loop watchdog allows past an in-process bound before it
 * SIGKILLs the process (Issue #4067). Covers the bounded teardown budget.
 */
export const DEFAULT_WATCHDOG_MARGIN_MS = 5 * 60_000;

/**
 * Real-clock deadline (epoch ms) for the event-loop watchdog (Issue #4067):
 * `realNowMS + max(0, boundMS - injectedNowMS) + marginMS`.
 *
 * Anchoring on the real clock plus the *remaining* injected budget means an
 * injected start in the past never schedules the kill earlier than `marginMS`
 * from now. Pure: timestamps in, timestamp out (#2888).
 */
export function computeWatchdogDeadlineEpochMS(
  realNowMS: number,
  boundMS: number,
  injectedNowMS: number,
  marginMS: number,
): number {
  return realNowMS + Math.max(0, boundMS - injectedNowMS) + marginMS;
}
