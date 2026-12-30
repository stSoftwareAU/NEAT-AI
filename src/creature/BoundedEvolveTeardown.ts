/**
 * BoundedEvolveTeardown.ts — bounded post-loop teardown (GRQ #4472, part of
 * GRQ #4469).
 *
 * Breaking out of the evolve generation loop on time is only half of returning
 * control to the caller. After the loop breaks, `evolveDir` (and its `evolveRL`
 * sibling) still has to terminate every worker, drain the
 * background discovery replay queue, restore the champion and write the
 * checkpoint. Every one of those steps could block indefinitely:
 *
 *  - `WorkerHandler.terminate()` was called unguarded, so a handler that threw
 *    (or handed back a promise that never settles) skipped the replay drain,
 *    the champion restore **and** `writeCreatures` — the evolved improvement was
 *    lost along with the run.
 *  - `DiscoveryReplayQueue.waitForCompletion(hardDeadlineTS)` only consults its
 *    cap *between* replays. Enter it before the cap with a replay that never
 *    settles and the `await` is unbounded — exactly the shape of the GRQ-22
 *    child that went silent for ~2.5 h.
 *
 * This module makes the teardown itself bounded, so "the loop ended on time"
 * always translates into "the process returned on time":
 *
 *  1. **Persist first.** The checkpoint write and then the champion restore run
 *     before anything that can block, so completed work reaches disk even in
 *     the worst case (Issue #4239).
 *  2. **Bound each blocking step.** Worker termination and the replay drain get
 *     a short, explicit budget. Detaching something we cannot stop is
 *     acceptable; hanging on it is not.
 *  2b. **Name unmerged work.** Once the workers are down, a training or
 *     discovery task still in flight (an interrupted stop leaves it there) is
 *     logged as abandoned, and a result that settled after the last
 *     generation's results were processed — including one that settled while
 *     the persist was awaiting — is logged as discarded, both by task ID
 *     (Issue #4099). Neither is part of the evolved state, so neither gates
 *     the persist.
 *  3. **Say what was left behind.** One summary line names every abandoned
 *     step, so a future silent-child log is diagnosable rather than a mystery.
 *
 * The clock is injectable and the deadline is polled (never armed as a single
 * `setTimeout`), so tests drive every branch with no real waits — the
 * behavioural-test policy from #2888.
 */

import {
  awaitWithinHardDeadline,
  HARD_DEADLINE_BREACHED,
} from "@neat/HardDeadlineRace.ts";
import { getLogger } from "@utils/Logger.ts";

/**
 * Default budget, in milliseconds, for each blocking teardown step.
 *
 * Short enough that a wedged worker or replay cannot meaningfully extend the
 * run past its hard deadline, long enough for an orderly termination and for a
 * cooperative replay to notice its abort signal.
 */
export const DEFAULT_TEARDOWN_STEP_BUDGET_MS = 5_000;

/** How often a teardown budget is polled while a step is in flight. */
export const TEARDOWN_POLL_INTERVAL_MS = 50;

/**
 * The worker surface teardown needs. `WorkerHandler.terminate()` returns
 * `void`, but the contract allows a promise so an implementation that cannot
 * stop promptly is bounded rather than awaited forever.
 */
export interface TerminableWorker {
  terminate(): void | Promise<unknown>;
  /**
   * Tells the worker that teardown has begun, so it starts nothing new (Issue
   * #4200). Must return promptly. Optional: a worker that does not support it is
   * only terminated.
   */
  beginTeardown?(): void;
  /**
   * Resolves `true` once nothing that the worker was given still runs, or `false`
   * when the timeout passes first (Issue #4200). Called after `beginTeardown()`
   * and the persist. Optional.
   */
  awaitNativeIdle?(timeoutMS: number): Promise<boolean>;
}

/** The replay-queue surface teardown needs — satisfied by `DiscoveryReplayQueue`. */
export interface ReplayDrainQueue {
  waitForCompletion(hardDeadlineTS?: number): Promise<void>;
  isReplayInProgress(): boolean;
  /** Optional cooperative abandon used when the drain budget expires. */
  abandonInFlightReplay?(): boolean;
}

