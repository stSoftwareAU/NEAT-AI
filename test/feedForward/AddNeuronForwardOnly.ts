import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { takeMutationTurn } from "@mutate/MutationTurn.ts";

/**
 * Regression coverage: forward-only creatures must not gain recurrent connections
 * (self-loops or feedback/backward connections) during structural mutations.
 */
Deno.test("Forward-only: AddNeuron does not introduce recurrent connections", () => {
  const creature = new Creature(2, 1, { layers: [{ count: 2 }] });
  creature.forwardOnly = true;
  creature.validate({ forwardOnly: true });

  const beforeNeurons = creature.neurons.length;
  const beforeSynapses = creature.synapses.length;

  const { changed } = takeMutationTurn(creature, [{ operator: "ADD_NODE" }]);

  assertEquals(changed, true);
  assertEquals(creature.neurons.length, beforeNeurons + 1);
  assert(
    creature.synapses.length > beforeSynapses,
    `Expected more synapses after AddNeuron (before=${beforeSynapses}, after=${creature.synapses.length})`,
  );

  // This is the hard invariant we care about.
  creature.validate({ forwardOnly: true });
});
