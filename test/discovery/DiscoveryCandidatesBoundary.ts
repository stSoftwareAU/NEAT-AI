import { assertEquals, assertExists } from "@std/assert";
import { getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { addDiscoveredSynapses } from "@discovery/DiscoveryCandidates.ts";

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
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      {
        fromUUID: "input-0",
        toUUID: "first",
        weight: 0.5,
        tags: tagged("synapse"),
      },
      { fromUUID: "first", toUUID: "output-0", weight: 0.4 },
    ],
  });
}

Deno.test("a changed creature keeps what it was, and its parent stays", () => {
  const parent = makeParent();
  const before = parent.exportJSON();
  const changed = addDiscoveredSynapses(parent, "test", [{
    targetNeuronImpact: 1,
    expectedCreatureErrorReduction: 0.05,
    expectedCreatureScoreGain: 0.03,
    improvedCount: 5,
    totalCount: 10,
    fromNeuronUuid: "input-1",
    toNeuronUuid: "output-0",
    weight: 0.8,
  }]);
  assertExists(changed);
  changed.validate();
  assertEquals(getTag(changed, "creature"), "kept");
  const { neurons, synapses } = changed.exportJSON();
  const first = neurons.find(({ uuid }) => uuid === "first");
  assertEquals(getTag(first!, "neuron"), "kept");
  const link = synapses.find(({ toUUID }) => toUUID === "first");
  assertEquals(getTag(link!, "synapse"), "kept");
  const added = synapses.find(({ fromUUID }) => fromUUID === "input-1");
  assertEquals([added?.toUUID, synapses.length], ["output-0", 3]);
  assertEquals(parent.exportJSON(), before);
});

Deno.test("a discovery that found no synapse to add changes nothing", () => {
  assertEquals(addDiscoveredSynapses(makeParent(), "test", []), undefined);
});
