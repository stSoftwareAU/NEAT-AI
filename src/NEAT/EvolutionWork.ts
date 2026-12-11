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

/** Check both sides of the yield so teardown closes admission immediately. */
export async function continueEvolution(
  work?: EvolutionWork,
): Promise<boolean> {
  if (work?.abandoned()) return false;
  await (work?.yield() ?? yieldToEventLoop());
  return !work?.abandoned();
}

/** Drive a generator one step per cooperative boundary; false when admission closed first. */
export async function runStepsCooperatively(
  steps: Iterator<unknown>,
  work?: EvolutionWork,
): Promise<boolean> {
  for (;;) {
    // deno-lint-ignore no-await-in-loop
    if (!(await continueEvolution(work))) return false;
    if (steps.next().done) return true;
  }
}
