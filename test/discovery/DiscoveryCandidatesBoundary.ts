import { assert, assertEquals, assertExists } from "@std/assert";
import { walkSync } from "@std/fs/walk";
import { getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { addDiscoveredSynapses } from "@discovery/DiscoveryCandidates.ts";
import { addNeurons, changeSquash } from "./_oneChange.ts";

/**
 * A creature that TypeScript holds goes to the Rust library and comes back with
 * a change. What each change does is tested in Rust, in
 * `neat-ai/tests/candidate_changes/` (Issue #4470).
 */

function makeParent(): Creature {
  const tagged = (name: string) => [{ name, value: "kept" }];
  return Creature.fromJSON({
    input: 2,
    output: 1,
    tags: tagged("creature"),
    neurons: [
      {
        type: "hidden",
        uuid: "first",
        squash: "IDENTITY",
        bias: 0.1,
        tags: tagged("neuron"),
      },
      { type: "hidden", uuid: "second", squash: "IDENTITY", bias: 0.2 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      {
        fromUUID: "input-0",
        toUUID: "first",
        weight: 0.5,
        tags: tagged("synapse"),
      },
      { fromUUID: "first", toUUID: "second", weight: 0.4 },
      { fromUUID: "second", toUUID: "output-0", weight: 0.3 },
    ],
  });
}

const PROMISE = {
  targetNeuronImpact: 1,
  expectedCreatureErrorReduction: 0.05,
  expectedCreatureScoreGain: 0.03,
  improvedCount: 5,
  totalCount: 10,
};
const NEURON = {
  ...PROMISE,
  incomingWeight: 0.6,
  outgoingWeight: 0.7,
  squash: "TANH",
  bias: 0.05,
};

Deno.test("a changed creature keeps what it was, and its parent stays", () => {
  const parent = makeParent();
  const before = parent.exportJSON();
  const changed = [
    addDiscoveredSynapses(parent, "test", [{
      ...PROMISE,
      fromNeuronUuid: "input-1",
      toNeuronUuid: "output-0",
      weight: 0.8,
    }]),
    addNeurons(parent, [{
      ...NEURON,
      fromNeuronUuid: "input-1",
      toNeuronUuid: "second",
    }]),
    changeSquash(parent, [{
      neuronUuid: "second",
      previousSquash: "IDENTITY",
      squash: "TANH",
      expectedCreatureScoreGain: 0.05,
      improvedError: 0.1,
      currentError: 0.15,
    }]),
  ];
  for (const creature of changed) {
    assertExists(creature);
    creature.validate();
    assertEquals(getTag(creature, "creature"), "kept");
    const { neurons, synapses } = creature.exportJSON();
    const first = neurons.find(({ uuid }) => uuid === "first");
    assertEquals(getTag(first!, "neuron"), "kept");
    const link = synapses.find(({ toUUID }) => toUUID === "first");
    assertEquals(getTag(link!, "synapse"), "kept");
  }
  assertEquals(
    changed.map((creature) => [
      creature!.neurons.length,
      creature!.synapses.length,
      creature!.neurons.find(({ uuid }) => uuid === "second")!.squash,
    ]),
    [[5, 4, "IDENTITY"], [6, 5, "IDENTITY"], [5, 3, "TANH"]],
  );
  assertEquals(parent.exportJSON(), before);
});

Deno.test("a neuron in the wrong order is reported beside the failures", () => {
  const folder = Deno.makeTempDirSync();
  try {
    const backwards = {
      ...NEURON,
      fromNeuronUuid: "second",
      toNeuronUuid: "first",
    };
    assertEquals(addNeurons(makeParent(), [backwards], folder), undefined);
    const reports = [...walkSync(folder, { match: [/error\.txt$/] })];
    assertEquals(reports.length, 1);
    assert(
      Deno.readTextFileSync(reports[0].path).includes(
        "from neuron must be before target neuron",
      ),
    );
  } finally {
    Deno.removeSync(folder, { recursive: true });
  }
});
