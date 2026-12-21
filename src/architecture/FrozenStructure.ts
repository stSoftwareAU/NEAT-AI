/**
 * @module
 *
 * Issue #4260: `frozen` on a neuron and on a synapse stops bias and weight
 * mutation, and structural edits (add/remove synapse, remove neuron, squash
 * change, crossover) must leave a frozen neuron, and every frozen synapse, in
 * place.
 *
 * "In place" means:
 * - a frozen neuron still exists, is still frozen, and keeps its `type`,
 *   `bias`, `squash` and the same **set** of inward synapse keys
 *   `(from wire label, role)`. Weights of its non-frozen inward synapses may
 *   change: that is weight mutation, not structure. Its outward synapses are
 *   not part of it.
 * - a frozen synapse `(from, to, type)` still exists, is still frozen, and
 *   keeps its weight.
 *
 * Issue #4338: that rule is NEAT-AI-core's `check_frozen_structure`, the one
 * copy the family shares. This module only records the creature before an edit
 * and asks core about the creature after it. Identity is the export UUID
 * (`input-N`, `output-N`, or the hidden/constant uuid), never the runtime
 * integer `id`, so the check holds across a reorder of the neuron array.
 */
import type { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { exportJSONUnchecked } from "@creature/CreatureSerialization.ts";
import { coreFrozenStructureViolation } from "@wasm/WasmFrozenStructure.ts";

/** What a creature looked like when its frozen parts were captured. */
export interface FrozenStructure {
  readonly before: CreatureExport;
}

/**
 * Record `creature` for a later {@link findFrozenStructureViolation}.
 *
 * @returns `undefined` when nothing is frozen, so callers can skip all further
 * work with one cheap scan.
 */
export function captureFrozenStructure(
  creature: Creature,
): FrozenStructure | undefined {
  const anyFrozen = creature.neurons.some((n) => n.frozen) ||
    creature.synapses.some((s) => s.frozen);
  if (!anyFrozen) return undefined;
  return { before: exportJSONUnchecked(creature) };
}

/**
 * Check that `creature` still carries everything frozen in `frozen` in place.
 *
 * @param creature - The creature after the edit.
 * @param frozen - What {@link captureFrozenStructure} recorded beforehand.
 * @param options.requirePresent - When `true` (default) a frozen element
 *   missing from `creature` is a violation. When `false` it is not, but one
 *   that is present must still be intact. Crossover uses `false` for the
 *   father, whose frozen parts only matter when the child took them.
 * @returns Core's reason naming the first violated element, or `undefined`
 * when the frozen structure is intact.
 */
export function findFrozenStructureViolation(
  creature: Creature,
  frozen: FrozenStructure,
  options: { requirePresent?: boolean } = {},
): string | undefined {
  return coreFrozenStructureViolation(
    frozen.before,
    exportJSONUnchecked(creature),
    options.requirePresent ?? true,
  );
}
