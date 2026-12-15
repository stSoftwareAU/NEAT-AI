/**
 * Issue #4281: what fix() leaves behind for dangling hidden neurons, hidden
 * neurons with no inward synapse, and clean creatures. These tests pin the
 * outcomes fix() must keep while it makes fewer core round trips.
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { creatureValidate } from "@architecture/CreatureValidate.ts";
import { cleanupOrphanedNeuronsInCreature } from "@compact/OrphanedNeuronCleanup.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { withRngTestLock } from "../_rngTestLock.ts";

function hidden(uuid: string): CreatureExport["neurons"][number] {
  return { type: "hidden", squash: "LOGISTIC", bias: 0.1, uuid };
}

function output(): CreatureExport["neurons"][number] {
  return { type: "output", squash: "IDENTITY", bias: 0.0, uuid: "output-0" };
}

function build(
  neurons: CreatureExport["neurons"],
  synapses: CreatureExport["synapses"],
): Creature {
  return Creature.fromJSON({
    neurons,
    synapses,
    input: 2,
    output: 1,
    semanticVersion: "4.0.0",
  });
}

function nonInputUuids(creature: Creature): string[] {
  return creature.neurons
    .filter((n) => n.type !== "input")
    .map((n) => n.uuid ?? "")
    .sort();
}

/**
 * Chain h-a → h-b where h-b is dangling, so removing h-b leaves h-a dangling
 * too. h-keep is a healthy path from input-0 to the output.
 */
function cascadeNeurons(): CreatureExport["neurons"] {
  return [hidden("h-keep"), hidden("h-a"), hidden("h-b"), output()];
}

function cascadeSynapses(): CreatureExport["synapses"] {
  return [
    { fromUUID: "input-0", toUUID: "h-keep", weight: 1.0 },
    { fromUUID: "h-keep", toUUID: "output-0", weight: 1.0 },
    { fromUUID: "input-1", toUUID: "h-a", weight: 1.0 },
    { fromUUID: "h-a", toUUID: "h-b", weight: 1.0 },
  ];
}

/** Run `fn` with a seeded RNG, restoring the previous generator afterwards. */
function withSeededRng(seed: number, fn: () => void): Promise<void> {
  return withRngTestLock(() => {
    const previous = getRandomNumberGenerator();
    setRandomNumberGenerator(createSeededRng(seed));
    try {
      fn();
    } finally {
      setRandomNumberGenerator(previous);
    }
  });
}

Deno.test(
  "fix: dangling chain h-a -> h-b is removed and the healthy path survives",
  () =>
    withSeededRng(4281, () => {
      const creature = build(cascadeNeurons(), cascadeSynapses());

      creature.fix({ forwardOnly: true });

      assertEquals(nonInputUuids(creature), ["h-keep", "output-0"]);

      const keepIdx = creature.neurons.findIndex((n) => n.uuid === "h-keep");
      assert(keepIdx >= 0, "h-keep must survive fix()");
      assert(
        creature.inwardConnections(keepIdx).length > 0,
        "h-keep must keep its inward synapse",
      );
      assert(
        creature.outwardConnections(keepIdx).length > 0,
        "h-keep must keep its outward synapse",
      );

      creatureValidate(creature);
    }),
);

Deno.test(
  "fix: a surviving hidden neuron with no inward synapse stays hidden and gains an inward synapse",
  () =>
    withSeededRng(4282, () => {
      const neurons = [
        ...cascadeNeurons().slice(0, 3),
        hidden("h-no-inward"),
        output(),
      ];
      const synapses: CreatureExport["synapses"] = [
        ...cascadeSynapses(),
        { fromUUID: "h-no-inward", toUUID: "output-0", weight: 1.0 },
      ];
      const creature = build(neurons, synapses);

      creature.fix({ forwardOnly: true });

      // Positive control: the dangling chain is removed.
      assertEquals(nonInputUuids(creature), [
        "h-keep",
        "h-no-inward",
        "output-0",
      ]);

      // Guard: h-no-inward stays hidden and gains an inward source, rather than
      // being converted to a constant by the cascade.
      const noInIdx = creature.neurons.findIndex((n) =>
        n.uuid === "h-no-inward"
      );
      assert(noInIdx >= 0, "h-no-inward must survive fix()");
      assertEquals(creature.neurons[noInIdx].type, "hidden");
      assert(
        creature.inwardConnections(noInIdx).length > 0,
        "h-no-inward must keep at least one inward synapse",
      );

      creatureValidate(creature);
    }),
);

