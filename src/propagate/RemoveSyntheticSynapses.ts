/**
 * RemoveSyntheticSynapses.ts - Prune near-zero synthetic synapses after training.
 *
 * Issue #1922 - After backpropagation, zeroes out synthetic synapses whose
 * weights remain near zero, then delegates to the standard compact function
 * for actual removal, orphan cleanup, and dead subgraph pruning (DRY).
 *
 * Retains synthetic synapses that have been trained to meaningful weights
 * (these become permanent connections).
 *
 * Issue #4394 - A run already past its deadline disconnects the untrained
 * synthetic synapses directly, without compaction.
 */

import type { Creature } from "@creature";
import type { Synapse } from "@architecture/Synapse.ts";
import { selectCompactVariant } from "@compact/CompactVariants.ts";
import { neuronUuid } from "@neuron/NeuronSerialization.ts";
import {
  type CoreCompactProbeSynapse,
  finaliseExactZero,
} from "@wasm/WasmCompactCreature.ts";
import { coreUntrainedConnections } from "@wasm/WasmTrainingSupport.ts";

/**
 * Wire endpoint for a runtime neuron index, matching `Creature.exportJSON()`:
 * inputs are canonical `input-N`, every other neuron answers with its own
 * stable uuid (outputs `output-N`).
 */
function wireUuid(creature: Creature, index: number): string {
  return index < creature.input
    ? `input-${index}`
    : neuronUuid(creature.neurons[index]);
}

/** Result of removing synthetic synapses. */
export interface RemoveSyntheticSynapsesResult {
  /** Number of synthetic synapses zeroed (marked for removal by compact). */
  removed: number;
}

/**
 * The synthetic synapses the optimiser left near zero. Typed synapses (IF
 * condition/positive/negative) are never selected, and a meaningful weight is
 * retained.
 */
function selectUntrainedProbes(
  creature: Creature,
  syntheticKeys: Set<string>,
  threshold: number | undefined,
): Synapse[] {
  const probes = creature.synapses.filter((synapse) =>
    syntheticKeys.has(`${synapse.from}-${synapse.to}`) && !synapse.type
  );
  const weights = Float64Array.from(probes, ({ weight }) => weight);
  return Array.from(
    coreUntrainedConnections(weights, threshold),
    (index) => probes[index],
  );
}

/**
 * Disconnect the untrained synthetic synapses, for a run already past its
 * deadline (Issue #4394). It only undoes edges `generateSyntheticSynapses`
 * inserted, so every original edge remains and no orphan clean-up is needed.
 *
 * @param creature The creature to prune (modified in place)
 * @param syntheticKeys Set of "from-to" keys identifying synthetic synapses
 * @param threshold Maximum absolute weight to disconnect (default: 1e-7)
 */
export function dropSyntheticProbes(
  creature: Creature,
  syntheticKeys: Set<string> | undefined,
  threshold?: number,
): void {
  if (!syntheticKeys || syntheticKeys.size === 0) return;
  const doomed = selectUntrainedProbes(creature, syntheticKeys, threshold);
  if (doomed.length === 0) return;

  creature.disconnectBatch(
    doomed.map(({ from, to }) => ({ from, to })),
  );
  creature.clearState();
  delete creature.uuid;
}

/**
 * Remove synthetic synapses whose weights remain near zero after training.
 *
 * Synthetic synapses that have been trained to non-trivial weights are
 * retained as permanent connections. Near-zero synthetic weights are set
 * to exactly zero, then the standard compact function handles the actual
 * removal, orphan cleanup, and structural tidying (DRY).
 *
 * Safety rules:
 * - Typed synapses (IF condition/positive/negative) are never zeroed
 * - Cascade orphan removal is handled iteratively
 * - Issue #4268: the zeroed edges are caller-marked probes for core's
 *   exact-zero finalisation, so an untrained probe is removed even where the
 *   ordinary last-inbound guard would keep it. Core's aggregate (MINIMUM /
 *   MAXIMUM / MEAN) and IF-role guards still apply.
 *
 * @param creature The creature to prune (modified in place)
 * @param syntheticKeys Set of "from-to" keys identifying synthetic synapses
 * @param threshold Maximum absolute weight to consider "near zero" (default: 1e-7)
 * @returns Count of zeroed synapses
 */
export function removeSyntheticSynapses(
  creature: Creature,
  syntheticKeys: Set<string>,
  threshold?: number,
): RemoveSyntheticSynapsesResult {
  if (syntheticKeys.size === 0) {
    return { removed: 0 };
  }

  // Zero out near-zero synthetic synapse weights so that the standard
  // compact function will remove them along with any resulting orphans. The
  // zeroed edges are also recorded as probes (Issue #4268): they are
  // temporary, and an edge the optimiser left untouched must not survive
  // finalisation even where an ordinary zero prune's guard would keep it.
  const probes: CoreCompactProbeSynapse[] = [];
  const untrained = selectUntrainedProbes(creature, syntheticKeys, threshold);
  for (const synapse of untrained) {
    synapse.weight = 0;
    probes.push({
      fromUUID: wireUuid(creature, synapse.from),
      toUUID: wireUuid(creature, synapse.to),
    });
  }
  const zeroed = untrained.length;

  if (zeroed > 0) {
    // Delegate to the standard compact function for zero-weight synapse
    // removal, orphan cleanup, and dead subgraph pruning (DRY).
    // Issue #3037: select the best of the safe + aggressive compaction
    // candidates (the safe variant is the floor; identical variants dedupe).
    const compacted = selectCompactVariant(creature.compactVariants(false));
    if (compacted) {
      creature.loadFrom(
        compacted.exportJSON(),
        false,
        "compact:removeSynthetic",
      );
    } else {
      // Issue #4268: core refused or answered `noOp`, so the zeroed probes
      // are still there. Core's exact-zero finalisation removes the marked
      // edges that are still at zero (its aggregate and IF-role guards still
      // apply) and runs the fixed-point orphan cleanup. No TS prune logic.
      finaliseExactZero(creature, probes);
    }
  }

  return { removed: zeroed };
}
