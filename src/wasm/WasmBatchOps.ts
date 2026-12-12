/**
 * WasmBatchOps.ts — Batch APIs for amortising WASM boundary crossing overhead.
 *
 * Issue #1960: Groups multiple topology operations into single WASM calls
 * to reduce the per-operation boundary crossing cost (~100-500 ns per call).
 *
 * Provides `validateTopologyBatch`, which validates multiple creature
 * topologies. It tries the WASM batch implementation first; if that is not
 * available, it validates each topology on its own. The batch weight and bias
 * calculations went with the TypeScript backpropagation (Issue #4240).
 */

import type { TypedTopology } from "@architecture/TypedTopology.ts";
import { getValidateTopologyBatchFn } from "@wasm/WasmModuleLoader.ts";
import {
  TOPOLOGY_VALID,
  type TopologyValidationResult,
  validateTopology,
} from "@wasm/WasmTopologyOps.ts";

// ===========================================================================
// Batch Topology Validation
// ===========================================================================

/**
 * Issue #1960 — Validate multiple creature topologies in a single batch.
 *
 * Uses a dedicated WASM batch function when available to amortise the
 * boundary crossing cost across all topologies. Falls back to calling
 * validateTopology individually for each topology.
 *
 * Issue #3873: the batch export is still pair-only (`validate_topology_batch`).
 * A topology that repeats an ordered `(from, to)` pair with different roles
 * (legal into an `IF` target) would be rejected there, so those snapshots take
 * the typed per-topology path instead.
 *
 * @param topologies Array of TypedTopology snapshots to validate
 * @returns Array of TopologyValidationResult, one per topology
 */
export function validateTopologyBatch(
  topologies: TypedTopology[],
): TopologyValidationResult[] {
  if (topologies.length === 0) return [];

  const wasmBatchFn = getValidateTopologyBatchFn();
  if (wasmBatchFn && !topologies.some(hasRepeatedPair)) {
    return validateTopologyBatchWasm(topologies, wasmBatchFn);
  }

  // Typed per-topology path: either WASM batch is unavailable, or a snapshot
  // repeats an ordered pair (Issue #3873) and the pair-only batch would lie.
  return topologies.map((topo) => validateTopology(topo));
}

/** True when two synapses share `(from, to)` and differ only by role. */
function hasRepeatedPair(topology: TypedTopology): boolean {
  for (let i = 1; i < topology.numSynapses; i++) {
    if (
      topology.fromIndices[i] === topology.fromIndices[i - 1] &&
      topology.toIndices[i] === topology.toIndices[i - 1]
    ) {
      return true;
    }
  }
  return false;
}

/**
 * WASM batch topology validation implementation.
 * Concatenates all from/to indices and calls WASM once.
 */
function validateTopologyBatchWasm(
  topologies: TypedTopology[],
  wasmFn: (
    allFrom: Uint32Array,
    allTo: Uint32Array,
    lengths: Uint32Array,
  ) => Int32Array,
): TopologyValidationResult[] {
  // Calculate total synapse count
  let totalSynapses = 0;
  for (const topo of topologies) {
    totalSynapses += topo.numSynapses;
  }

  // Concatenate all from/to indices
  const allFrom = new Uint32Array(totalSynapses);
  const allTo = new Uint32Array(totalSynapses);
  const lengths = new Uint32Array(topologies.length);

  let offset = 0;
  for (let i = 0; i < topologies.length; i++) {
    const topo = topologies[i];
    allFrom.set(topo.fromIndices, offset);
    allTo.set(topo.toIndices, offset);
    lengths[i] = topo.numSynapses;
    offset += topo.numSynapses;
  }

  // Single WASM call for all topologies
  const flat = wasmFn(allFrom, allTo, lengths);

  // Unpack results: 2 i32 per topology [errorCode, synapseIndex]
  const results: TopologyValidationResult[] = new Array(topologies.length);
  for (let i = 0; i < topologies.length; i++) {
    const errorCode = flat[i * 2];
    results[i] = {
      valid: errorCode === TOPOLOGY_VALID,
      errorCode,
      synapseIndex: flat[i * 2 + 1],
    };
  }

  return results;
}