Deno.test(
  "fix: a head with no inward synapse that only feeds a dangling neuron is removed with it",
  () =>
    withSeededRng(4284, () => {
      // h-src has no inward synapse and its only outward synapse goes to h-d,
      // which has no outward synapse. Both must go; h-keep must survive.
      const creature = build(
        [hidden("h-keep"), hidden("h-src"), hidden("h-d"), output()],
        [
          { fromUUID: "input-0", toUUID: "h-keep", weight: 1.0 },
          { fromUUID: "h-keep", toUUID: "output-0", weight: 1.0 },
          { fromUUID: "h-src", toUUID: "h-d", weight: 1.0 },
        ],
      );

      creature.fix({ forwardOnly: true });

      assertEquals(nonInputUuids(creature), ["h-keep", "output-0"]);

      const keepIdx = creature.neurons.findIndex((n) => n.uuid === "h-keep");
      assert(keepIdx >= 0, "h-keep must survive fix()");
      assert(
        creature.inwardConnections(keepIdx).length > 0,
        "h-keep must keep its inward synapse",
      );
      assert(
        creature.outwardConnections(keepIdx).length > 0,
        "h-keep must keep its outward synapse",
      );

      creatureValidate(creature);
    }),
);

Deno.test(
  "fix: a creature with no dangling neuron keeps its neuron set unchanged",
  () =>
    withSeededRng(4283, () => {
      const creature = build(
        [hidden("h1"), output()],
        [
          { fromUUID: "input-0", toUUID: "h1", weight: 1.0 },
          { fromUUID: "h1", toUUID: "output-0", weight: 1.0 },
          { fromUUID: "input-1", toUUID: "output-0", weight: 1.0 },
        ],
      );
      const before = nonInputUuids(creature);

      creature.fix({ forwardOnly: true });

      assertEquals(nonInputUuids(creature), before);
      assertEquals(before, ["h1", "output-0"]);

      creatureValidate(creature);
    }),
);

Deno.test(
  "fix: a clean creature with a constant and a self-loop comes back unchanged",
  () =>
    withSeededRng(4285, () => {
      // Nothing for the orphan cleanup to remove or convert: every non-output
      // neuron has an outward synapse and every hidden neuron an inward one.
      // The self-loop is kept because recurrent synapses are not stripped.
      const creature = build(
        [
          { type: "constant", bias: 1, uuid: "c1" },
          hidden("h1"),
          hidden("h2"),
          output(),
        ],
        [
          { fromUUID: "input-0", toUUID: "h1", weight: 0.5 },
          { fromUUID: "input-1", toUUID: "h2", weight: -0.25 },
          { fromUUID: "c1", toUUID: "h2", weight: 0.75 },
          { fromUUID: "h1", toUUID: "h2", weight: 1.5 },
          { fromUUID: "h2", toUUID: "h2", weight: 0.125 },
          { fromUUID: "h1", toUUID: "output-0", weight: 1.0 },
          { fromUUID: "h2", toUUID: "output-0", weight: -1.0 },
        ],
      );
      const before = creature.exportJSON();

      creature.fix();

      assertEquals(creature.exportJSON(), before);
      assert(
        creature.getSynapse(
          creature.neurons.findIndex((n) => n.uuid === "h2"),
          creature.neurons.findIndex((n) => n.uuid === "h2"),
        ) !== null,
        "the h2 self-loop must survive fix() without forwardOnly",
      );
    }),
);

Deno.test(
  "fix: a hidden neuron left with no inward synapse is still repaired when nothing dangles",
  () =>
    withSeededRng(4286, () => {
      // No neuron lacks an outward synapse, so only the inward check can send
      // the creature to the orphan cleanup. h-head must end up with an inward
      // synapse (neuron.fix) and the creature must validate.
      const creature = build(
        [hidden("h-head"), hidden("h1"), output()],
        [
          { fromUUID: "input-0", toUUID: "h1", weight: 1.0 },
          { fromUUID: "h-head", toUUID: "h1", weight: 1.0 },
          { fromUUID: "h1", toUUID: "output-0", weight: 1.0 },
        ],
      );

      creature.fix({ forwardOnly: true });

      assertEquals(nonInputUuids(creature), ["h-head", "h1", "output-0"]);
      const headIdx = creature.neurons.findIndex((n) => n.uuid === "h-head");
      assert(
        creature.neurons[headIdx].type === "constant" ||
          creature.inwardConnections(headIdx).length > 0,
        "h-head must be a constant or have an inward synapse after fix()",
      );
      creatureValidate(creature);
    }),
);

Deno.test(
  "orphan cleanup: a creature where every non-output neuron feeds something and every hidden neuron is fed is left alone",
  () => {
    // fix() skips core's orphan cleanup for exactly this shape, so core must
    // agree there is nothing to remove or convert.
    const creature = build(
      [
        { type: "constant", bias: 1, uuid: "c1" },
        hidden("h1"),
        hidden("h2"),
        output(),
      ],
      [
        { fromUUID: "input-0", toUUID: "h1", weight: 0.5 },
        { fromUUID: "c1", toUUID: "h2", weight: 0.75 },
        { fromUUID: "h1", toUUID: "h2", weight: 1.5 },
        { fromUUID: "h2", toUUID: "h2", weight: 0.125 },
        { fromUUID: "h2", toUUID: "output-0", weight: -1.0 },
      ],
    );
    const before = creature.exportJSON();

    assertEquals(cleanupOrphanedNeuronsInCreature(creature), {
      removed: 0,
      converted: 0,
    });
    assertEquals(creature.exportJSON(), before);
  },
);
