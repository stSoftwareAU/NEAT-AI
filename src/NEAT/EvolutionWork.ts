import type { Creature } from "@creature";

/** Run-scoped cancellation and diagnostics for generation construction. */
export interface EvolutionWork {
  abandoned(): boolean;
  report(operation: string, creature?: Creature, progress?: string): void;
  /** Production uses a timer; a controlled scheduler can drive tests. */
  yield(): Promise<void>;
}

/** Microtasks cannot service the deadline timers or worker messages. */
export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Check both sides of the yield so teardown closes admission immediately. */
export async function continueEvolution(
  work?: EvolutionWork,
): Promise<boolean> {
  if (work?.abandoned()) return false;
  await (work?.yield() ?? yieldToEventLoop());
  return !work?.abandoned();
}
