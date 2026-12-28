/**
 * Issue #3970: configuration of identity-initialised structural mutation.
 *
 * `structuralWeightScale` and `structuralNewbornGraceRounds` default to the
 * historical behaviour, are coerced from CLI strings like every other numeric
 * option, and reject values that would make `Synapse.randomWeight()` assert
 * mid-run.
 */
import { assertEquals, assertThrows } from "@std/assert";
import { Creature, type CreatureExport, Mutation } from "../../mod.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Mutator } from "@neat/Mutator.ts";
import { resolveStructuralMutationOptions } from "@mutate/StructuralMutationOptions.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import {
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { withRngTestLock } from "../_rngTestLock.ts";

Deno.test("structural mutation options - defaults reproduce current behaviour", () => {
  const config = createNeatConfig({});
  assertEquals(config.structuralWeightScale, 1);
  assertEquals(config.structuralNewbornGraceRounds, 0);
});

Deno.test("structural mutation options - accept overrides, including CLI strings", () => {
  const config = createNeatConfig({
    structuralWeightScale: "0.01" as unknown as number,
    structuralNewbornGraceRounds: "3" as unknown as number,
  });
  assertEquals(config.structuralWeightScale, 0.01);
  assertEquals(config.structuralNewbornGraceRounds, 3);
});

Deno.test("structural mutation options - reject values that cannot produce a weight", () => {
  assertThrows(
    () => createNeatConfig({ structuralWeightScale: 0 }),
    Error,
    "structuralWeightScale",
  );
  assertThrows(
    () => createNeatConfig({ structuralWeightScale: -1 }),
    Error,
  );
  assertThrows(
    () => createNeatConfig({ structuralNewbornGraceRounds: 1.5 }),
    Error,
  );
  assertThrows(
    () => createNeatConfig({ structuralNewbornGraceRounds: -1 }),
    Error,
  );
});

Deno.test("resolveStructuralMutationOptions - fills defaults and validates input", () => {
  assertEquals(resolveStructuralMutationOptions(undefined), {
    structuralWeightScale: 1,
    structuralNewbornGraceRounds: 0,
  });
  assertEquals(resolveStructuralMutationOptions({}), {
    structuralWeightScale: 1,
    structuralNewbornGraceRounds: 0,
  });
  assertEquals(
    resolveStructuralMutationOptions({ structuralWeightScale: 0.5 }),
    { structuralWeightScale: 0.5, structuralNewbornGraceRounds: 0 },
  );

  assertThrows(
    () =>
      resolveStructuralMutationOptions({
        structuralWeightScale: Number.NaN,
      }),
    ConfigurationError,
  );
  assertThrows(
    () =>
      resolveStructuralMutationOptions({
        structuralNewbornGraceRounds: -2,
      }),
    ConfigurationError,
  );
});

Deno.test("structural mutation options - a scale wider than the default is accepted", () => {
  const config = createNeatConfig({ structuralWeightScale: 4 });
  assertEquals(
    config.structuralWeightScale,
    4,
    "A wider-than-default scale is a legitimate sweep point",
  );
});

function seedCreature(): Creature {
  const json: CreatureExport = {
    neurons: [
      { type: "hidden", uuid: "hidden-0", squash: "IDENTITY", bias: 0.1 },
      { type: "hidden", uuid: "hidden-1", squash: "IDENTITY", bias: -0.2 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0.05 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 0.4 },
      { fromUUID: "input-1", toUUID: "hidden-1", weight: 0.6 },
      { fromUUID: "hidden-0", toUUID: "output-0", weight: 0.7 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: -0.3 },
    ],
    input: 2,
    output: 1,
  };
  return Creature.fromJSON(json);
}

Deno.test("Mutator - default config is bit-identical to an explicit scale of 1 on a fixed seed", async () => {
  await withRngTestLock(() => {
    const previous = getRandomNumberGenerator();
    try {
      const run = (options: Record<string, number>): string => {
        // `createNeatConfig` installs the run RNG itself, so the seed goes
        // through the config rather than through the global setter.
        const config = createNeatConfig({
          mutation: Mutation.FFW,
          seed: 3970,
          ...options,
        });
        const mutator = new Mutator(config);
        const population = [seedCreature()];
        for (let generation = 0; generation < 20; generation++) {
          mutator.mutate(population);
        }
        return JSON.stringify(population[0].exportJSON());
      };

      const baseline = run({});
      const explicit = run({
        structuralWeightScale: 1,
        structuralNewbornGraceRounds: 0,
      });
      assertEquals(
        explicit,
        baseline,
        "The documented defaults must reproduce the current build exactly",
      );
    } finally {
      setRandomNumberGenerator(previous);
    }
  });
});
