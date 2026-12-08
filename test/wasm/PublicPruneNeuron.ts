/**
 * @module
 *
 * Issue #4221 — public API smoke test of the core compensated neuron-pruning
 * bridge as an external caller sees it.
 *
 * Everything under test is imported from the package root. The test never
 * initialises WASM itself: importing the root entry point must be enough.
 */

import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertStringIncludes,
} from "@std/assert";
import {
  corePruneNeuron,
  type CreatureExport,
  type PruneNeuronOutcome,
  type PruneNeuronStats,
  WasmError,
} from "../../mod.ts";

function fixture(): CreatureExport {
  return {
    input: 2,
    output: 1,
    neurons: [
      { uuid: "hidden-0", type: "hidden", squash: "IDENTITY", bias: 0.1 },
      { uuid: "hidden-1", type: "hidden", squash: "IDENTITY", bias: 0.2 },
      { uuid: "output-0", type: "output", squash: "IDENTITY", bias: 0.05 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 0.2 },
      { fromUUID: "input-1", toUUID: "hidden-1", weight: 0.3 },
      { fromUUID: "hidden-0", toUUID: "output-0", weight: 0.25 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: 0.35 },
    ],
  };
}

const MEAN: PruneNeuronStats = { meanActivation: 0.4 };

function biasOf(creature: CreatureExport, uuid: string): number {
  const neuron = creature.neurons.find((n) => n.uuid === uuid);
  assert(neuron, `${uuid} must survive`);
  return neuron.bias;
}

Deno.test("Public API corePruneNeuron: folds the measured mean into the target's bias", () => {
  const input = fixture();
  const outcome: PruneNeuronOutcome = corePruneNeuron(
    input,
    "hidden-0",
    MEAN,
  );
  assert(outcome.ok, "hidden-0 has a surviving path and must prune");

  assertAlmostEquals(biasOf(outcome.creature, "output-0"), 0.15, 1e-9);
  assertEquals(outcome.biasFolds.length, 1);
  const fold = outcome.biasFolds[0];
  assertEquals(fold.targetUUID, "output-0");
  assertAlmostEquals(fold.weightSum, 0.25, 1e-9);
  assertAlmostEquals(fold.delta, 0.1, 1e-9);
  assertEquals(fold.exact, false);
  assertEquals(outcome.uncompensated, []);
  assertEquals(outcome.removedNeuron, "hidden-0");

  assertEquals(
    outcome.creature.neurons.some((n) => n.uuid === "hidden-0"),
    false,
  );
  assertEquals(
    outcome.creature.synapses.some((s) =>
      s.fromUUID === "hidden-0" || s.toUUID === "hidden-0"
    ),
    false,
  );

  const original = new Set(
    fixture().synapses.map((s) => `${s.fromUUID}->${s.toUUID}`),
  );
  for (const s of outcome.creature.synapses) {
    assert(s.weight !== 0, "no synapse may be left at exactly zero weight");
    assert(
      original.has(`${s.fromUUID}->${s.toUUID}`),
      `no fabricated edge ${s.fromUUID}->${s.toUUID}`,
    );
  }

  assertEquals(input, fixture(), "the input export must not be mutated");
});

Deno.test("Public API corePruneNeuron: cascades away survivors left with no path", () => {
  const input = fixture();
  input.neurons.push({
    uuid: "hidden-2",
    type: "hidden",
    squash: "IDENTITY",
    bias: 0.3,
  });
  input.synapses.push(
    { fromUUID: "input-0", toUUID: "hidden-2", weight: 0.4 },
    { fromUUID: "hidden-2", toUUID: "hidden-0", weight: 0.5 },
  );

  const outcome = corePruneNeuron(input, "hidden-0", MEAN);
  assert(outcome.ok);
  assertEquals(
    outcome.creature.neurons.some((n) => n.uuid === "hidden-2"),
    false,
  );
  assert(outcome.cascadeNeurons.includes("hidden-2"));
  assertEquals(
    outcome.creature.synapses.some((s) =>
      s.fromUUID === "hidden-2" || s.toUUID === "hidden-2"
    ),
    false,
  );
});

Deno.test("Public API corePruneNeuron: refuses to remove an input or output", () => {
  for (const uuid of ["input-0", "output-0"]) {
    const outcome = corePruneNeuron(fixture(), uuid, MEAN);
    assertEquals(outcome.ok, false);
    assert(!outcome.ok);
    assertEquals(outcome.reason, "PROTECTED_NEURON");
    assert(typeof outcome.message === "string" && outcome.message.length > 0);
    assertEquals("creature" in outcome, false);
    if (uuid === "input-0") assertStringIncludes(outcome.message, "input-0");
  }

  const control = corePruneNeuron(fixture(), "hidden-0", MEAN);
  assert(control.ok, "a hidden neuron must still prune");
});

Deno.test("Public API corePruneNeuron: reports a target it could not compensate without statistics", () => {
  const outcome = corePruneNeuron(fixture(), "hidden-0");
  assert(outcome.ok);
  assertEquals(outcome.biasFolds, []);
  assertEquals(outcome.uncompensated, [{
    targetUUID: "output-0",
    type: "standard",
    weightSum: 0.25,
    squash: "IDENTITY",
    reason: "NO_STATISTICS",
  }]);
  assertAlmostEquals(biasOf(outcome.creature, "output-0"), 0.05, 1e-9);
});

Deno.test("Public API corePruneNeuron: reports an aggregate target as uncompensated even with a mean", () => {
  const input = fixture();
  input.neurons[2].squash = "MAXIMUM";
  const outcome = corePruneNeuron(input, "hidden-0", MEAN);
  assert(outcome.ok);
  assertEquals(outcome.biasFolds, []);
  assertEquals(outcome.uncompensated, [{
    targetUUID: "output-0",
    type: "standard",
    weightSum: 0.25,
    squash: "MAXIMUM",
    reason: "AGGREGATE_TARGET",
  }]);
});

Deno.test("Public API corePruneNeuron: preserves tags and frozen flags on survivors", () => {
  const input = fixture();
  input.tags = [{ name: "approach", value: "intelligent-design" }];
  input.neurons[1].tags = [{ name: "role", value: "survivor" }];
  input.neurons[1].frozen = true;
  input.synapses[3].tags = [{ name: "origin", value: "seed" }];
  input.synapses[3].frozen = true;

  const outcome = corePruneNeuron(input, "hidden-0", MEAN);
  assert(outcome.ok);
  assertEquals(outcome.creature.tags, [
    { name: "approach", value: "intelligent-design" },
  ]);
  const survivor = outcome.creature.neurons.find((n) => n.uuid === "hidden-1");
  assert(survivor);
  assertEquals(survivor.tags, [{ name: "role", value: "survivor" }]);
  assertEquals(survivor.frozen, true);
  const synapse = outcome.creature.synapses.find((s) =>
    s.fromUUID === "hidden-1" && s.toUUID === "output-0"
  );
  assert(synapse);
  assertEquals(synapse.tags, [{ name: "origin", value: "seed" }]);
  assertEquals(synapse.frozen, true);
});

Deno.test("Public API corePruneNeuron: fails loud through the exported WasmError", () => {
  let thrown: unknown;
  try {
    corePruneNeuron(fixture(), "hidden-0", { meanActivation: Number.NaN });
  } catch (error) {
    thrown = error;
  }
  assert(thrown instanceof WasmError, "must throw the exported WasmError");
  assertEquals(thrown.reason, "INVALID_REQUEST");
  assertStringIncludes(thrown.message, "meanActivation");
});
