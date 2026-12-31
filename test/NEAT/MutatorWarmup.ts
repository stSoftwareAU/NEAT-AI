import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Mutation } from "@neat/Mutation.ts";
import { Mutator } from "@neat/Mutator.ts";
import {
  createSeededRng,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

/** Mutations excluded during seed warm-up (structural reduction / squash change). */
const WARMUP_BLOCKED = [
  Mutation.SUB_NODE,
  Mutation.SUB_CONN,
  Mutation.MOD_SQUASH,
  Mutation.SWAP_NODES,
  Mutation.ADD_SELF_CONN,
  Mutation.SUB_SELF_CONN,
  Mutation.ADD_BACK_CONN,
  Mutation.SUB_BACK_CONN,
];

/** The operators that 200 turns take. */
function taken(growing: boolean): Set<string> {
  setRandomNumberGenerator(createSeededRng(99));
  const mutator = new Mutator(createNeatConfig({
    populationSize: 10,
    mutationRate: 1,
    mutation: [...new Set([...Mutation.FFW, ...Mutation.ALL])],
    feedbackLoop: true,
  }));
  mutator.round = { growing };
  mutator.mutate(
    Array.from(
      { length: 200 },
      () => new Creature(3, 2, { layers: [{ count: 8 }] }),
    ),
  );
  return new Set(Object.keys(mutator.finish([]).operators));
}

Deno.test("MutatorWarmup: a creature loses nothing while the run warms up", () => {
  const operators = taken(true);
  assert(operators.has(Mutation.ADD_NODE.name));
  assertEquals(WARMUP_BLOCKED.filter(({ name }) => operators.has(name)), []);
});

Deno.test("MutatorWarmup: every mutation comes back afterwards", () => {
  const operators = taken(false);
  assert(operators.has(Mutation.SUB_NODE.name));
  assert(operators.has(Mutation.MOD_SQUASH.name));
});
