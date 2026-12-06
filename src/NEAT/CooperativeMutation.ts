/** Run mutation in the same reverse order as Mutator, yielding between creatures. */
export async function mutateCooperatively<T>(
  creatures: readonly T[],
  mutate: (creature: T) => void,
  abandoned: () => boolean,
): Promise<boolean> {
  for (let i = creatures.length; i--;) {
    // A timer, rather than a microtask, lets deadline and watchdog messages run.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (abandoned()) return false;
    mutate(creatures[i]);
  }
  return !abandoned();
}
