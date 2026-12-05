/**
 * Thin adapters to core's narrow duplicate-synapse operation.
 * The canonical engine owns role-aware grouping, weights and metadata unions;
 * TypeScript only converts wire UUIDs and live runtime indices.
 */
import { normaliseCreatureExport } from "@architecture/NormaliseCreatureExport.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { Creature } from "@creature";
import { CreatureExportBuilder } from "@utils/CreatureExportBuilder.ts";
import { applyCoreGraph, runCoreGraphOperation } from "./CoreGraphAdapter.ts";

export interface MergeDuplicateSynapsesResult {
  merged: number;
}

/**
 * Merge duplicate synapses by summing weights and removing duplicates. the canonical engine also unifies role metadata.
 *
 * Issue #3873: what counts as a duplicate depends on the target. Every squash
 * but `IF` sums its inward synapses regardless of role, so a repeated
 * `(from, to)` there is one synapse with the summed weight. An `IF` neuron
 * keeps a separate sum per role, so its duplicates are only exact
 * `(from, to, type)` repeats — merging a `positive` into a `negative` would
 * change what the creature computes.
 *
 * Use on **export JSON** when ingesting legacy data outside `loadFrom`, or as
 * an idempotent pre-pass before `Creature.fromJSON`. `loadFrom` also merges
 * duplicate runtime synapses for forward-only creatures (Issue #2086 /
 * GRQ-25). `creatureValidate` and `Creature.fix()` still treat duplicate rows as
 * an error if they reach a live creature without merging.
 *
 * @param creatureExport - The CreatureExport to update (modified in place).
 * @returns Count of duplicates merged (number of removed synapses).
 */
export function mergeDuplicateSynapses(
  creatureExport: CreatureExport,
): MergeDuplicateSynapsesResult {
  normaliseCreatureExport(creatureExport);
  const result = runCoreGraphOperation(creatureExport, {
    mode: "mergeDuplicates",
  });
  if (result.merged! > 0) {
    creatureExport.synapses = result.creature.synapses;
    delete creatureExport.memetic;
  }
  return { merged: result.merged! };
}

/**
 * Merge duplicate synapse rows that share the same runtime key, summing weights
 * and unifying `type` / tags — same semantics as
 * {@link mergeDuplicateSynapses} on export JSON (Issue #2086).
 *
 * Issue #3873: the key is `(from, to)` for every target but an `IF` neuron,
 * whose per-role sums make two roles from one source two distinct synapses.
 *
 * Used by `loadFrom` when ingesting corrupt forward-only wire payloads so
 * `fix()`'s duplicate check is not required before validation.
 */
export function mergeDuplicateSynapsesInCreature(host: Creature): number {
  const result = runCoreGraphOperation(
    new CreatureExportBuilder(host).build(),
    { mode: "mergeDuplicates" },
  );
  if (result.merged! > 0) applyCoreGraph(host, result.creature);
  return result.merged!;
}
