/**
 * Tests for Issue #2421: proactive weight/bias clamping at mutation and
 * training write sites.
 *
 * Issue #2378/#2384 added a reactive clamp when a creature is loaded from
 * JSON. Those tests live in `test/creature/WeightBiasOverflowClamp.ts`. This
 * suite verifies the *proactive* half: that mutation operators and training
 * propagation cannot produce an out-of-range value in memory, even when
 * the regularisation sets no limit — so a runaway value cannot
 * compound through scoring or serialisation before the next save/load cycle.
 *
 * @module
 */

import { createNeatConfig } from "@config/NeatConfig.ts";
import { assert } from "@std/assert";
import { Creature } from "@creature";
import { Mutation } from "@neat/Mutation.ts";
import { Mutator } from "@neat/Mutator.ts";
import { MAX_SAFE_WEIGHT_BIAS } from "@utils/WeightBiasClamp.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

/**
 * Creates a minimal creature with a single synapse and a known weight.
 */
function makeWeightCreature(initialWeight: number): Creature {
  return Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      {
        type: "output" as const,
        uuid: "output-0",
        bias: 0,
        squash: "IDENTITY",
      },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: initialWeight },
    ],
  });
}

/**
 * Creates a minimal creature with a single non-input neuron carrying a known bias.
 */
function makeBiasCreature(initialBias: number): Creature {
  return Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      {
        type: "output" as const,
        uuid: "output-0",
        bias: initialBias,
        squash: "IDENTITY",
      },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 0.5 },
    ],
  });
}

Deno.test(
  "ModWeight proactively clamps when maxAbsoluteWeight sets no limit",
  () => {
    // Seed just below MAX_SAFE_INTEGER so the L2/small-change maths keeps the
    // value finite but well over the safe range. fromJSON will clamp on load,
    // so we must inject the extreme value *after* construction to simulate an
    // in-memory runaway.
    const creature = makeWeightCreature(1);
    creature.synapses[0].weight = 9.9e15;

    // Leave the regulariser's own hard limit out of it, so only the proactive
    // overflow guard can keep the value in range.
    const mutator = new Mutator(createNeatConfig({
      weightRegularisation: {
        maxAbsoluteWeight: Number.MAX_VALUE,
        maxWeightChange: Number.MAX_VALUE,
      },
    }));

    // Run many mutations. Regardless of RNG draws the operator must never
    // write a weight above MAX_SAFE_WEIGHT_BIAS.
    for (let i = 0; i < 200; i++) {
      mutator.mutateCreature(creature, Mutation.MOD_WEIGHT);
      const w = creature.synapses[0].weight;
      assert(
        Math.abs(w) <= MAX_SAFE_WEIGHT_BIAS,
        `Weight ${w} exceeded MAX_SAFE_WEIGHT_BIAS after iteration ${i}`,
      );
    }
  },
);

Deno.test(
  "ModBias proactively clamps when maxAbsoluteBias sets no limit",
  () => {
    const creature = makeBiasCreature(1);
    // Inject an extreme bias past construction to simulate a runaway already
    // in memory.
    creature.neurons[creature.input].bias = 9.9e15;

    const mutator = new Mutator(createNeatConfig({
      biasRegularisation: {
        maxAbsoluteBias: Number.MAX_VALUE,
        maxBiasChange: Number.MAX_VALUE,
      },
    }));

    for (let i = 0; i < 200; i++) {
      mutator.mutateCreature(creature, Mutation.MOD_BIAS);
      const b = creature.neurons[creature.input].bias;
      assert(
        Math.abs(b) <= MAX_SAFE_WEIGHT_BIAS,
        `Bias ${b} exceeded MAX_SAFE_WEIGHT_BIAS after iteration ${i}`,
      );
    }
  },
);
