import { generationCheckpoint } from "./GenerationCheckpoint.ts";

/** Run mutation in the same reverse order as Mutator, yielding between creatures. */
export async function mutateCooperatively<T>(
  creatures: readonly T[],
  mutate: (creature: T) => void | Promise<void>,
  abandoned: () => boolean,
): Promise<boolean> {
  for (let i = creatures.length; i--;) {
    // A timer, rather than a microtask, lets deadline and watchdog messages run.
    // deno-lint-ignore no-await-in-loop
    if (!await generationCheckpoint(abandoned)) return false;
    // deno-lint-ignore no-await-in-loop
    await mutate(creatures[i]);
  }
  return !abandoned();
}
