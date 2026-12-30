/**
 * Tests for checkpoint export/import and transfer learning functionality.
 *
 * Issue #1861: Verifies:
 * - Creature checkpoint export with metadata
 * - Checkpoint import to seed a new population
 * - UUID mapping for different input/output configurations
 * - Weight freezing for imported creatures
 * - Round-trip serialisation of frozen flags
 */

import { assert, assertEquals, assertExists, assertThrows } from "@std/assert";
import { Creature } from "@creature";
import { TopologyError } from "@errors/TopologyError.ts";
import type { CheckpointInterface } from "@transfer/CheckpointInterface.ts";
import { neuronUuid } from "@neuron/NeuronSerialization.ts";
import { exportCheckpoint, importCheckpoint } from "@transfer/Checkpoint.ts";
import { initWasmForTests } from "../_initWasm.ts";
import { train } from "../TrainTestOnlyUtil.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

Deno.test("exportCheckpoint - produces valid checkpoint with metadata", async () => {
  await initWasmForTests();
  const creature = new Creature(3, 2, {
    layers: [{ count: 4, squash: "TANH" }],
  });
  creature.score = -0.05;

  const checkpoint = exportCheckpoint(creature, {
    sourceTask: "XOR classification",
    description: "A creature trained on XOR",
    generations: 100,
  });

  assertEquals(checkpoint.version, "2.0.0");
  assertEquals(checkpoint.metadata.sourceTask, "XOR classification");
  assertEquals(checkpoint.metadata.description, "A creature trained on XOR");
  assertEquals(checkpoint.metadata.generations, 100);
  assertEquals(checkpoint.metadata.score, -0.05);
  assertEquals(checkpoint.metadata.sourceInputCount, 3);
  assertEquals(checkpoint.metadata.sourceOutputCount, 2);
  assertEquals(checkpoint.metadata.sourceInputIds.length, 3);
  assertEquals(checkpoint.metadata.sourceOutputIds.length, 2);
  assertExists(checkpoint.metadata.createdAt);
  assert(checkpoint.creature.neurons.length > 0, "Should have neurons");
  assert(checkpoint.creature.synapses.length > 0, "Should have synapses");
});

Deno.test("importCheckpoint - same task shape creates identical topology", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 3, squash: "TANH" }],
  });

  const checkpoint = exportCheckpoint(creature);
  const imported = importCheckpoint(checkpoint);

  assertEquals(imported.input, 2);
  assertEquals(imported.output, 1);
  assertEquals(
    imported.neurons.length,
    creature.neurons.length,
    "Should have same neuron count",
  );
  assertEquals(
    imported.synapses.length,
    creature.synapses.length,
    "Should have same synapse count",
  );

  // Weights should be preserved
  for (let i = 0; i < imported.synapses.length; i++) {
    assertEquals(
      imported.synapses[i].weight,
      creature.synapses[i].weight,
      `Synapse ${i} weight should be preserved`,
    );
  }
});

Deno.test("importCheckpoint - different input count remaps correctly", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });

  const checkpoint = exportCheckpoint(creature);

  // Import for a task with 3 inputs instead of 2
  const imported = importCheckpoint(checkpoint, {
    targetInputCount: 3,
  });

  assertEquals(imported.input, 3);
  assertEquals(imported.output, 1);
  // Hidden neurons should be preserved
  let hiddenCount = 0;
  for (const n of imported.neurons) {
    if (n.type === "hidden") hiddenCount++;
  }
  assertEquals(hiddenCount, 2, "Hidden neurons should be preserved");
});

Deno.test("importCheckpoint - different output count remaps correctly", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });

  const checkpoint = exportCheckpoint(creature);

  // Import for a task with 3 outputs instead of 1
  const imported = importCheckpoint(checkpoint, {
    targetOutputCount: 3,
  });

  assertEquals(imported.input, 2);
  assertEquals(imported.output, 3);
});

