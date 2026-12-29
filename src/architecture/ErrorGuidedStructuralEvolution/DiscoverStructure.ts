/**
 * Error-Driven Structural Discovery coordinator.
 *
 * Issue #1472: Refactored from ~3,857 lines into focused modules.
 * Issue #1597: Further split into inheritance chain:
 *   DiscoverStructureBase → Recording → Analysis → DiscoverStructure
 *
 * This file is the end of that chain and re-exports the types.
 *
 * @see docs/DISCOVERY_GUIDE.md for complete workflow documentation
 */

import type { RemovalCandidate } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import { DiscoverStructureAnalysis } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureAnalysis.ts";

export {
  DEFAULT_RUST_FLUSH_BYTES,
  DEFAULT_RUST_FLUSH_RECORDS,
} from "@architecture/ErrorGuidedStructuralEvolution/constants.ts";

// Re-export all types from DiscoverStructureTypes for backward compatibility
export type {
  BinaryRecordIndices,
  CandidateAnalysisBundle,
  CandidateHarmfulNeuron,
  CandidateNeuron,
  CandidateSquash,
  CandidateSynapse,
  DiscoverRecord,
  DiscoverStructureOptions,
  FocusSelectionSummaryEntry,
  LowImpactNeuron,
  NeuronErrorInfo,
  NeuronImpactInfo,
  NeuronScanStats,
  NeuronStats,
  RustFlushAggregation,
  RustFlushDiagnostics,
  RustFlushMetrics,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
export type {
  FocusNeuronCandidate,
  FocusSelectionAnalysis,
  FocusSelectionMode,
  FocusSelectionSummary,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";

export type { DiscoverStructureDeps } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureBase.ts";

/**
 * Implements Error-Driven Structural Discovery, analysing neuron activations and errors
 * to identify beneficial structural changes (new synapses, neuron removal, activation changes).
 *
 * Designed for continuous incremental improvement through repeated runs across multiple machines.
 * Typical improvements are 0.5-3% per iteration, compounding over time.
 *
 * @see docs/DISCOVERY_GUIDE.md for complete workflow documentation
 */
export class DiscoverStructure extends DiscoverStructureAnalysis {
  public getRemovalCandidates(): RemovalCandidate[] | undefined {
    return this.cachedRemovalCandidates;
  }
}