/** What the teardown actually managed to do — returned for tests and callers. */
export interface BoundedEvolveTeardownReport {
  /**
   * Completed training/discovery results that were never merged and were
   * discarded (and logged by task ID) after the workers stopped (Issue #4099).
   */
  resultsDiscarded: number;
  /**
   * Training/discovery tasks still in flight after the workers stopped, logged
   * by task ID as abandoned (Issue #4099).
   */
  tasksAbandoned: number;
  /** Workers whose `terminate()` completed inside the budget. */
  workersTerminated: number;
  /** Workers left detached: `terminate()` threw or outlived the budget. */
  workersAbandoned: number;
  /** True when the replay queue drained inside its budget. */
  replayDrained: boolean;
  /** True when the in-flight replay was signalled to abort and left running. */
  replayAbandoned: boolean;
}

/** Inputs to {@link runBoundedEvolveTeardown}. */
export interface BoundedEvolveTeardownOptions {
  /** Entry point being torn down (`"evolveDir"`, …) — used in log lines. */
  label: string;
  /**
   * Checkpoint write, then champion restore (Issue #4239). Runs unbounded,
   * first, so the evolved improvement is on disk before any step that can block.
   * The write precedes the restore because the caller is itself a population
   * member. A failure is logged, the rest of the teardown still runs, and the
   * error is re-thrown once the workers are down — never swallowed.
   */
  persist: () => Promise<void>;
  /**
   * The run's `Neat` instance (or any surface with these two methods). Once the
   * workers are down, its still-in-flight tasks are logged by task ID as
   * abandoned and its completed-but-unmerged results as discarded (Issue
   * #4099). Required: a caller that skips it would silently lose both.
   */
  neat: {
    abandonInFlightAtTeardown(): number;
    discardUnprocessedResults(): number;
  };
  /** Worker handlers to terminate. Empty/omitted is a no-op. */
  workers?: readonly TerminableWorker[];
  /** Background replay queue to drain. */
  replayQueue: ReplayDrainQueue;
  /**
   * The run's absolute hard cap (epoch ms), or 0 when no timeout was
   * configured. An uncapped run keeps the unbounded Issue #1509 drain: with no
   * deadline there is nothing to be late for, and callers that delete the data
   * directory afterwards still need the replay finished.
   */
  hardDeadlineMS: number;
  /** Clock, injectable for tests (#2888). Defaults to `Date.now`. */
  now?: () => number;
  /** Per-step budget. Defaults to {@link DEFAULT_TEARDOWN_STEP_BUDGET_MS}. */
  budgetMS?: number;
  /** Deadline poll interval. Defaults to {@link TEARDOWN_POLL_INTERVAL_MS}. */
  pollIntervalMS?: number;
}

/** A positive, finite budget; anything else falls back to the default. */
function normaliseBudget(budgetMS: number | undefined): number {
  return budgetMS !== undefined && Number.isFinite(budgetMS) && budgetMS > 0
    ? budgetMS
    : DEFAULT_TEARDOWN_STEP_BUDGET_MS;
}

/**
 * Tell every worker that teardown has begun (Issue #4200), before the persist
 * and before any `terminate()`. A worker still busy while the checkpoint is
 * written must not start a GPU probe or an analysis pass in that window; on a
 * GPU-off host that initialisation is what loaded Mesa and aborted GRQ-7. A
 * worker whose signal throws is logged and left to `terminate()`.
 */
function beginWorkerTeardown(
  label: string,
  workers: readonly TerminableWorker[],
): void {
  for (let i = 0; i < workers.length; i++) {
    try {
      workers[i].beginTeardown?.();
    } catch (error) {
      getLogger().warn(
        `[${label}] teardown: worker ${i} beginTeardown() failed — ` +
          `terminating it anyway`,
        error,
      );
    }
  }
}

/**
 * Give work that began before teardown time to end (Issue #4200), on one budget
 * shared by every worker.
 *
 * `beginTeardown()` refuses new work but cannot reach a call that runs. One inside
 * NEAT-AI-Discovery may be starting a GPU driver, which must not happen while the
 * process winds down, so it is awaited first. A worker that is still busy after the
 * budget is named and terminated anyway, and its call ends by itself or with the
 * process.
 */
