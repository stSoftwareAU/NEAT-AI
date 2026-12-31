/**
 * Mutations for tests that need a mutated creature. What each operator does is
 * tested in NEAT-AI-core, and how a run picks them in `neat-ai`.
 */
import type { Creature } from "@creature";
import { takeMutationTurn } from "@mutate/MutationTurn.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import type { CoreMutationName } from "@wasm/WasmMutateCreature.ts";

/** The operators that a creature which runs forwards may be given. */
export const FORWARD_OPERATORS = [
  "ADD_NODE",
  "SUB_NODE",
  "ADD_CONN",
  "SUB_CONN",
  "MOD_WEIGHT",
  "MOD_BIAS",
  "MOD_SQUASH",
  "SWAP_NODES",
] as const satisfies readonly CoreMutationName[];

/** Makes these mutations in turn, then a repair. Says whether anything changed. */
export function mutate(
  creature: Creature,
  ...operators: CoreMutationName[]
): boolean {
  return takeMutationTurn(
    creature,
    operators.map((operator) => ({ operator })),
    {},
    { forwardOnly: creature.forwardOnly === true },
  ).changed;
}

/** Makes `count` mutations, drawn from {@link FORWARD_OPERATORS}. */
export function mutateAtRandom(creature: Creature, count = 1): boolean {
  const random = getRandomNumberGenerator();
  const drawn = Array.from(
    { length: count },
    () => FORWARD_OPERATORS[random.randomInt(0, FORWARD_OPERATORS.length - 1)],
  );
  return mutate(creature, ...drawn);
}