Deno.test("importCheckpoint - UUID mapping between tasks", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });

  const checkpoint = exportCheckpoint(creature);

  // Use explicit UUID mapping (numeric IDs: input-0 -> 0, input-1 -> 1)
  const inputMapping = new Map<number, number>();
  inputMapping.set(0, 0);
  inputMapping.set(1, 1);

  const imported = importCheckpoint(checkpoint, {
    inputIdMapping: inputMapping,
  });

  assertEquals(imported.input, 2);
  assertEquals(imported.output, 1);
});

Deno.test("importCheckpoint - freezeHidden freezes hidden neurons and synapses", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 3, squash: "TANH" }],
  });

  const checkpoint = exportCheckpoint(creature);
  const imported = importCheckpoint(checkpoint, {
    freezeHidden: true,
  });

  // Check hidden neurons are frozen
  for (const neuron of imported.neurons) {
    if (neuron.type === "hidden") {
      assertEquals(neuron.frozen, true, "Hidden neurons should be frozen");
    } else {
      assertEquals(
        neuron.frozen,
        undefined,
        `${neuron.type} neurons should not be frozen`,
      );
    }
  }

  // Check synapses between hidden neurons are frozen
  for (const synapse of imported.synapses) {
    const fromType = imported.neurons[synapse.from].type;
    const toType = imported.neurons[synapse.to].type;
    if (fromType === "hidden" && toType === "hidden") {
      assertEquals(
        synapse.frozen,
        true,
        "Synapses between hidden neurons should be frozen",
      );
    }
  }
});

Deno.test("checkpoint export includes frozen neuron/synapse keys", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });

  const hiddenIds: number[] = [];
  for (const n of creature.neurons) {
    if (n.type === "hidden") {
      hiddenIds.push(n.id);
    }
  }

  const checkpoint = exportCheckpoint(creature, {
    frozenNeuronIds: hiddenIds,
    frozenSynapseKeys: [
      `${creature.neurons[creature.synapses[0].from].id}->${
        creature.neurons[creature.synapses[0].to].id
      }`,
    ],
  });

  assertExists(checkpoint.frozenNeuronUuids);
  assertEquals(checkpoint.frozenNeuronUuids!.length, hiddenIds.length);
  assertExists(checkpoint.frozenSynapseKeys);
  assertEquals(checkpoint.frozenSynapseKeys!.length, 1);
});

Deno.test("round-trip - frozen flags survive export/import", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });

  // Freeze some neurons and synapses
  for (const n of creature.neurons) {
    if (n.type === "hidden") {
      creature.setNeuronFrozen(n.index, true);
    }
  }
  if (creature.synapses.length > 0) {
    creature.synapses[0].frozen = true;
  }

  // Export and re-import
  const json = creature.exportJSON();
  const reimported = Creature.fromJSON(json, true);

  // Check frozen flags preserved
  for (const n of reimported.neurons) {
    if (n.type === "hidden") {
      assertEquals(n.frozen, true, "Frozen flag should survive round-trip");
    }
  }
  if (reimported.synapses.length > 0) {
    assertEquals(
      reimported.synapses[0].frozen,
      true,
      "Synapse frozen flag should survive round-trip",
    );
  }
});

Deno.test("shallowClone preserves frozen flags", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });

  // Freeze a hidden neuron and a synapse
  for (const n of creature.neurons) {
    if (n.type === "hidden") {
      creature.setNeuronFrozen(n.index, true);
      break;
    }
  }
  creature.synapses[0].frozen = true;

  const clone = creature.shallowClone();

  // Find frozen neuron in clone
  let foundFrozenNeuron = false;
  for (const n of clone.neurons) {
    if (n.frozen) {
      foundFrozenNeuron = true;
      break;
    }
  }
  assert(foundFrozenNeuron, "Clone should have frozen neuron");
  assertEquals(
    clone.synapses[0].frozen,
    true,
    "Clone should have frozen synapse",
  );
});

Deno.test("freezeHiddenLayers - freezes all hidden neurons and inter-hidden synapses", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 3, squash: "TANH" }],
  });

  creature.freezeHiddenLayers();

  for (const n of creature.neurons) {
    if (n.type === "hidden") {
      assertEquals(n.frozen, true, "Hidden neuron should be frozen");
    } else {
      assertEquals(
        n.frozen,
        undefined,
        `${n.type} neuron should not be frozen`,
      );
    }
  }
});

