/**
 * Issue #3973: `skipConnectionRate` selects the targeted skip-connection
 * operator. How often it does, and that the default never does, is tested in
 * `neat-ai/src/mutation/choice.rs`.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { Mutation } from "@neat/Mutation.ts";
import { Mutator } from "@neat/Mutator.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { withRngTestLock } from "../_rngTestLock.ts";
import { chainCreature, neuronIndex } from "../mutate/_chainCreature.ts";

Deno.test("skipConnectionRate - the operator stays out of Mutation.ALL and FFW", () => {
  const all = Mutation.ALL.map((m) => m.name);
  const ffw = Mutation.FFW.map((m) => m.name);
  assert(
    !all.includes(Mutation.ADD_SKIP_CONN.name),
    "an existing `mutation: ALL` config must not gain the operator",
  );
  assert(!ffw.includes(Mutation.ADD_SKIP_CONN.name));
});

Deno.test("skipConnectionRate - a full mutation batch adds the bypass and stays valid", async () => {
  await withRngTestLock(() => {
    const previous = getRandomNumberGenerator();
    try {
      setRandomNumberGenerator(createSeededRng(3973));
      const creature = chainCreature(6);
      const entry = neuronIndex(creature, "run-0");
      const output = neuronIndex(creature, "output-0");
      const before = creature.synapses.length;

      const config = createNeatConfig({
        populationSize: 10,
        mutation: Mutation.ALL,
        mutationRate: 1,
        mutationAmount: 1,
        skipConnectionRate: 1,
      });
      const mutator = new Mutator(config);
      mutator.mutate([creature]);

      assertEquals(creature.synapses.length, before + 1);
      assert(
        creature.hasConnection(entry, output),
        "the batch should have added the bypass around the run",
      );
      creature.validate();
    } finally {
      setRandomNumberGenerator(previous);
    }
  });
});

Deno.test("skipConnectionRate - the config refuses values out of range", () => {
  assertThrows(
    () => createNeatConfig({ populationSize: 10, skipConnectionRate: 1.5 }),
    ConfigurationError,
    "Skip connection rate",
  );
  assertThrows(
    () => createNeatConfig({ populationSize: 10, skipMinRunLength: 1 }),
    ConfigurationError,
    "Skip minimum run length",
  );
  assertThrows(
    () => createNeatConfig({ populationSize: 10, skipMinRunLength: 2.5 }),
    ConfigurationError,
    "Skip minimum run length must be an integer",
  );
});

Deno.test("skipConnectionRate - skipMinRunLength reaches the operator", async () => {
  await withRngTestLock(() => {
    const previous = getRandomNumberGenerator();
    try {
      setRandomNumberGenerator(createSeededRng(3973));
      // A run of six is bypassed at the default minimum of four, and left alone
      // when the minimum is raised above it.
      const creature = chainCreature(6);
      const before = creature.synapses.length;
      const config = createNeatConfig({
        populationSize: 10,
        mutation: Mutation.ALL,
        mutationRate: 1,
        mutationAmount: 1,
        skipConnectionRate: 1,
        skipMinRunLength: 7,
      });
      new Mutator(config).mutate([creature]);
      assertEquals(
        creature.synapses.length,
        before,
        "a minimum above the run length must leave the creature alone",
      );
    } finally {
      setRandomNumberGenerator(previous);
    }
  });
});
