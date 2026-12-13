/**
 * Tests for removeSyntheticSynapses()
 *
 * Issue #1922 - Verifies that near-zero weight synthetic synapses are pruned
 * after training (via compact), meaningful-weight synapses are retained, and
 * orphaned neurons are properly handled by the standard compact function.
 */

import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertNotEquals,
} from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { generateSyntheticSynapses } from "@propagate/SyntheticSynapses.ts";
import { removeSyntheticSynapses } from "@propagate/RemoveSyntheticSynapses.ts";

Deno.test("removeSyntheticSynapses - removes all near-zero synthetic synapses", () => {
  // 2 inputs, 2 hidden, 1 output — sparse initial wiring
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "h2", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 1 },
      { fromUUID: "input-1", toUUID: "h2", weight: 1 },
      { fromUUID: "h1", toUUID: "output-0", weight: 1 },
      { fromUUID: "h2", toUUID: "output-0", weight: 1 },
    ],
  };
  const creature = Creature.fromJSON(json);
  const originalSynapseCount = creature.synapses.length;

  // Generate synthetic synapses (zero-weight)
  const { syntheticKeys } = generateSyntheticSynapses(creature);
  assertNotEquals(
    syntheticKeys.size,
    0,
    "Should have added synthetic synapses",
  );

  // All synthetic synapses remain at zero weight (simulate no training effect)
  const result = removeSyntheticSynapses(creature, syntheticKeys);

  // All synthetic synapses should be zeroed and removed by compact.
  assertEquals(result.removed, syntheticKeys.size);
  assert(
    creature.synapses.length <= originalSynapseCount,
    "compaction must not add synapses while removing the synthetic ones",
  );
  for (const synapse of creature.exportJSON().synapses) {
    assert(
      synapse.weight !== 0,
      `compaction left a zero-weight synapse: ` +
        `${synapse.fromUUID} -> ${synapse.toUUID}`,
    );
  }
  creature.validate();
});

Deno.test("removeSyntheticSynapses - retains trained synthetic synapses", () => {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "h2", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 1 },
      { fromUUID: "input-1", toUUID: "h2", weight: 1 },
      { fromUUID: "h1", toUUID: "output-0", weight: 1 },
      { fromUUID: "h2", toUUID: "output-0", weight: 1 },
    ],
  };
  const creature = Creature.fromJSON(json);

  const { syntheticKeys } = generateSyntheticSynapses(creature);
  assertNotEquals(syntheticKeys.size, 0);

  // Simulate training: set one synthetic synapse to a meaningful weight
  const firstKey = [...syntheticKeys][0];
  const [fromStr, toStr] = firstKey.split("-");
  const synapse = creature.getSynapse(parseInt(fromStr), parseInt(toStr));
  assertNotEquals(synapse, null);
  synapse!.weight = 0.5; // Trained to meaningful value

  const result = removeSyntheticSynapses(creature, syntheticKeys);

  // One synapse retained, rest zeroed and removed by compact
  assertEquals(result.removed, syntheticKeys.size - 1);

  // The trained synapse should still exist
  const retained = creature.getSynapse(parseInt(fromStr), parseInt(toStr));
  assertNotEquals(
    retained,
    null,
    "Trained synthetic synapse should be retained",
  );
  assertEquals(retained!.weight, 0.5);
});

