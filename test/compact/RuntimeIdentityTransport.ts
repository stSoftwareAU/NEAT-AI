import { assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { cleanupOrphanedNeuronsInCreature } from "@compact/OrphanedNeuronCleanup.ts";

Deno.test("narrow cleanup preserves runtime identity when a hidden UUID aliases an output label", () => {
  const creature = Creature.fromJSON({
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "orphan", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "real-output", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 1 },
      { fromUUID: "output-0", toUUID: "real-output", weight: 0.5 },
    ],
  }, false);
  const hiddenId = creature.neurons[1].id;
  assertEquals(cleanupOrphanedNeuronsInCreature(creature), {
    removed: 1,
    converted: 0,
  });
  assertEquals(creature.neurons.map((n) => n.type), [
    "input",
    "hidden",
    "output",
  ]);
  assertEquals(creature.neurons[1].id, hiddenId);
  assertEquals(creature.synapses.map((s) => [s.from, s.to]), [[0, 1], [1, 2]]);
  assertEquals(creature.activate(new Float32Array([2]))[0], 1);
});
