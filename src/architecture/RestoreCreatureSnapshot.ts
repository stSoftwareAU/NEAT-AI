/**
 * @module
 *
 * Restores a creature in place from a pre-mutation snapshot. Shared by the
 * `Mutator` revert path (Issue #2200) and the frozen-structure guard in
 * `AbstractMutationOperator` (Issue #4260), so there is one owner.
 */
import type { TagInterface } from "@stsoftware/tags/mod";
import type { Creature } from "@creature";
import { Neuron } from "@architecture/Neuron.ts";

/**
 * Issue #2200: Reverts a creature to its pre-mutation snapshot state.
 * Restores neurons, synapses, and key properties from the snapshot.
 *
 * @param creature - The creature to restore in place.
 * @param snapshot - The snapshot (typically a `shallowClone()`) to restore from.
 */
export function restoreCreatureFromSnapshot(
  creature: Creature,
  snapshot: Creature,
): void {
  // Restore neurons — create fresh instances so neuron.creature points to
  // `creature`, not to the snapshot. The `creature` property is readonly, so we
  // cannot reassign it on existing neuron objects (Issue #2644).
  creature.neurons.length = 0;
  for (let i = 0; i < snapshot.neurons.length; i++) {
    const src = snapshot.neurons[i];
    let n: Neuron;
    if (src.type === "input") {
      n = new Neuron(src.id, "input", 0, creature);
    } else {
      n = new Neuron(
        src.id,
        src.type,
        src.bias,
        creature,
        src.squash,
        src.uuid,
      );
      if (src.frozen) n.frozen = true;
    }
    n.index = i;
    const srcTags = src.tags as TagInterface[] | undefined;
    if (srcTags) {
      (n as { tags: TagInterface[] | undefined }).tags = [...srcTags];
    }
    creature.neurons.push(n);
  }

  // Restore synapses array
  creature.synapses.length = 0;
  for (const synapse of snapshot.synapses) {
    creature.synapses.push(synapse);
  }

  // Restore key properties
  creature.score = snapshot.score;
  creature.memetic = snapshot.memetic;
  creature.uuid = snapshot.uuid;
  creature.forwardOnly = snapshot.forwardOnly;

  // Issue #4260: topology caches describe the structure that was just undone.
  creature.clearCache();
  creature.clearState();
  creature.state.preparedNeurons = false;
}