async function awaitNativeIdle(
  label: string,
  workers: readonly TerminableWorker[],
  budgetMS: number,
): Promise<void> {
  const waits: Promise<void>[] = [];
  for (let i = 0; i < workers.length; i++) {
    const worker = workers[i];
    if (worker.awaitNativeIdle === undefined) continue;
    let pending: Promise<boolean>;
    try {
      pending = worker.awaitNativeIdle(budgetMS);
    } catch (error) {
      getLogger().warn(
        `[${label}] teardown: worker ${i} awaitNativeIdle() failed — ` +
          `terminating it anyway`,
        error,
      );
      continue;
    }
    waits.push(
      pending.then((idle) => {
        if (!idle) {
          getLogger().warn(
            `[${label}] teardown: worker ${i} still had work running after ` +
              `${budgetMS} ms — terminating it anyway`,
          );
        }
      }, (error) => {
        getLogger().warn(
          `[${label}] teardown: worker ${i} awaitNativeIdle() failed — ` +
            `terminating it anyway`,
          error,
        );
      }),
    );
  }
  await Promise.all(waits);
}

/**
 * Invoke `terminate()`, returning the promise to bound, `undefined` when it
 * completed synchronously, or the thrown error.
 *
 * A synchronous `terminate()` — what `WorkerHandler` does — needs no
 * race at all, so the common path stays allocation-free.
 */
function beginTerminate(
  worker: TerminableWorker,
): { pending?: Promise<unknown>; error?: unknown } {
  try {
    const outcome = worker.terminate();
    return outcome === undefined || outcome === null
      ? {}
      : { pending: Promise.resolve(outcome) };
  } catch (error) {
    return { error };
  }
}

/**
 * Terminate every worker, giving the whole step one shared budget.
 *
 * A worker that throws, or whose `terminate()` outlives the budget, is counted
 * as abandoned and named in the log rather than waited on. Termination is not
 * cancellable, so an abandoned worker keeps running — the caller's process may
 * therefore outlive this function, which is why the abandon is logged loudly.
 */
async function terminateWorkers(
  label: string,
  workers: readonly TerminableWorker[],
  now: () => number,
  budgetMS: number,
  pollIntervalMS: number,
): Promise<{ terminated: number; abandoned: number }> {
  let terminated = 0;
  let abandoned = 0;
  if (workers.length === 0) return { terminated, abandoned };

  const deadlineMS = now() + budgetMS;

  for (let i = workers.length; i--;) {
    const { pending, error } = beginTerminate(workers[i]);
    if (error !== undefined) {
      abandoned++;
      getLogger().warn(
        `[${label}] teardown: worker ${i} terminate() failed — detaching it ` +
          `and continuing`,
        error,
      );
      continue;
    }
    if (pending === undefined) {
      terminated++;
      continue;
    }
    // deno-lint-ignore no-await-in-loop
    const outcome = await awaitWithinHardDeadline(
      pending,
      deadlineMS,
      now,
      () => {
        getLogger().warn(
          `[${label}] teardown: worker ${i} did not stop within the ` +
            `${budgetMS} ms budget — detaching it and continuing`,
        );
      },
      pollIntervalMS,
    );
    if (outcome === HARD_DEADLINE_BREACHED) {
      abandoned++;
    } else {
      terminated++;
    }
  }

  return { terminated, abandoned };
}

/**
 * Drain the background replay queue within a bounded budget.
 *
 * The queue's own cap only stops it starting *another* replay, so a replay
 * already in flight when the drain begins can outlive the cap entirely. The
 * drain therefore ends no later than `max(hardDeadline, now) + budget`; when it
 * expires the in-flight replay is signalled to abort and left running.
 *
 * An uncapped run (`hardDeadlineMS === 0`) keeps the unbounded Issue #1509
 * wait — there is no deadline to be late for.
 */
