import { assert, assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  cleanupMemeticForRemovedNeuron,
  cleanupMemeticForRemovedSynapse,
  mergeDuplicateSynapses,
} from "@compact/CompactUtils.ts";

Deno.test("mergeDuplicateSynapses - sums weights of duplicate synapses", () => {
  const exported: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", id: -1, squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromId: 0, toId: -1, weight: 0.3 },
      { fromId: 0, toId: -1, weight: 0.5 },
      { fromId: 1, toId: -1, weight: 0.2 },
    ],
  };

  const result = mergeDuplicateSynapses(exported);
  assertEquals(result.merged, 1);
  assertEquals(exported.synapses.length, 2);

  const mergedSynapse = exported.synapses.find(
    (s) => s.fromId === 0,
  )!;
  assertEquals(mergedSynapse.weight, 0.8); // 0.3 + 0.5
});

Deno.test("mergeDuplicateSynapses - no duplicates returns zero merges", () => {
  const exported: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", id: -1, squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromId: 0, toId: -1, weight: 0.3 },
      { fromId: 1, toId: -1, weight: 0.5 },
    ],
  };

  const result = mergeDuplicateSynapses(exported);
  assertEquals(result.merged, 0);
  assertEquals(exported.synapses.length, 2);
});

Deno.test(
  "mergeDuplicateSynapses - same from/to merges even when type differs (Issue #2086)",
  () => {
    // Issue #3873: this case used to target an `IF` neuron. It no longer can —
    // an `IF` sums each role separately, so two roles from one source are two
    // distinct synapses there (see the companion test below). Every other
    // squash sums regardless of role, which is where Issue #2086's rule still
    // binds, so the target is an `IDENTITY` output and the assertions are
    // unchanged.
    const exported: CreatureExport = {
      input: 2,
      output: 1,
      neurons: [
        {
          type: "output",
          uuid: "output-0",
          id: -1,
          squash: "IDENTITY",
          bias: 0,
        },
      ],
      synapses: [
        {
          fromId: 0,
          toId: -1,
          weight: 0.3,
          type: "condition",
        },
        {
          fromId: 0,
          toId: -1,
          weight: 0.5,
          type: "positive",
        },
      ],
    };

    const result = mergeDuplicateSynapses(exported);
    assertEquals(result.merged, 1);
    assertEquals(exported.synapses.length, 1);
    assertEquals(exported.synapses[0].weight, 0.8);
    assertEquals(exported.synapses[0].type, "condition");
  },
);

Deno.test(
  "mergeDuplicateSynapses - an IF target keeps one synapse per role (Issue #3873)",
  () => {
    const exported: CreatureExport = {
      input: 2,
      output: 1,
      neurons: [
        { type: "output", uuid: "output-0", id: -1, squash: "IF", bias: 0 },
      ],
      synapses: [
        { fromId: 0, toId: -1, weight: 0.3, type: "condition" },
        { fromId: 0, toId: -1, weight: 0.5, type: "positive" },
        { fromId: 0, toId: -1, weight: 0.2, type: "positive" },
      ],
    };

    const result = mergeDuplicateSynapses(exported);
    assertEquals(result.merged, 1, "only the exact (from, to, type) repeat");
    assertEquals(
      exported.synapses.map((s) => [s.type, s.weight]),
      [["condition", 0.3], ["positive", 0.7]],
      "merging the roles together would change which branch each feeds",
    );
  },
);

Deno.test("mergeDuplicateSynapses - deletes memetic when merging occurs", () => {
  const exported: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", id: -1, squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromId: 0, toId: -1, weight: 0.3 },
      { fromId: 0, toId: -1, weight: 0.5 },
    ],
    memetic: { generation: 1, score: 0, biases: {}, weights: {} },
  };

  mergeDuplicateSynapses(exported);
  assertEquals(exported.memetic, undefined);
});

Deno.test("cleanupMemeticForRemovedSynapse - deletes memetic when synapse is referenced", () => {
  const exported: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", id: -1, squash: "IDENTITY", bias: 0 },
    ],
    synapses: [],
    memetic: {
      generation: 1,
      score: 0,
      biases: {},
      weights: {
        0: [{ toId: -1, weight: 0.1 }],
      },
    },
  };

  cleanupMemeticForRemovedSynapse(exported, 0, -1);
  assertEquals(exported.memetic, undefined);
});

