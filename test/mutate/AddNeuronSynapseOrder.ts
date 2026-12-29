import { assert } from "@std/assert";
import { Creature } from "@creature";
import { takeMutationTurn } from "@mutate/MutationTurn.ts";
import { creatureValidate } from "@architecture/CreatureValidate.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

/** Synapses must remain sorted lexicographically by (from, to). */
function isSorted(creature: Creature): boolean {
  for (let i = 1; i < creature.synapses.length; i++) {
    const prev = creature.synapses[i - 1];
    const curr = creature.synapses[i];
    const ordered = prev.from < curr.from ||
      (prev.from === curr.from && prev.to <= curr.to);
    if (!ordered) return false;
  }
  return true;
}

Deno.test("AddNeuron - synapses stay sorted by (from, to) after insertion", () => {
  // Build a moderately dense creature and run many ADD_NODE mutations.
  // The monotonic index remap must preserve sort order with no re-sort.
  const creature = new Creature(6, 2);

  for (let i = 0; i < 60; i++) {
    takeMutationTurn(creature, [{ operator: "ADD_NODE" }]);
    creatureValidate(creature);
    assert(
      isSorted(creature),
      `Synapses lost (from, to) ordering after mutation ${i}`,
    );
  }
});