async function drainReplayQueue(
  label: string,
  queue: ReplayDrainQueue,
  hardDeadlineMS: number,
  now: () => number,
  budgetMS: number,
  pollIntervalMS: number,
): Promise<{ drained: boolean; abandoned: boolean }> {
  const drainDeadlineMS = hardDeadlineMS > 0
    ? Math.max(hardDeadlineMS, now()) + budgetMS
    : 0;

  const drain = queue
    .waitForCompletion(hardDeadlineMS || undefined)
    .catch((error: unknown) => {
      getLogger().error(
        `[${label}] teardown: replay queue drain failed`,
        error,
      );
    });

  const outcome = await awaitWithinHardDeadline(
    drain,
    drainDeadlineMS,
    now,
    () => {
      getLogger().warn(
        `[${label}] teardown: replay queue still draining after the ` +
          `${budgetMS} ms budget — signalling abort and continuing`,
      );
    },
    pollIntervalMS,
  );

  if (outcome !== HARD_DEADLINE_BREACHED) {
    return { drained: true, abandoned: false };
  }

  queue.abandonInFlightReplay?.();
  return { drained: false, abandoned: true };
}

/**
 * Run the bounded post-loop teardown shared by `evolveDir` and `evolveRL`.
 *
 * Order matters: tell the workers teardown has begun, then persist, then let
 * work that already runs end, then terminate workers, then name unmerged work, then
 * drain the replay queue. Persisting before the blocking steps is what protects
 * the evolved improvement — every later step can be abandoned without losing
 * it.
 *
 * @throws Whatever `persist` threw, re-thrown after the workers are down so a
 *         failed checkpoint write is loud and still leaves nothing running.
 */
export async function runBoundedEvolveTeardown(
  options: BoundedEvolveTeardownOptions,
): Promise<BoundedEvolveTeardownReport> {
  const now = options.now ?? Date.now;
  const budgetMS = normaliseBudget(options.budgetMS);
  const pollIntervalMS = options.pollIntervalMS ?? TEARDOWN_POLL_INTERVAL_MS;
  const label = options.label;

  // 0. From here on no worker may start new GPU/driver work (Issue #4200).
  beginWorkerTeardown(label, options.workers ?? []);

  // 1. Persist before anything that can block: a wedged worker or replay must
  //    never cost us the generations already evolved.
  let persistError: unknown;
  let persistFailed = false;
  try {
    await options.persist();
  } catch (error) {
    persistError = error;
    persistFailed = true;
    getLogger().error(
      `[${label}] teardown: persisting evolved checkpoint and champion failed`,
      error,
    );
  }

  // 1b. Let work that already runs end before any worker is terminated (Issue
  //     #4200). After the persist, so it can never cost
  //     the checkpoint; bounded, so a call that never returns cannot hang us.
  await awaitNativeIdle(label, options.workers ?? [], budgetMS);

  // 2. Workers, on a shared budget.
  const { terminated, abandoned } = await terminateWorkers(
    label,
    options.workers ?? [],
    now,
    budgetMS,
    pollIntervalMS,
  );

  // 2b. Name what never reached a terminal line. Workers are down, so nothing
  //     more can settle; running after the persist awaits means a result that
  //     settled during them is named too. In-flight first, so it cannot settle
  //     into the queues the discard then clears.
  const tasksAbandoned = options.neat.abandonInFlightAtTeardown();
  const resultsDiscarded = options.neat.discardUnprocessedResults();

  // A failed persist is re-thrown here — after the workers are down, so the
  // caller is not left with a live pool, and before the replay drain, which
  // exists only to protect work this run can no longer produce.
  if (persistFailed) throw persistError;

  // 3. Replay queue, on its own budget.
  const { drained, abandoned: replayAbandoned } = await drainReplayQueue(
    label,
    options.replayQueue,
    options.hardDeadlineMS,
    now,
    budgetMS,
    pollIntervalMS,
  );

  const report: BoundedEvolveTeardownReport = {
    resultsDiscarded,
    tasksAbandoned,
    workersTerminated: terminated,
    workersAbandoned: abandoned,
    replayDrained: drained,
    replayAbandoned,
  };

  // 4. One summary line. GRQ-22 was diagnosable only as "silence"; a run that
  //    leaves something behind now says so at the moment it hands back control.
  const summary = `[${label}] teardown complete: ` +
    `${terminated} worker(s) terminated, ${abandoned} detached; ` +
    `replay queue ${drained ? "drained" : "abandoned still-running"}`;
  if (abandoned > 0 || replayAbandoned) {
    getLogger().warn(
      `${summary} — the detached work goes on until it ends, and an episode ` +
        "worker keeps the process alive until then",
    );
  } else {
    getLogger().info(summary);
  }

  return report;
}