Deno.test("unfreezeAll - removes all freeze flags", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });

  // Freeze everything
  creature.freezeHiddenLayers();
  for (const s of creature.synapses) {
    s.frozen = true;
  }

  // Unfreeze
  creature.unfreezeAll();

  for (const n of creature.neurons) {
    assertEquals(n.frozen, undefined, "All neurons should be unfrozen");
  }
  for (const s of creature.synapses) {
    assertEquals(s.frozen, undefined, "All synapses should be unfrozen");
  }
});

type Sample = { input: Float32Array; output: Float32Array };

/** Trains a creature in place with the Rust trainer. */
function trainOn(creature: Creature, data: Sample[], iterations = 10): void {
  creature.forwardOnly = true;
  train(creature, data, { iterations, targetError: 0, trainer: "ordinary" });
}

const ONE_SAMPLE: Sample[] = [
  { input: new Float32Array([0.5, 0.5]), output: new Float32Array([1.0]) },
];

/**
 * Gives the creature a fixed start the trainer must move: a random output
 * squash such as ReLU can sit at zero with no gradient, so nothing trains
 * (Issue #4328). Zero biases, every weight 0.5 and an IDENTITY output give
 * hidden activations of tanh(0.5) and an output near 0.46 against a target of
 * 1. The hidden→output weight must be large enough that the trainer moves an
 * unfrozen hidden bias; at 0.1 it moves none, frozen or not, so the frozen-bias
 * check could not fail.
 */
function pinTrainableStart(creature: Creature): void {
  for (const n of creature.neurons) {
    if (n.type === "input") continue;
    n.bias = 0;
    if (n.type === "output") n.setSquash("IDENTITY");
  }
  for (const s of creature.synapses) s.weight = 0.5;
  delete creature.uuid;
  assertEquals(
    creature.neurons[creature.neurons.length - 1].squash,
    "IDENTITY",
    "the output squash is pinned",
  );
}

/**
 * The Rust trainer keeps frozen parts bit-identical and keeps their marks
 * (Issue #4240, NEAT-AI-Backpropagation #241), while the rest still trains.
 */
function assertTrainingKeepsFrozen(creature: Creature): void {
  const before = creature.exportJSON();
  trainOn(creature, ONE_SAMPLE);
  const after = creature.exportJSON();

  let frozenParts = 0;
  let trainedParts = 0;
  before.neurons.forEach((n, i) => {
    if (n.frozen) {
      frozenParts++;
      assertEquals(after.neurons[i].bias, n.bias, `${n.uuid} bias moved`);
      assertEquals(after.neurons[i].frozen, true, `${n.uuid} lost its mark`);
    } else if (after.neurons[i].bias !== n.bias) {
      trainedParts++;
    }
  });
  before.synapses.forEach((s, i) => {
    if (s.frozen) {
      frozenParts++;
      assertEquals(after.synapses[i].weight, s.weight, "frozen weight moved");
      assertEquals(after.synapses[i].frozen, true, "synapse lost its mark");
    } else if (after.synapses[i].weight !== s.weight) {
      trainedParts++;
    }
  });
  assert(frozenParts > 0, "the creature has frozen parts");
  assert(trainedParts > 0, "the unfrozen parts trained");
}

Deno.test("training keeps frozen synapses' weights and marks", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });
  pinTrainableStart(creature);
  creature.forwardOnly = true;
  for (const s of creature.synapses) {
    if (s.to === creature.neurons.length - 1) continue; // output side trains
    s.frozen = true;
  }

  assertTrainingKeepsFrozen(creature);
});

Deno.test("training keeps frozen neurons' biases and marks", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });
  pinTrainableStart(creature);
  creature.forwardOnly = true;
  for (const n of creature.neurons) {
    if (n.type === "hidden") {
      creature.setNeuronFrozen(n.index, true);
    }
  }

  assertTrainingKeepsFrozen(creature);
});

