/**
 * Issue #3909 — end-to-end behaviour of `mcmcAdvantageMode: "rankShaped"`.
 *
 * Covers the options and a run's changes. The ranking itself is tested in
 * `neat-ai/src/mutation/acceptance.rs`, and the parents that a centred rank
 * chooses in `neat-ai/src/breeding/tests.rs`.
 */

import {
  assert,
  assertEquals,
  assertNotEquals,
  assertThrows,
} from "@std/assert";
import { Creature } from "../../mod.ts";
import { meanMagnitudePenalty } from "@architecture/Score.ts";
import { createNeatConfig, usualConfig } from "@config/NeatConfig.ts";
import { Mutator } from "@neat/Mutator.ts";

// ---------------------------------------------------------------- config

Deno.test("rankShaped - config accepts the new advantage mode", () => {
  const config = createNeatConfig({
    mcmc: { enabled: true, mcmcAdvantageMode: "rankShaped" },
  });
  assertEquals(config.mcmc.mcmcAdvantageMode, "rankShaped");
});

Deno.test("rankShaped - remains opt-in", () => {
  assertEquals(usualConfig().mcmc.mcmcAdvantageMode, "absolute");
  assertEquals(createNeatConfig({}).mcmc.mcmcAdvantageMode, "absolute");
});

Deno.test("rankShaped - an unknown advantage mode still fails fast", () => {
  assertThrows(
    () =>
      createNeatConfig({
        mcmc: { mcmcAdvantageMode: "ranked" as never },
      }),
    Error,
    "mcmcAdvantageMode",
  );
});

Deno.test("rankShaped - rankShapingWindow default and validation", () => {
  assertEquals(createNeatConfig({}).mcmc.rankShapingWindow, 128);
  assertEquals(
    createNeatConfig({ mcmc: { rankShapingWindow: 32 } }).mcmc
      .rankShapingWindow,
    32,
  );
  assertThrows(
    () => createNeatConfig({ mcmc: { rankShapingWindow: 0 } }),
    Error,
    "rankShapingWindow",
  );
  assertThrows(
    () => createNeatConfig({ mcmc: { rankShapingWindow: 12.5 } }),
    Error,
    "rankShapingWindow",
  );
});

// -------------------------------------------------- acceptance behaviour

/** A small creature whose weights and biases are large enough to cost it. */
function makeMutationTarget(): Creature {
  const creature = new Creature(2, 1, { layers: [{ count: 2 }] });
  for (const synapse of creature.synapses) synapse.weight = 5;
  for (let i = creature.input; i < creature.neurons.length; i++) {
    creature.neurons[i].bias = 5;
  }
  return creature;
}

function makeRankShapedConfig(temperature: number) {
  return createNeatConfig({
    creatures: [makeMutationTarget().exportJSON()],
    mutationRate: 1.0,
    mutationAmount: 3,
    mutation: [{ name: "MOD_WEIGHT" }, { name: "MOD_BIAS" }],
    mcmc: {
      enabled: true,
      mcmcAdvantageMode: "rankShaped",
      initialTemperature: temperature,
      minTemperature: temperature,
    },
  });
}

/** Snapshot of every weight and bias, for change detection. */
function magnitudes(creature: Creature): number[] {
  const out = creature.synapses.map((s) => s.weight);
  for (let i = creature.input; i < creature.neurons.length; i++) {
    out.push(creature.neurons[i].bias);
  }
  return out;
}

/** What the weights and biases cost the creature. */
function cost(creature: Creature): number {
  return meanMagnitudePenalty(magnitudes(creature));
}

/** Eight generations of changes to one creature. */
function evolved(temperature: number): Creature {
  const creature = makeMutationTarget();
  const mutator = new Mutator(makeRankShapedConfig(temperature));
  mutator.round = { byChance: true };
  for (let generation = 0; generation < 8; generation++) {
    mutator.mutate([creature]);
    mutator.cool(5);
  }
  return creature;
}

Deno.test("rankShaped - a frozen run keeps nothing that costs more", () => {
  const before = cost(makeMutationTarget());
  const after = cost(evolved(1e-15));
  assert(after <= before, `the cost rose from ${before} to ${after}`);
});

Deno.test("rankShaped - a hot run lets the weights move", () => {
  assertNotEquals(
    magnitudes(evolved(1e6)),
    magnitudes(makeMutationTarget()),
  );
});