Deno.test("removeSyntheticSynapses - compact preserves an orphaned hidden neuron's constant contribution", () => {
  // h2 has only one inward connection which is synthetic.
  // After removal, h2 has no inward connections but has outward → compact
  // folds its constant contribution into the target rather than dropping it.
  const json: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "h2", squash: "IDENTITY", bias: 0.5 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 1 },
      { fromUUID: "h1", toUUID: "output-0", weight: 1 },
      { fromUUID: "h2", toUUID: "output-0", weight: 1 },
    ],
  };
  const creature = Creature.fromJSON(json);

  // Manually add a synthetic synapse from input-0 to h2
  const h2Idx = creature.neurons.findIndex((n) => n.uuid === "h2");
  creature.connect(0, h2Idx, 0); // zero-weight synthetic
  const syntheticKeys = new Set<string>([`0-${h2Idx}`]);

  const probes = [0, 0.5, -0.3];
  const expected = probes.map((input) =>
    creature.activate(new Float32Array([input]), false)
  );

  const result = removeSyntheticSynapses(creature, syntheticKeys);

  assertEquals(result.removed, 1);

  // The orphaned hidden's constant 0.5 must survive in the output, however
  // core chooses to represent it.
  probes.forEach((input, i) => {
    const actual = creature.activate(new Float32Array([input]), false);
    assertAlmostEquals(
      actual[0],
      expected[i][0],
      1e-12,
      `output for input ${input} must be preserved`,
    );
  });
  creature.validate();
});

Deno.test("removeSyntheticSynapses - compact handles orphaned neuron removal (no outward connections)", () => {
  // h2 has one inward (synthetic) and no outward connections.
  // After removal, h2 becomes fully orphaned → compact removes it entirely.
  const json: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "h2", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 1 },
      { fromUUID: "h1", toUUID: "output-0", weight: 1 },
    ],
  };
  const creature = Creature.fromJSON(json);
  const neuronCountBefore = creature.neurons.length;

  // Add synthetic synapse to h2 (which has no outward connections)
  const h2Idx = creature.neurons.findIndex((n) => n.id === 1003274);
  creature.connect(0, h2Idx, 0);
  const syntheticKeys = new Set<string>([`0-${h2Idx}`]);

  removeSyntheticSynapses(creature, syntheticKeys);

  // h2 should be completely removed by compact
  assertEquals(
    creature.neurons.some((n) => n.id === 1003274),
    false,
    "h2 should not exist any more",
  );
  // Neuron count may differ from before due to compact also removing the
  // orphaned h2 neuron.
  assertEquals(
    creature.neurons.length <= neuronCountBefore,
    true,
    "Orphaned neuron should be removed by compact",
  );
});

Deno.test("removeSyntheticSynapses - cascade removal via compact", () => {
  // h1 → h2 → output. h1 has only a synthetic inward connection.
  // Removing it orphans h1, which compact handles (cascade).
  const json: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "h2", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "h1", toUUID: "h2", weight: 1 },
      { fromUUID: "h2", toUUID: "output-0", weight: 1 },
      // Direct input to output so output keeps a connection
      { fromUUID: "input-0", toUUID: "output-0", weight: 0.5 },
    ],
  };
  const creature = Creature.fromJSON(json);

  // Add synthetic synapse: input-0 → h1
  const h1Idx = creature.neurons.findIndex((n) => n.id === 1003273);
  creature.connect(0, h1Idx, 0);
  const syntheticKeys = new Set<string>([`0-${h1Idx}`]);

  const result = removeSyntheticSynapses(creature, syntheticKeys);

  assertEquals(result.removed, 1);
  // Compact should handle cascade orphan cleanup (h1 orphaned → h2 may
  // also become orphaned or converted to constant).
  creature.validate();
});

Deno.test("removeSyntheticSynapses - a zeroed probe is removed while a real inbound keeps the output connected", () => {
  // input-0 is the output's real inbound; input-1 is a temporary synthetic
  // probe that training left at zero. The zeroed probe goes and the output
  // keeps its real connection.
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "output-0", weight: 0 },
    ],
  };
  const creature = Creature.fromJSON(json);

  const outputIdx = creature.neurons.findIndex((n) => n.type === "output");
  const syntheticKeys = new Set<string>([`1-${outputIdx}`]);

  const result = removeSyntheticSynapses(creature, syntheticKeys);

  assertEquals(result.removed, 1);
  assertEquals(creature.synapses.length, 1);
  assertEquals(creature.synapses[0].weight, 0.5);
});