Deno.test("transfer learning - train on task A, fine-tune on task B", async () => {
  await initWasmForTests();

  // Task A: AND gate (2 inputs, 1 output)
  const creatureA = new Creature(2, 1, {
    layers: [{ count: 3, squash: "TANH" }],
  });
  trainOn(creatureA, [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([0, 1]), output: new Float32Array([0]) },
    { input: new Float32Array([1, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
  ]);

  // Export checkpoint from task A
  const checkpoint = exportCheckpoint(creatureA, {
    sourceTask: "AND gate",
    generations: 1,
  });

  // Import for task B (same shape - OR gate)
  const creatureB = importCheckpoint(checkpoint, {
    freezeHidden: true,
  });

  assertEquals(creatureB.input, 2);
  assertEquals(creatureB.output, 1);

  // Hidden neurons should be frozen from task A
  let frozenHiddenCount = 0;
  for (const n of creatureB.neurons) {
    if (n.type === "hidden" && n.frozen) frozenHiddenCount++;
  }
  assert(frozenHiddenCount > 0, "Should have frozen hidden neurons");

  // Task B: OR gate, fine-tuned with the task A hidden layer kept frozen.
  const frozenBefore = creatureB.exportJSON().neurons.filter((n) => n.frozen);
  trainOn(creatureB, [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([0, 1]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 0]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
  ]);

  // Verify the creature is still valid after fine-tuning
  creatureB.validate();
  const after = creatureB.exportJSON().neurons;
  for (const n of frozenBefore) {
    const kept = after.find((m) => m.uuid === n.uuid);
    assertEquals(kept?.bias, n.bias, `${n.uuid} bias moved`);
    assertEquals(kept?.frozen, true, `${n.uuid} lost its mark`);
  }
});

Deno.test("importCheckpoint - explicit UUID mapping works", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });

  const checkpoint = exportCheckpoint(creature);

  // Map source inputs to different target input positions (numeric IDs)
  const inputMapping = new Map<number, number>();
  inputMapping.set(0, 1); // swap input-0 to position 1
  inputMapping.set(1, 0); // swap input-1 to position 0

  const imported = importCheckpoint(checkpoint, {
    inputIdMapping: inputMapping,
  });

  assertEquals(imported.input, 2);
  assertEquals(imported.output, 1);
  // The creature should be valid even with swapped inputs
  imported.validate();
});

Deno.test("checkpoint metadata - timestamps are valid ISO strings", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1);
  const checkpoint = exportCheckpoint(creature);

  const date = new Date(checkpoint.metadata.createdAt);
  assert(!isNaN(date.getTime()), "createdAt should be a valid ISO date");
});

// Issue #2815: createdAt must be a wall-clock ISO-8601 instant
// parseable by Temporal.Instant.from, not just a Date-parseable string.
Deno.test(
  "Issue #2815: checkpoint createdAt is a Temporal.Instant-parseable ISO-8601 string",
  async () => {
    await initWasmForTests();
    const before = Temporal.Now.instant();
    const creature = new Creature(2, 1);
    const checkpoint = exportCheckpoint(creature);
    const after = Temporal.Now.instant();

    assertEquals(
      typeof checkpoint.metadata.createdAt,
      "string",
      "createdAt should be a string",
    );

    // Round-trip through Temporal.Instant.from — this throws on a malformed
    // value, which is exactly what we want the regression test to catch.
    const instant = Temporal.Instant.from(checkpoint.metadata.createdAt);

    assert(
      Temporal.Instant.compare(instant, before) >= 0,
      `createdAt ${checkpoint.metadata.createdAt} should be >= ${before.toString()}`,
    );
    assert(
      Temporal.Instant.compare(instant, after) <= 0,
      `createdAt ${checkpoint.metadata.createdAt} should be <= ${after.toString()}`,
    );
  },
);

Deno.test("importCheckpoint - no options returns identical creature", async () => {
  await initWasmForTests();
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });

  const checkpoint = exportCheckpoint(creature);
  const imported = importCheckpoint(checkpoint);

  assertEquals(imported.input, creature.input);
  assertEquals(imported.output, creature.output);
  assertEquals(imported.neurons.length, creature.neurons.length);
  assertEquals(imported.synapses.length, creature.synapses.length);
});

