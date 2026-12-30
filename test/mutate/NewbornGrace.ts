/**
 * Issue #3970: a neuron inserted under a reduced `structuralWeightScale` has a
 * near-zero outward weight, which makes it the first that a training would drop
 * from the smaller copy. Its `newborn-grace` tag keeps it for that many
 * trainings; `neat-ai/src/training/finish/tests.rs` covers how it is spent.
 */
import { assert, assertEquals } from "@std/assert";
import { getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Mutation } from "@neat/Mutation.ts";
import { Mutator } from "@neat/Mutator.ts";

function host(): Creature {
  return Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-0", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 1 },
      { fromUUID: "hidden-0", toUUID: "output-0", weight: 1 },
      { fromUUID: "input-0", toUUID: "output-0", weight: 0.5 },
    ],
  });
}

Deno.test("AddNeuron - tags the neuron it inserts with the configured grace", () => {
  const creature = host();
  const before = new Set(creature.neurons.map((n) => n.uuid));

  const graceful = new Mutator(createNeatConfig({
    structuralWeightScale: 1e-4,
    structuralNewbornGraceRounds: 2,
  }));
  assert(
    graceful.mutateCreature(creature, Mutation.ADD_NODE),
    "AddNeuron should have changed the creature",
  );

  const added = creature.neurons.find((n) =>
    n.type === "hidden" && !before.has(n.uuid)
  );
  assert(added !== undefined, "The inserted neuron should be findable");
  assertEquals(
    getTag(added, "newborn-grace"),
    "2",
    "The newborn should carry the configured grace budget",
  );

  // The default is zero grace — no tag, hence behaviour identical to before.
  const plain = host();
  const plainBefore = new Set(plain.neurons.map((n) => n.uuid));
  assert(
    new Mutator(createNeatConfig({})).mutateCreature(plain, Mutation.ADD_NODE),
    "AddNeuron should have changed it",
  );
  const plainAdded = plain.neurons.find((n) =>
    n.type === "hidden" && !plainBefore.has(n.uuid)
  );
  assert(plainAdded !== undefined, "The inserted neuron should be findable");
  assertEquals(
    getTag(plainAdded, "newborn-grace"),
    null,
    "The default must leave the newborn an ordinary compaction candidate",
  );
});
