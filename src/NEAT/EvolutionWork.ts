import type { Creature } from "@creature";

/** Run-scoped cancellation and diagnostics for generation construction. */
export interface EvolutionWork {
  abandoned(): boolean;
  report(operation: string, creature?: Creature, progress?: string): void;
  /** Production uses time slices; tests can control scheduling. */
  yield(): Promise<void>;
}

function timerYield(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Bound synchronous bursts without paying for a timer on every small step. */
export function createCooperativeYield(
  now: () => number = () => performance.now(),
  yieldTask: () => Promise<void> = timerYield,
): () => Promise<void> {
  let nextYieldMS = -Infinity;
  return async () => {
    if (now() < nextYieldMS) return;
    // A task turn, rather than a microtask, services deadlines and worker messages.
    await yieldTask();
    nextYieldMS = now() + 10;
  };
}

/** Default time slice for callers without a run-scoped work controller. */
const yieldToEventLoop = createCooperativeYield();

/**
 * Check both sides of the yield so teardown closes admission immediately.
 * `onYield` runs once the first check passes, just before the thread is
 * yielded.
 */
export async function continueEvolution(
  work?: EvolutionWork,
  onYield?: () => void,
): Promise<boolean> {
  if (work?.abandoned()) return false;
  onYield?.();
  await (work?.yield() ?? yieldToEventLoop());
  return !work?.abandoned();
}

/**
 * Waits for `promise`, but gives up once `work` is abandoned (Issue #4316). The
 * promise is left to settle by itself, and its late outcome is dropped.
 * Abandonment is polled with a timer, because nothing announces it.
 */
export async function waitUnlessAbandoned(
  work: EvolutionWork | undefined,
  promise: Promise<unknown>,
  pollMS = 250,
): Promise<void> {
  if (!work) {
    await promise;
    return;
  }
  const settled = promise.then(() => true);
  // A rejection after the wait is given up must not be unhandled.
  settled.catch(() => {});
  while (!work.abandoned()) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), pollMS);
    });
    try {
      // deno-lint-ignore no-await-in-loop
      if (await Promise.race([settled, poll])) return;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Drive a generator one step per cooperative boundary; false when admission
 * closed first. Admission is checked, and the thread yielded, before every
 * `next()`, so a step that yields a label runs only after that check (Issue
 * #4316). `onStep` receives each value the generator yields, before the next
 * admission check, so it can report the sub-step about to run. `onYield` runs
 * just before the thread is yielded, and `onStep` then receives the pending
 * value again once admission passes, so time spent by other tasks during the
 * yield is not billed to the sub-step. `beforeStep` receives the pending value
 * before the admission check, unless the work is already abandoned; a promise it
 * returns is awaited, so the step can wait for work done off the main thread.
 */
export async function runStepsCooperatively<T>(
  steps: Iterator<T>,
  work?: EvolutionWork,
  onStep?: (value: T) => void,
  onYield?: () => void,
  beforeStep?: (value: T) => Promise<void> | undefined,
): Promise<boolean> {
  let pending: { value: T } | undefined;
  for (;;) {
    if (pending && !work?.abandoned()) {
      const wait = beforeStep?.(pending.value);
      // deno-lint-ignore no-await-in-loop
      if (wait) await wait;
    }
    // deno-lint-ignore no-await-in-loop
    if (!(await continueEvolution(work, onYield))) return false;
    if (pending) onStep?.(pending.value);
    const result = steps.next();
    if (result.done) return true;
    pending = { value: result.value };
    onStep?.(result.value);
  }
}
