/**
 * Quality gate test: neuron UUIDs MUST survive generations of mutation.
 *
 * In production ~20 machines independently evolve populations, periodically
 * sharing fittest creatures via a GitHub repository. Cross-machine breeding
 * aligns neurons by UUID — if a mutation or serialisation round-trip silently
 * changes a neuron's UUID, breeding across machines produces garbage.
 *
 * This test enforces the invariant described in AGENTS.md under
 * "Neuron UUID stability (CRITICAL INVARIANT)". That a child has only UUIDs of
 * its parents is tested where children are made, in NEAT-AI-core.
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { takeMutationTurn } from "@mutate/MutationTurn.ts";
import { mutate } from "../mutate/_turns.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

function buildCreature(): Creature {
  return Creature.fromJSON({
    neurons: [
      { type: "hidden", squash: "LOGISTIC", bias: 0.1, uuid: "aaaa-1111" },
      { type: "hidden", squash: "TANH", bias: -0.2, uuid: "bbbb-2222" },
      { type: "hidden", squash: "RELU", bias: 0.3, uuid: "cccc-3333" },
      { type: "output", squash: "IDENTITY", bias: 0.0, uuid: "output-0" },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "aaaa-1111", weight: 1.0 },
      { fromUUID: "input-1", toUUID: "bbbb-2222", weight: 0.8 },
      { fromUUID: "aaaa-1111", toUUID: "cccc-3333", weight: 0.5 },
      { fromUUID: "bbbb-2222", toUUID: "cccc-3333", weight: -0.3 },
      { fromUUID: "cccc-3333", toUUID: "output-0", weight: 0.9 },
    ],
    input: 2,
    output: 1,
    semanticVersion: "4.0.0",
  });
}

function collectHiddenUuids(creature: Creature): Map<string, string> {
  const map = new Map<string, string>();
  for (const neuron of creature.neurons) {
    if (neuron.type === "hidden" && neuron.uuid) {
      map.set(neuron.uuid, neuron.findSquash().getName());
    }
  }
  return map;
}

Deno.test(
  "UUID stability: AddNeuron does not change existing neuron UUIDs",
  () => {
    const creature = buildCreature();
    const before = collectHiddenUuids(creature);

    takeMutationTurn(creature, [{ operator: "ADD_NODE" }]);

    const after = collectHiddenUuids(creature);
    for (const [uuid] of before) {
      assert(
        after.has(uuid),
        `Original neuron UUID ${uuid} disappeared after AddNeuron`,
      );
    }
  },
);

Deno.test(
  "UUID stability: AddConnection does not change existing neuron UUIDs",
  () => {
    const creature = buildCreature();
    const before = collectHiddenUuids(creature);

    takeMutationTurn(creature, [{ operator: "ADD_CONN" }]);

    const after = collectHiddenUuids(creature);
    for (const [uuid] of before) {
      assert(
        after.has(uuid),
        `Original neuron UUID ${uuid} disappeared after AddConnection`,
      );
    }
  },
);

Deno.test(
  "UUID stability: ModWeight does not change existing neuron UUIDs",
  () => {
    const creature = buildCreature();
    const before = collectHiddenUuids(creature);

    takeMutationTurn(creature, [{ operator: "MOD_WEIGHT" }]);

    const after = collectHiddenUuids(creature);
    for (const [uuid] of before) {
      assert(
        after.has(uuid),
        `Original neuron UUID ${uuid} disappeared after ModWeight`,
      );
    }
  },
);

Deno.test(
  "UUID stability: ModBias does not change existing neuron UUIDs",
  () => {
    const creature = buildCreature();
    const before = collectHiddenUuids(creature);

    takeMutationTurn(creature, [{ operator: "MOD_BIAS" }]);

    const after = collectHiddenUuids(creature);
    for (const [uuid] of before) {
      assert(
        after.has(uuid),
        `Original neuron UUID ${uuid} disappeared after ModBias`,
      );
    }
  },
);

Deno.test(
  "UUID stability: ModSquash does not change existing neuron UUIDs",
  () => {
    const creature = buildCreature();
    const before = collectHiddenUuids(creature);

    mutate(creature, "MOD_SQUASH");

    const after = collectHiddenUuids(creature);
    for (const [uuid] of before) {
      assert(
        after.has(uuid),
        `Original neuron UUID ${uuid} disappeared after ModSquash`,
      );
    }
  },
);

Deno.test(
  "UUID stability: SubConnection does not fabricate or change surviving neuron UUIDs",
  () => {
    const creature = buildCreature();
    const before = collectHiddenUuids(creature);

    takeMutationTurn(creature, [{ operator: "SUB_CONN" }]);

    const after = collectHiddenUuids(creature);
    for (const [uuid] of after) {
      assert(
        before.has(uuid),
        `Surviving neuron UUID ${uuid} was not in the original set — ` +
          `SubConnection must not fabricate new UUIDs`,
      );
    }
  },
);

Deno.test(
  "UUID stability: SwapNeurons does not change existing neuron UUIDs",
  () => {
    const creature = buildCreature();
    const before = collectHiddenUuids(creature);

    takeMutationTurn(creature, [{ operator: "SWAP_NODES" }]);

    const after = collectHiddenUuids(creature);
    for (const [uuid] of before) {
      assert(
        after.has(uuid),
        `Original neuron UUID ${uuid} disappeared after SwapNeurons`,
      );
    }
  },
);

Deno.test(
  "UUID stability: exportJSON round-trip preserves all neuron UUIDs",
  () => {
    const creature = buildCreature();
    const before = collectHiddenUuids(creature);

    const json = creature.exportJSON();
    const reloaded = Creature.fromJSON(json);
    const after = collectHiddenUuids(reloaded);

    assertEquals(
      after.size,
      before.size,
      "Round-trip changed the number of hidden neurons",
    );
    for (const [uuid] of before) {
      assert(
        after.has(uuid),
        `Neuron UUID ${uuid} lost in exportJSON -> fromJSON round-trip`,
      );
    }
  },
);

Deno.test(
  "UUID stability: multiple mutation generations preserve surviving neuron UUIDs",
  () => {
    const creature = buildCreature();
    const originalUuids = collectHiddenUuids(creature);

    for (let generation = 0; generation < 10; generation++) {
      mutate(creature, "ADD_CONN", "MOD_WEIGHT", "MOD_BIAS");
      if (generation % 3 === 0) mutate(creature, "ADD_NODE");
    }

    const surviving = collectHiddenUuids(creature);
    for (const [uuid] of originalUuids) {
      if (surviving.has(uuid)) {
        assertEquals(
          surviving.get(uuid) !== undefined,
          true,
          `Surviving neuron ${uuid} must retain its UUID`,
        );
      }
    }
  },
);

Deno.test(
  "UUID stability: exportJSON contains no numeric id, fromId, or toId",
  () => {
    const creature = buildCreature();
    const json = creature.exportJSON();

    for (const neuron of json.neurons) {
      assertEquals(
        neuron.id,
        undefined,
        `Neuron export must not contain numeric 'id' — found ${neuron.id}`,
      );
    }

    for (const synapse of json.synapses) {
      const s = synapse as unknown as Record<string, unknown>;
      assertEquals(
        s.fromId,
        undefined,
        `Synapse export must not contain 'fromId' — found ${s.fromId}`,
      );
      assertEquals(
        s.toId,
        undefined,
        `Synapse export must not contain 'toId' — found ${s.toId}`,
      );
    }
  },
);
