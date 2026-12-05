import { applyCoreGraph, runCoreGraphOperation } from "./CoreGraphAdapter.ts";
import { neuronUuid } from "@neuron/NeuronSerialization.ts";
import { assert } from "@std/assert";
import type { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { assertForwardOnlyTopologyAfterBulkRemap } from "@architecture/ForwardOnlySynapseGuard.ts";
import { CreatureExportBuilder } from "@utils/CreatureExportBuilder.ts";

/**
 * Up to three compact-unused unity constants (slots 0..2). Resolved by this tag
 * on the neuron. Core reports the reserved slot; callers retain stable wire
 * UUIDs and allocate runtime indices when loading the returned graph.
 */
export const COMPACT_UNITY_SLOT_TAG = "compact-unity-slot";

/**
 * Result of cleaning up orphaned neurons.
 */
export interface CleanupOrphanedResult {
  /** Number of neurons removed. */
  removed: number;
  /** Number of hidden neurons converted to constants. */
  converted: number;
}

/**
 *  Removes a node from the creature
 */
export function removeHiddenNeuron(creature: Creature, indx: number) {
  const neuron = creature.neurons[indx];
  assert(
    neuron && (neuron.type === "hidden" || neuron.type === "constant"),
    "Node must be a 'constant' or 'hidden' type",
  );
  const result = runCoreGraphOperation(
    new CreatureExportBuilder(creature).build(),
    {
      mode: "removeHidden",
      neuronUUID: neuronUuid(neuron),
    },
  );
  applyCoreGraph(creature, result.creature);
  delete creature.memetic;
  assertForwardOnlyTopologyAfterBulkRemap(creature, "removeHiddenNeuron");
}

/**
 * Cleans up orphaned neurons from a CreatureExport.
 *
 * This function handles two types of orphaned neurons:
 * 1. Hidden/constant neurons with no outward connections - these are removed
 * 2. Hidden neurons with no inward connections but with outward connections -
 *    these are converted to constants. The converted constant keeps the
 *    neuron's uuid (Issue #4071).
 *
 * This can occur when a neuron is removed and other neurons that only
 * connected to/from it are left dangling.
 *
 * This function modifies the CreatureExport in place. The cleanup is performed
 * iteratively until no more orphaned neurons are found (cascade removal).
 *
 * Also cleans up memetic data references to removed neurons.
 *
 * @param creatureExport - The CreatureExport to clean up (modified in place).
 * @returns The cleanup result with counts of removed and converted neurons.
 */
export function cleanupOrphanedNeurons(
  creatureExport: CreatureExport,
): CleanupOrphanedResult {
  const result = runCoreGraphOperation(creatureExport, {
    mode: "cleanupOrphans",
  });
  creatureExport.neurons = result.creature.neurons;
  creatureExport.synapses = result.creature.synapses;
  if (result.removed! > 0) delete creatureExport.memetic;
  return { removed: result.removed!, converted: result.converted! };
}

/**
 * Cleans up orphaned neurons from a live Creature instance.
 *
 * This is a convenience wrapper that exports the creature to JSON (without
 * validation, to allow intermediate invalid states), calls cleanupOrphanedNeurons,
 * and reloads the creature if any modifications were made.
 *
 * This function handles:
 * 1. Converting hidden neurons with no inward connections to constants
 * 2. Removing hidden/constant neurons with no outward connections
 *
 * @param creature - The Creature to clean up (modified in place).
 * @returns The cleanup result with counts of removed and converted neurons.
 */
export function cleanupOrphanedNeuronsInCreature(
  creature: Creature,
): CleanupOrphanedResult {
  const result = runCoreGraphOperation(
    new CreatureExportBuilder(creature).build(),
    { mode: "cleanupOrphans" },
  );
  if (result.removed! > 0 || result.converted! > 0) {
    applyCoreGraph(creature, result.creature);
  }
  if (result.removed! > 0) delete creature.memetic;
  return { removed: result.removed!, converted: result.converted! };
}