Deno.test("checkpoint runtime freeze targets survive JSON round-trip", async () => {
  await initWasmForTests();
  const source = new Creature(2, 1, {
    layers: [{ count: 2, squash: "TANH" }],
  });
  const hidden = source.neurons.filter((n) => n.type === "hidden");
  const edge = source.synapses.find((s) => s.from === hidden[1].index)!;
  const checkpoint = JSON.parse(JSON.stringify(exportCheckpoint(source, {
    frozenNeuronIds: [hidden[0].id],
    frozenSynapseKeys: [
      `${source.neurons[edge.from].id}->${source.neurons[edge.to].id}:`,
    ],
  })));
  for (const targetInputCount of [2, 3]) {
    const imported = importCheckpoint(checkpoint, { targetInputCount });
    for (const n of imported.neurons) {
      assertEquals(n.frozen === true, n.uuid === hidden[0].uuid);
    }
    for (const s of imported.synapses) {
      assertEquals(
        s.frozen === true,
        imported.neurons[s.from].uuid === source.neurons[edge.from].uuid &&
          neuronUuid(imported.neurons[s.to]) ===
            neuronUuid(source.neurons[edge.to]),
      );
    }
  }
});

Deno.test("checkpoint rejects malformed and unmatched freeze targets", () => {
  const source = new Creature(2, 1, { layers: [{ count: 2, squash: "TANH" }] });
  const hidden = source.neurons.find((n) => n.type === "hidden")!;
  const edge = source.synapses[0];
  const key = `${source.neurons[edge.from].id}->${source.neurons[edge.to].id}`;
  for (
    const options of [
      { frozenNeuronIds: [999] },
      { frozenNeuronIds: [NaN] },
      { frozenNeuronIds: [String(hidden.id)] },
      { frozenNeuronIds: null },
      { frozenSynapseKeys: ["broken"] },
      { frozenSynapseKeys: ["0->1"] },
      { frozenSynapseKeys: [`${key}:positive`] },
      { frozenSynapseKeys: [123] },
    ]
  ) {
    const error = assertThrows(
      () => exportCheckpoint(source, options as never),
      TopologyError,
    );
    assertEquals(error.reason, "INVALID_STATE");
  }
  assertEquals(
    importCheckpoint(
      exportCheckpoint(source, {
        frozenNeuronIds: [hidden.id],
        frozenSynapseKeys: [key],
      }),
    ).neurons[hidden.index].frozen,
    true,
  );
  const valid = exportCheckpoint(source);
  for (
    const changes of [
      { frozenNeuronUuids: ["missing"] },
      { frozenNeuronUuids: [123] },
      { frozenSynapseKeys: ["input-0->input-1"] },
      { frozenSynapseKeys: null },
      { frozenSynapseKeys: ["bad"] },
      { version: "9.0.0" },
      { frozenNeuronIds: [hidden.id] },
    ]
  ) {
    for (const targetInputCount of [2, 3]) {
      const error = assertThrows(
        () =>
          importCheckpoint({ ...valid, ...changes } as CheckpointInterface, {
            targetInputCount,
          }),
        TopologyError,
      );
      assertEquals(error.reason, "INVALID_STATE");
    }
  }
  assertEquals(importCheckpoint(valid).synapses.length, source.synapses.length);
});