Deno.test("removeSyntheticSynapses - core noOp finalisation removes a zeroed probe that is an output's only inbound (Issue #4268)", () => {
  // The probe is the output's last inbound, so core's safe compaction answers
  // noOp and its guard would keep the zero edge. The probe mark lets the
  // exact-zero finalisation remove it: the caller declared the edge temporary.
  const json: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 0 },
    ],
  };
  const creature = Creature.fromJSON(json);

  const outputIdx = creature.neurons.findIndex((n) => n.type === "output");
  const syntheticKeys = new Set<string>([`0-${outputIdx}`]);

  const result = removeSyntheticSynapses(creature, syntheticKeys);

  assertEquals(result.removed, 1);
  assertEquals(
    creature.synapses.length,
    0,
    "the zeroed probe does not persist",
  );
});

Deno.test("removeSyntheticSynapses - typed synapses are never removed", () => {
  // IF neuron with typed synapses marked as synthetic should be preserved
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h-if", squash: "IF", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      {
        fromUUID: "input-0",
        toUUID: "h-if",
        weight: 0,
        type: "condition",
      },
      {
        fromUUID: "input-0",
        toUUID: "h-if",
        weight: 0,
        type: "positive",
      },
      {
        fromUUID: "input-1",
        toUUID: "h-if",
        weight: 0,
        type: "negative",
      },
      { fromUUID: "h-if", toUUID: "output-0", weight: 1 },
    ],
  };
  const creature = Creature.fromJSON(json);

  // Mark all connections as synthetic (even typed ones)
  const syntheticKeys = new Set<string>();
  for (const s of creature.synapses) {
    syntheticKeys.add(`${s.from}-${s.to}`);
  }

  const result = removeSyntheticSynapses(creature, syntheticKeys);

  // Typed synapses should NOT be zeroed even though they have zero weight
  // The h-if→output-0 has weight=1 so it's also retained
  assertEquals(result.removed, 0);
});

Deno.test("removeSyntheticSynapses - empty synthetic keys returns zero changes", () => {
  const json: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 1 },
    ],
  };
  const creature = Creature.fromJSON(json);

  const result = removeSyntheticSynapses(creature, new Set());

  assertEquals(result.removed, 0);
});

Deno.test("removeSyntheticSynapses - custom threshold controls near-zero detection", () => {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 1 },
      { fromUUID: "h1", toUUID: "output-0", weight: 1 },
    ],
  };
  const creature = Creature.fromJSON(json);

  // Add a synthetic synapse with small but non-trivial weight
  const h1Idx = creature.neurons.findIndex((n) => n.id === 1003273);
  creature.connect(1, h1Idx, 0.01); // weight = 0.01
  const syntheticKeys = new Set<string>([`1-${h1Idx}`]);

  // Default threshold (plankConstant = 1e-7) should NOT remove it
  const result1 = removeSyntheticSynapses(creature, syntheticKeys);
  assertEquals(
    result1.removed,
    0,
    "Default threshold should retain 0.01 weight",
  );

  // Custom large threshold should remove it
  const result2 = removeSyntheticSynapses(creature, syntheticKeys, 0.05);
  assertEquals(result2.removed, 1, "Threshold 0.05 should remove 0.01 weight");
});

Deno.test("removeSyntheticSynapses - creature remains valid after removal", () => {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "h2", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 1 },
      { fromUUID: "input-1", toUUID: "h2", weight: 1 },
      { fromUUID: "h1", toUUID: "output-0", weight: 1 },
      { fromUUID: "h2", toUUID: "output-0", weight: 1 },
    ],
  };
  const creature = Creature.fromJSON(json);

  const { syntheticKeys } = generateSyntheticSynapses(creature);
  removeSyntheticSynapses(creature, syntheticKeys);

  // Creature should still be structurally valid
  creature.validate();
});
