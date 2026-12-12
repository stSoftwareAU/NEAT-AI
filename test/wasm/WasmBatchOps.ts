/**
 * Tests for the WASM batch topology validation.
 *
 * Issue #1960: Batch API design for amortising WASM boundary crossing.
 */

import { assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { TypedTopology } from "@architecture/TypedTopology.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { validateTopologyBatch } from "@wasm/WasmBatchOps.ts";
import { TOPOLOGY_VALID } from "@wasm/WasmTopologyOps.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Simple 2-input, 1-hidden, 1-output creature. */
function makeSimpleCreature(): Creature {
  const creature = Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-0", squash: "IDENTITY", bias: 0.5 },
      { type: "output", uuid: "output-0", squash: "TANH", bias: -0.3 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 0.7 },
      { fromUUID: "input-1", toUUID: "hidden-0", weight: -0.2 },
      { fromUUID: "hidden-0", toUUID: "output-0", weight: 1.5 },
    ],
  });
  creature.validate();
  CreatureUtil.makeUUID(creature);
  return creature;
}

/** Larger creature with multiple hidden neurons and outputs. */
function makeLargerCreature(): Creature {
  const creature = Creature.fromJSON({
    input: 3,
    output: 2,
    neurons: [
      { type: "hidden", uuid: "h-0", squash: "ReLU", bias: 0.1 },
      { type: "hidden", uuid: "h-1", squash: "LOGISTIC", bias: -0.5 },
      { type: "hidden", uuid: "h-2", squash: "TANH", bias: 0.0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0.2 },
      { type: "output", uuid: "output-1", squash: "LOGISTIC", bias: -0.1 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h-0", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "h-1", weight: -0.3 },
      { fromUUID: "input-2", toUUID: "h-2", weight: 0.8 },
      { fromUUID: "h-0", toUUID: "h-1", weight: 0.4 },
      { fromUUID: "h-0", toUUID: "output-0", weight: 1.0 },
      { fromUUID: "h-1", toUUID: "output-0", weight: -0.7 },
      { fromUUID: "h-2", toUUID: "output-1", weight: 0.9 },
    ],
  });
  creature.validate();
  CreatureUtil.makeUUID(creature);
  return creature;
}

/** Minimal creature (input directly to output). */
function makeMinimalCreature(): Creature {
  const creature = Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0.1 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 0.3 },
      { fromUUID: "input-1", toUUID: "output-0", weight: 0.4 },
    ],
  });
  creature.validate();
  CreatureUtil.makeUUID(creature);
  return creature;
}

// ===========================================================================
// 1. Batch Topology Validation
// ===========================================================================

Deno.test("validateTopologyBatch: validates multiple valid topologies", () => {
  const creatures = [
    makeSimpleCreature(),
    makeLargerCreature(),
    makeMinimalCreature(),
  ];
  const topologies = creatures.map((c) => TypedTopology.fromCreature(c));

  const results = validateTopologyBatch(topologies);

  assertEquals(results.length, 3);
  for (const result of results) {
    assertEquals(result.valid, true);
    assertEquals(result.errorCode, TOPOLOGY_VALID);
  }
});

Deno.test("validateTopologyBatch: empty array returns empty results", () => {
  const results = validateTopologyBatch([]);
  assertEquals(results.length, 0);
});

Deno.test("validateTopologyBatch: single topology works", () => {
  const creature = makeSimpleCreature();
  const topo = TypedTopology.fromCreature(creature);

  const results = validateTopologyBatch([topo]);

  assertEquals(results.length, 1);
  assertEquals(results[0].valid, true);
});

Deno.test("validateTopologyBatch: detects invalid topology in batch", () => {
  const validCreature = makeSimpleCreature();
  const validTopo = TypedTopology.fromCreature(validCreature);

  // Create an invalid topology with a backward connection
  const invalidTopo = {
    fromIndices: new Uint32Array([3, 0]),
    toIndices: new Uint32Array([1, 2]),
    biases: new Float64Array(4),
    squashTypes: new Uint8Array(4),
    weights: new Float64Array(2),
    synapseTypes: new Uint8Array(2),
    isConstant: new Uint8Array(4),
    numNeurons: 4,
    numInputs: 2,
    numOutputs: 1,
    numSynapses: 2,
  } as unknown as TypedTopology;

  const results = validateTopologyBatch([validTopo, invalidTopo]);

  assertEquals(results.length, 2);
  assertEquals(results[0].valid, true);
  assertEquals(results[1].valid, false);
});

Deno.test("validateTopologyBatch: one source feeding both IF branches is VALID (Issue #3873)", () => {
  const creature = Creature.fromJSON({
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 3,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "gate", squash: "IF", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "gate", weight: 1, type: "condition" },
      { fromUUID: "input-1", toUUID: "gate", weight: 0.5, type: "positive" },
      { fromUUID: "input-1", toUUID: "gate", weight: 0.5, type: "negative" },
      { fromUUID: "gate", toUUID: "output-0", weight: 1 },
    ],
  });
  creature.validate();
  const results = validateTopologyBatch([
    TypedTopology.fromCreature(creature),
    TypedTopology.fromCreature(makeSimpleCreature()),
  ]);
  assertEquals(results.length, 2);
  assertEquals(results[0].valid, true);
  assertEquals(results[0].errorCode, TOPOLOGY_VALID);
  assertEquals(results[1].valid, true);
});

Deno.test("validateTopologyBatch: handles four topologies", () => {
  const creatures = [
    makeSimpleCreature(),
    makeLargerCreature(),
    makeMinimalCreature(),
    makeSimpleCreature(),
  ];
  const topologies = creatures.map((c) => TypedTopology.fromCreature(c));

  const results = validateTopologyBatch(topologies);

  assertEquals(results.length, 4);
  for (const result of results) {
    assertEquals(result.valid, true);
  }
});