Deno.test("checkpoint legacy freeze recovery requires original unambiguous aliases", () => {
  const source = new Creature(2, 1, { layers: [{ count: 2, squash: "TANH" }] });
  const hidden = source.neurons.filter((n) => n.type === "hidden");
  const base = exportCheckpoint(source);
  for (const mode of ["missing", "ambiguous", "recoverable"] as const) {
    const checkpoint: CheckpointInterface = {
      ...structuredClone(base),
      version: "1.0.0",
      frozenNeuronUuids: undefined,
      frozenNeuronIds: [1234567],
    };
    if (mode !== "missing") {
      Object.assign(checkpoint.creature.neurons[0], { id: 1234567 });
    }
    if (mode === "ambiguous") {
      Object.assign(checkpoint.creature.neurons[1], { id: 1234567 });
    }
    if (mode === "recoverable") {
      for (let i = 0; i < 2; i++) {
        const loaded = importCheckpoint(checkpoint);
        assertEquals(
          loaded.neurons.find((n) => n.uuid === hidden[0].uuid)!.frozen,
          true,
        );
        assertEquals(
          loaded.neurons.find((n) => n.uuid === hidden[1].uuid)!.frozen,
          undefined,
        );
      }
    } else {
      const error = assertThrows(
        () => importCheckpoint(checkpoint),
        TopologyError,
        "re-export",
      );
      assertEquals(error.reason, "INVALID_STATE");
    }
  }
  const empty: CheckpointInterface = {
    ...base,
    version: "1.0.0",
    frozenNeuronUuids: undefined,
    frozenNeuronIds: [],
    frozenSynapseKeys: [],
  };
  assertEquals(importCheckpoint(empty).neurons.some((n) => n.frozen), false);
});

Deno.test("checkpoint remaps frozen input and output targets with their connections", () => {
  for (const inputCount of [1, 2]) {
    const source = new Creature(inputCount, 2);
    const outputs = source.neurons.filter((n) => n.type === "output");
    outputs[0].bias = 10;
    outputs[0].setSquash("TANH");
    outputs[1].bias = 20;
    outputs[1].setSquash("LOGISTIC");
    for (const s of source.synapses) {
      s.weight = 100 * (s.from + 1) + (s.to - inputCount + 1);
    }
    const checkpoint = exportCheckpoint(source, {
      frozenNeuronIds: [0, -1],
      frozenSynapseKeys: ["0->-1:"],
    });
    const mappedInput = inputCount === 2 ? 1 : 0;
    const loaded = importCheckpoint(JSON.parse(JSON.stringify(checkpoint)), {
      inputIdMapping: inputCount === 2 ? new Map([[0, 1], [1, 0]]) : undefined,
      outputIdMapping: new Map([[-1, -2], [-2, -1]]),
    });
    assertEquals(
      loaded.neurons.filter((n) => n.frozen).map((n) => n.id).sort(),
      [-2, mappedInput],
    );
    for (const n of outputs) {
      const targetId = n.id === -1 ? -2 : -1;
      const imported = loaded.neurons.find((n) => n.id === targetId)!;
      assertEquals(imported.bias, n.bias);
      assertEquals(imported.squash, n.squash);
      assertEquals(imported.frozen === true, n.id === -1);
    }
    for (const edge of source.synapses) {
      const fromId = inputCount === 2 ? 1 - edge.from : edge.from;
      const toId = source.neurons[edge.to].id === -1 ? -2 : -1;
      const imported = loaded.synapses.find((s) =>
        loaded.neurons[s.from].id === fromId &&
        loaded.neurons[s.to].id === toId
      )!;
      assertEquals(imported.weight, edge.weight);
      assertEquals(
        imported.frozen === true,
        fromId === mappedInput && toId === -2,
      );
    }
  }
  const source = new Creature(2, 2);
  const removed = exportCheckpoint(source, { frozenNeuronIds: [1] });
  const error = assertThrows(
    () => importCheckpoint(removed, { targetInputCount: 1 }),
    TopologyError,
    "re-export",
  );
  assertEquals(error.reason, "INVALID_STATE");
});

