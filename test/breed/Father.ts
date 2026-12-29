/**
 * NEAT-AI-core decides which neurons match, and its tests cover that. These
 * tests check that the answer does not depend on the order a file lists neurons
 * and synapses in, which TypeScript numbers before asking core (Issue #4481).
 */

import { assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { createCompatibleFather } from "@breed/Father.ts";
import { Creature } from "../../mod.ts";

function hiddenUuidsOf(adjusted: CreatureExport): string[] {
  return adjusted.neurons
    .filter((n) => n.type === "hidden")
    .map((n) => n.uuid as string);
}

/**
 * Build a creature export with a chain of three hidden neurons and controllable
 * UUIDs. Layout:
 *   input-0 → A → B → C → output-0
 * where the test passes the three hidden UUIDs.
 */
function makeChain(
  hA: string,
  hB: string,
  hC: string,
): CreatureExport {
  return {
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: hA, bias: 0, squash: "IDENTITY" },
      { type: "hidden", uuid: hB, bias: 0, squash: "IDENTITY" },
      { type: "hidden", uuid: hC, bias: 0, squash: "IDENTITY" },
      { type: "output", uuid: "output-0", bias: 0, squash: "IDENTITY" },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: hA, weight: 0.5 },
      { fromUUID: hA, toUUID: hB, weight: 0.7 },
      { fromUUID: hB, toUUID: hC, weight: 0.6 },
      { fromUUID: hC, toUUID: "output-0", weight: 0.9 },
    ],
  };
}

Deno.test("Consistent key generation with shuffled synapses", () => {
  // Issue #1444: Verify that synapse order does not affect the key map output.
  // This ensures the consolidated key generation is order-independent.
  const father: CreatureExport = {
    neurons: [
      { type: "hidden", uuid: "father-a", squash: "TANH", bias: 0.1 },
      { type: "hidden", uuid: "father-b", squash: "TANH", bias: 0.2 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "father-a", weight: 0.5 },
      { fromUUID: "father-a", toUUID: "father-b", weight: 0.5 },
      { fromUUID: "father-b", toUUID: "output-0", weight: 0.5 },
      { fromUUID: "father-b", toUUID: "output-1", weight: 0.5 },
    ],
    input: 2,
    output: 2,
  };

  const mother: CreatureExport = {
    neurons: [
      { type: "hidden", uuid: "mother-a", squash: "TANH", bias: 0.15 },
      { type: "hidden", uuid: "mother-b", squash: "TANH", bias: 0.25 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "mother-a", weight: 0.6 },
      { fromUUID: "mother-a", toUUID: "mother-b", weight: 0.6 },
      { fromUUID: "mother-b", toUUID: "output-0", weight: 0.6 },
      { fromUUID: "mother-b", toUUID: "output-1", weight: 0.6 },
    ],
    input: 2,
    output: 2,
  };

  // Get result with original synapse order
  const result1 = createCompatibleFather(mother, father);

  // Create copies with reversed synapse order
  const fatherReversed: CreatureExport = {
    ...father,
    synapses: [...father.synapses].reverse(),
  };
  const motherReversed: CreatureExport = {
    ...mother,
    synapses: [...mother.synapses].reverse(),
  };

  // Reversed synapse order should produce the same UUID mapping
  const result2 = createCompatibleFather(motherReversed, fatherReversed);
  assertEquals(hiddenUuidsOf(result1), ["mother-a", "mother-b"]);

  // Both results should have the same neuron ids (the mapping should be identical)
  assertEquals(result1.neurons.length, result2.neurons.length);
  for (let i = 0; i < result1.neurons.length; i++) {
    assertEquals(result1.neurons[i].uuid, result2.neurons[i].uuid);
  }

  // Both should create valid creatures
  Creature.fromJSON(result1).validate();
  Creature.fromJSON(result2).validate();
});

Deno.test(
  "createCompatibleFather: cross-machine round-trip — alignment is independent of neuron array position (Issue #2655)",
  () => {
    // The same father listed in two different orders. TypeScript numbers the
    // synapse ends by position before asking NEAT-AI-core to match the neurons,
    // so both listings must come back with the mother's names.
    const mother = makeChain("uA", "mid", "uC");
    const fatherCanonical = makeChain("fA", "mid", "fC");
    const fatherShuffled: CreatureExport = {
      input: 1,
      output: 1,
      neurons: [
        // Reverse hidden-neuron order.
        { type: "hidden", uuid: "fC", bias: 0, squash: "IDENTITY" },
        { type: "hidden", uuid: "mid", bias: 0, squash: "IDENTITY" },
        { type: "hidden", uuid: "fA", bias: 0, squash: "IDENTITY" },
        { type: "output", uuid: "output-0", bias: 0, squash: "IDENTITY" },
      ],
      // Synapses are listed in a different order from the canonical version too.
      synapses: [
        { fromUUID: "fC", toUUID: "output-0", weight: 0.9 },
        { fromUUID: "mid", toUUID: "fC", weight: 0.6 },
        { fromUUID: "fA", toUUID: "mid", weight: 0.7 },
        { fromUUID: "input-0", toUUID: "fA", weight: 0.5 },
      ],
    };

    const a = createCompatibleFather(
      structuredClone(mother),
      structuredClone(fatherCanonical),
      1.0,
    );
    const b = createCompatibleFather(
      structuredClone(mother),
      structuredClone(fatherShuffled),
      1.0,
    );

    assertEquals(
      hiddenUuidsOf(a),
      ["uA", "mid", "uC"],
      "shared-anchor alignment must be position-independent",
    );
    assertEquals(
      hiddenUuidsOf(b),
      ["uC", "mid", "uA"],
      "shared-anchor alignment must be position-independent",
    );
  },
);
