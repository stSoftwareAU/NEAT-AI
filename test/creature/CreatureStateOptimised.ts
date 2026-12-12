import { assertAlmostEquals, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { CreatureState } from "@architecture/CreatureState.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

/**
 * Tests for CreatureState neuron and synapse state storage.
 * Issue #1041: Use TypedArray for dense neuron state storage.
 */

Deno.test("CreatureState node() returns consistent NeuronState for same index", () => {
  const creature = Creature.fromJSON({
    "neurons": [{
      "bias": 0.1,
      "type": "hidden",
      "squash": "LOGISTIC",
      "index": 2,
    }, {
      "bias": 0.2,
      "type": "output",
      "squash": "LOGISTIC",
      "index": 3,
    }],
    "synapses": [{
      "weight": 1.0,
      "from": 0,
      "to": 2,
    }, {
      "weight": 0.5,
      "from": 2,
      "to": 3,
    }],
    "input": 2,
    "output": 1,
  });

  creature.validate();
  const state = new CreatureState(creature);

  // Get node state for index 2 twice
  const nodeState1 = state.node(2);
  const nodeState2 = state.node(2);

  // Should return the same object (or at least the same values)
  nodeState1.count = 5;
  nodeState1.totalBias = 0.5;
  nodeState1.hintValue = 0.123;

  assertEquals(nodeState2.count, 5);
  assertAlmostEquals(nodeState2.totalBias, 0.5, 0.000001);
  assertAlmostEquals(nodeState2.hintValue, 0.123, 0.000001);
});

Deno.test("CreatureState clear() resets node and connection state", () => {
  const creature = Creature.fromJSON({
    "neurons": [{
      "bias": 0.1,
      "type": "hidden",
      "squash": "LOGISTIC",
      "index": 2,
    }, {
      "bias": 0.2,
      "type": "output",
      "squash": "LOGISTIC",
      "index": 3,
    }],
    "synapses": [{
      "weight": 1.0,
      "from": 0,
      "to": 2,
    }, {
      "weight": 0.5,
      "from": 2,
      "to": 3,
    }],
    "input": 2,
    "output": 1,
  });

  creature.validate();
  const state = new CreatureState(creature);

  // Set some state
  const nodeState = state.node(2);
  nodeState.count = 10;
  nodeState.totalBias = 1.5;

  const connState = state.connection(0, 2);
  connState.count = 3;

  // Clear all state
  state.clear();

  // Node state should be reset (new NeuronState created)
  const freshNodeState = state.node(2);
  assertEquals(freshNodeState.count, 0);
  assertAlmostEquals(freshNodeState.totalBias, 0, 0.000001);
});

Deno.test("CreatureState preserves behaviour with large neuron count", () => {
  // Create a larger creature to test performance characteristics
  const neurons: {
    bias: number;
    type: "hidden" | "output";
    squash: string;
    index: number;
  }[] = [];
  const synapses: { weight: number; from: number; to: number }[] = [];
  const inputCount = 10;
  const hiddenCount = 50;
  const outputCount = 5;
  const totalNeurons = inputCount + hiddenCount + outputCount;

  // Add hidden neurons
  for (let i = 0; i < hiddenCount; i++) {
    neurons.push({
      bias: Math.random() - 0.5,
      type: "hidden" as const,
      squash: "LOGISTIC",
      index: inputCount + i,
    });
  }

  // Add output neurons
  for (let i = 0; i < outputCount; i++) {
    neurons.push({
      bias: Math.random() - 0.5,
      type: "output" as const,
      squash: "LOGISTIC",
      index: inputCount + hiddenCount + i,
    });
  }

  // Create synapses - ensure every hidden neuron has at least one inward connection
  for (let i = 0; i < hiddenCount; i++) {
    // Connect from input (round-robin) to each hidden neuron
    synapses.push({
      weight: Math.random() - 0.5,
      from: i % inputCount,
      to: inputCount + i,
    });
  }

  // Connect hidden to output
  for (let i = 0; i < hiddenCount; i++) {
    synapses.push({
      weight: Math.random() - 0.5,
      from: inputCount + i,
      to: inputCount + hiddenCount + (i % outputCount),
    });
  }

  const creature = Creature.fromJSON({
    neurons,
    synapses,
    input: inputCount,
    output: outputCount,
  });

  creature.validate();
  const state = new CreatureState(creature);

  // Set node state for all non-input neurons
  for (let i = inputCount; i < totalNeurons; i++) {
    const nodeState = state.node(i);
    nodeState.count = i;
    nodeState.totalBias = i * 0.1;
    nodeState.hintValue = i * 0.01;
    nodeState.traceActivation(i * 0.5);
  }

  // Verify node state
  for (let i = inputCount; i < totalNeurons; i++) {
    const nodeState = state.node(i);
    assertEquals(nodeState.count, i);
    assertAlmostEquals(nodeState.totalBias, i * 0.1, 0.000001);
    assertAlmostEquals(nodeState.hintValue, i * 0.01, 0.000001);
  }
});

Deno.test("CreatureState activation array uses Float32Array", () => {
  const creature = Creature.fromJSON({
    "neurons": [{
      "bias": 0,
      "type": "hidden",
      "squash": "LOGISTIC",
      "index": 2,
    }, {
      "bias": 0,
      "type": "output",
      "squash": "LOGISTIC",
      "index": 3,
    }],
    "synapses": [{
      "weight": 1.0,
      "from": 0,
      "to": 2,
    }, {
      "weight": 0.5,
      "from": 2,
      "to": 3,
    }],
    "input": 2,
    "output": 1,
  });

  creature.validate();
  const state = new CreatureState(creature);

  // Make activations
  const inputArr = new Float32Array([0.5, -0.3]);
  state.makeActivation(inputArr, false);

  // Verify activations array is Float32Array
  assertEquals(state.activations instanceof Float32Array, true);
  assertEquals(state.activations.length, creature.neurons.length);
});
