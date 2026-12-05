/**
 * Re-exports from focused compact utility modules.
 *
 * This file maintains backward compatibility by re-exporting all public
 * symbols from the decomposed modules:
 * - OrphanedNeuronCleanup.ts — canonical orphan/removal adapters
 * - SynapsePruning.ts — canonical duplicate synapse adapter
 * - MemeticCleanup.ts — memetic data cleanup for removed structures
 * - CloneCreatureExport.ts — fast shallow clone of a CreatureExport
 */

export { cloneCreatureExport } from "@compact/CloneCreatureExport.ts";

export {
  cleanupOrphanedNeurons,
  cleanupOrphanedNeuronsInCreature,
  COMPACT_UNITY_SLOT_TAG,
  removeHiddenNeuron,
} from "@compact/OrphanedNeuronCleanup.ts";
export type { CleanupOrphanedResult } from "@compact/OrphanedNeuronCleanup.ts";

export {
  mergeDuplicateSynapses,
  mergeDuplicateSynapsesInCreature,
} from "@compact/SynapsePruning.ts";
export type { MergeDuplicateSynapsesResult } from "@compact/SynapsePruning.ts";

export {
  cleanupMemeticForRemovedNeuron,
  cleanupMemeticForRemovedSynapse,
  pruneOrphanMemeticReferences,
} from "@compact/MemeticCleanup.ts";
