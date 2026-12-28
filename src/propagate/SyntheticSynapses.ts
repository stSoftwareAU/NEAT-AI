/**
 * SyntheticSynapses.ts - Generate temporary zero-weight synapses between
 * adjacent layers for dense inter-layer connectivity.
 *
 * Issue #1921 - Creates synthetic synapses to fully connect neurons between
 * adjacent layers, allowing backpropagation to optimise connections that
 * NEAT's evolutionary process may not have discovered.
 *
 * Issue #1924 - Per-target cap prevents combinatorial explosion with
 * production-sized creatures. When adjacent layers are wide (e.g.,
 * 180 x 220 = 39,600 potential pairs), evenly-spaced sampling limits
 * each target neuron to a manageable number of synthetic connections.
 *
 * Issue #4488 - Core chooses the connections; this adds them.
 *
 * Synthetic synapses:
 * - Have zero weight (no initial effect on network output)
 * - Are tracked via returned keys for later cleanup
 * - Skip constant neurons and frozen neurons as targets
 * - Use connectBatch() for efficient bulk insertion
 * - Are capped per target neuron to prevent memory/time blowup
 */

import type { Creature } from "@creature";
import { coreSyntheticConnections } from "@wasm/WasmTrainingSupport.ts";

/**
 * Maximum synthetic synapses per target neuron per layer pair.
 *
 * Prevents combinatorial explosion when adjacent layers are wide.
 * With production-scale creatures (1,000+ neurons), fully connecting
 * adjacent layers of width 200 x 220 would add 44,000 synapses for
 * just one layer pair. This cap keeps the total manageable while
 * still providing dense connectivity for backpropagation to exploit.
 *
 * Issue #1924.
 */
export const DEFAULT_MAX_SYNTHETIC_PER_TARGET = 50;

/** Options for synthetic synapse generation. Issue #1924. */
export interface SyntheticSynapsesOptions {
  /**
   * Maximum synthetic connections per target neuron per layer pair.
   * When the number of available source neurons exceeds this limit,
   * evenly-spaced sampling selects a representative subset.
   * Default: 50.
   */
  maxPerTarget?: number;
}

/** Result of generating synthetic synapses. */
export interface SyntheticSynapsesResult {
  /** Number of synapses added to the creature. */
  addedCount: number;
  /** Set of "from-to" keys identifying which synapses are synthetic. */
  syntheticKeys: Set<string>;
  /**
   * Number of potential connections skipped due to per-target cap.
   * Zero when no capping was needed. Issue #1924.
   */
  skippedCount: number;
}

/**
 * Generate synthetic zero-weight synapses between neuron pairs in
 * adjacent layers.
 *
 * For each pair of adjacent layers (layer N and layer N+1), creates
 * zero-weight synapses from source neurons in layer N to target neurons
 * in layer N+1, skipping connections that already exist, constant neuron
 * targets, and frozen neuron targets.
 *
 * When a target neuron has more potential sources than `maxPerTarget`,
 * evenly-spaced sampling selects a deterministic subset ensuring good
 * coverage across the source layer. Issue #1924.
 *
 * @param creature The creature to add synthetic synapses to (modified in place)
 * @param options Optional configuration for generation limits
 * @returns The count of added synapses, tracking keys, and skipped count
 */
export function generateSyntheticSynapses(
  creature: Creature,
  options?: SyntheticSynapsesOptions,
): SyntheticSynapsesResult {
  const { connections, skipped } = coreSyntheticConnections(
    creature,
    options?.maxPerTarget ?? DEFAULT_MAX_SYNTHETIC_PER_TARGET,
  );

  if (connections.length > 0) {
    creature.connectBatch(
      connections.map(([from, to]) => ({ from, to, weight: 0 })),
    );
  }

  return {
    addedCount: connections.length,
    syntheticKeys: new Set(connections.map(([from, to]) => `${from}-${to}`)),
    skippedCount: skipped,
  };
}