Deno.test("checkpoint distinguishes role triples, untyped triples and pairs", () => {
  const source = Creature.fromJSON({
    input: 1,
    output: 1,
    semanticVersion: "4.0.0",
    neurons: [
      { type: "output", uuid: "output-0", squash: "IF", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 1, type: "condition" },
      { fromUUID: "input-0", toUUID: "output-0", weight: 2, type: "positive" },
      { fromUUID: "input-0", toUUID: "output-0", weight: 3, type: "negative" },
    ],
  }, true);
  for (
    const [key, roles] of [["0->-1:positive", ["positive"]], ["0->-1", [
      "condition",
      "negative",
      "positive",
    ]]] as const
  ) {
    const loaded = importCheckpoint(
      exportCheckpoint(source, { frozenSynapseKeys: [key] }),
    );
    assertEquals(
      loaded.synapses.filter((s) => s.frozen).map((s) => s.type).sort(),
      [...roles],
    );
  }
  const legacy = importCheckpoint({
    ...exportCheckpoint(source),
    version: "1.0.0",
    frozenNeuronUuids: undefined,
    frozenSynapseKeys: ["input-0->output-0:positive"],
  });
  assertEquals(legacy.synapses.filter((s) => s.frozen).map((s) => s.type), [
    "positive",
  ]);
  const error = assertThrows(
    () => exportCheckpoint(source, { frozenSynapseKeys: ["0->-1:"] }),
    TopologyError,
  );
  assertEquals(error.reason, "INVALID_STATE");
  const ordinary = new Creature(1, 1);
  assertEquals(
    importCheckpoint(
      exportCheckpoint(ordinary, { frozenSynapseKeys: ["0->-1:"] }),
    ).synapses[0].frozen,
    true,
  );
});

Deno.test("checkpoint empty selections preserve existing flags and freezeHidden", () => {
  const source = new Creature(1, 1, {
    layers: [{ count: 2, squash: "TANH" }, { count: 1, squash: "TANH" }],
  });
  source.neurons[source.neurons.length - 1].frozen = true;
  source.synapses[0].frozen = true;
  for (const targetInputCount of [1, 2]) {
    const loaded = importCheckpoint(
      exportCheckpoint(source, { frozenNeuronIds: [], frozenSynapseKeys: [] }),
      { targetInputCount, freezeHidden: true },
    );
    assertEquals(
      loaded.neurons.filter((n) => n.type !== "input").every((n) => n.frozen),
      true,
    );
    assertEquals(loaded.synapses[0].frozen, true);
    assertEquals(
      loaded.synapses.filter((s) =>
        loaded.neurons[s.from].type === "hidden" &&
        loaded.neurons[s.to].type === "hidden"
      ).map((s) => s.frozen),
      [true, true],
    );
  }
});

Deno.test("checkpoint retains frozen outputs and edges without metadata ID arrays", () => {
  const source = new Creature(1, 1, { layers: [{ count: 1, squash: "TANH" }] });
  const hidden = source.neurons[1];
  const checkpoint = exportCheckpoint(source, {
    frozenNeuronIds: [-1],
    frozenSynapseKeys: [`${hidden.id}->-1`],
  });
  Reflect.deleteProperty(checkpoint.metadata, "sourceInputIds");
  Reflect.deleteProperty(checkpoint.metadata, "sourceOutputIds");
  const loaded = importCheckpoint(checkpoint, { targetInputCount: 2 });
  assertEquals(loaded.neurons.filter((n) => n.frozen).map((n) => n.uuid), [
    "output-0",
  ]);
  assertEquals(
    loaded.synapses.filter((s) => s.frozen).map((s) => [
      loaded.neurons[s.from].uuid,
      loaded.neurons[s.to].uuid,
    ]),
    [[hidden.uuid, "output-0"]],
  );
});

Deno.test("checkpoint accepts legacy UUID pairs and triples and rejects unknown UUIDs", () => {
  // The output's squash is random otherwise, and a condition has typed synapses.
  const source = new Creature(3, 1, {
    layers: [],
    outputLayer: { squash: "IDENTITY" },
  });
  function legacy(keys: string[]): CheckpointInterface {
    return {
      ...exportCheckpoint(source),
      version: "1.0.0",
      frozenNeuronUuids: undefined,
      frozenSynapseKeys: keys,
    };
  }
  const loaded = importCheckpoint(
    legacy(["input-0->output-0", "input-2->output-0:"]),
  );
  assertEquals(loaded.synapses.map((s) => s.frozen === true), [
    true,
    false,
    true,
  ]);
  assertThrows(
    () => importCheckpoint(legacy(["unknown->output-0"])),
    TopologyError,
    "re-export",
  );
});