Deno.test("cleanupMemeticForRemovedSynapse - preserves memetic when synapse not referenced", () => {
  const exported: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", id: -1, squash: "IDENTITY", bias: 0 },
    ],
    synapses: [],
    memetic: {
      generation: 1,
      score: 0,
      biases: {},
      weights: {
        0: [{ toId: -1, weight: 0.1 }],
      },
    },
  };

  cleanupMemeticForRemovedSynapse(exported, 9768, -1);
  assert(exported.memetic !== undefined);
});

Deno.test("cleanupMemeticForRemovedSynapse - handles missing memetic gracefully", () => {
  const exported: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", id: -1, squash: "IDENTITY", bias: 0 },
    ],
    synapses: [],
  };

  cleanupMemeticForRemovedSynapse(exported, 0, -1);
  assertEquals(exported.memetic, undefined, "Memetic should remain absent");
  assertEquals(exported.synapses.length, 0, "Synapses should be unchanged");
});

Deno.test("cleanupMemeticForRemovedNeuron - deletes memetic when neuron is in weights", () => {
  const exported: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", id: -1, squash: "IDENTITY", bias: 0 },
    ],
    synapses: [],
    memetic: {
      generation: 1,
      score: 0,
      biases: {},
      weights: {
        5001: [{ toId: -1, weight: 0.1 }],
      },
    },
  };

  cleanupMemeticForRemovedNeuron(exported, 5001);
  assertEquals(exported.memetic, undefined);
});

Deno.test("cleanupMemeticForRemovedNeuron - deletes memetic when neuron is a weight target", () => {
  const exported: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", id: -1, squash: "IDENTITY", bias: 0 },
    ],
    synapses: [],
    memetic: {
      generation: 1,
      score: 0,
      biases: {},
      weights: {
        0: [{ toId: 5001, weight: 0.1 }],
      },
    },
  };

  cleanupMemeticForRemovedNeuron(exported, 5001);
  assertEquals(exported.memetic, undefined);
});

Deno.test("cleanupMemeticForRemovedNeuron - deletes memetic when neuron is in biases", () => {
  const exported: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", id: -1, squash: "IDENTITY", bias: 0 },
    ],
    synapses: [],
    memetic: {
      generation: 1,
      score: 0,
      weights: {},
      biases: {
        5001: 0.1,
      },
    },
  };

  cleanupMemeticForRemovedNeuron(exported, 5001);
  assertEquals(exported.memetic, undefined);
});

Deno.test("cleanupMemeticForRemovedNeuron - preserves memetic when neuron not referenced", () => {
  const exported: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", id: -1, squash: "IDENTITY", bias: 0 },
    ],
    synapses: [],
    memetic: {
      generation: 1,
      score: 0,
      biases: {},
      weights: {
        0: [{ toId: -1, weight: 0.1 }],
      },
    },
  };

  cleanupMemeticForRemovedNeuron(exported, 9429);
  assert(exported.memetic !== undefined);
});

Deno.test("cleanupMemeticForRemovedNeuron - handles missing memetic gracefully", () => {
  const exported: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", id: -1, squash: "IDENTITY", bias: 0 },
    ],
    synapses: [],
  };

  cleanupMemeticForRemovedNeuron(exported, 5001);
  assertEquals(exported.memetic, undefined, "Memetic should remain absent");
  assertEquals(exported.neurons.length, 1, "Neurons should be unchanged");
});

Deno.test("mergeDuplicateSynapses normalises runtime IDs even when no merge is needed", () => {
  const exported: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [{
      type: "output",
      uuid: "output-0",
      squash: "IDENTITY",
      bias: 0,
    }],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 1 }],
  };
  assertEquals(mergeDuplicateSynapses(exported).merged, 0);
  assertEquals(exported.neurons[0].id, -1);
  assertEquals(exported.synapses[0].fromId, 0);
  assertEquals(exported.synapses[0].toId, -1);
});
