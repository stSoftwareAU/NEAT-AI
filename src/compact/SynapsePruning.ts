import { hasDuplicateSynapsesIndexed } from "@wasm/WasmSynapsePreflight.ts";
import { synapseRoleRank } from "@architecture/SynapseKey.ts";
/**
 * Thin adapters to core's narrow duplicate-synapse operation.
 * The canonical engine owns role-aware grouping, weights and metadata unions;
 * TypeScript only converts wire UUIDs and live runtime indices.
 */
import { normaliseCreatureExport } from "@architecture/NormaliseCreatureExport.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { Creature } from "@creature";
import {
  applyCoreGraph,
  exportCoreGraph,
  runCoreGraphOperation,
} from "./CoreGraphAdapter.ts";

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
  const from = new Uint32Array(host.synapses.length);
  const to = new Uint32Array(host.synapses.length);
  const roles = new Uint8Array(host.synapses.length);
  let representable = true;
  for (let index = 0; index < host.synapses.length; index++) {
    const edge = host.synapses[index];
    if (
      !Number.isInteger(edge.from) || edge.from < 0 ||
      edge.from > 0xFFFF_FFFF ||
      !Number.isInteger(edge.to) || edge.to < 0 || edge.to > 0xFFFF_FFFF
    ) {
      representable = false;
      break;
    }
    from[index] = edge.from;
    to[index] = edge.to;
    roles[index] = synapseRoleRank(edge.type);
  }
  if (representable) {
    const ifTargets = Uint32Array.from(
      host.neurons.flatMap((neuron, index) =>
        neuron.squash === "IF" ? [index] : []
      ),
    );
    if (!hasDuplicateSynapsesIndexed(from, to, roles, ifTargets)) return 0;
  }
  // Non-u32 representations still use the same Rust merger via UUID transport.
  const result = runCoreGraphOperation(
    exportCoreGraph(host),
    { mode: "mergeDuplicates" },
  );
  if (result.merged! > 0) applyCoreGraph(host, result.creature);
  return result.merged!;
}
