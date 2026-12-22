import type {
  CandidateHarmfulNeuron,
  CandidateNeuron,
  CandidateSquash,
  CandidateSynapse,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { RecordCoverageReport } from "@architecture/ErrorGuidedStructuralEvolution/RecordCoverage.ts";
import type { RustRemovalCandidate } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import type {
  CoordinatedStructuralCandidate,
  RemoveNeuronCompensationData,
} from "@architecture/ErrorGuidedStructuralEvolution/CoordinatedStructuralCandidate.ts";

/**
 * Candidate for removal based on low-impact + high-error analysis.
 * Unlike CandidateHarmfulNeuron (which uses error > 1e10 threshold),
 * these are identified by impact < 0.01 AND error > average.
 */
export interface RemovalCandidate {
  neuronUuid: string;
  totalError: number;
  impact: number;
  reason: string;
  /**
   * Mean activation of the removed neuron across the discovery dataset.
   * Used for bias compensation during ablation so downstream neurons preserve
   * their average pre-activation value.
   */
  meanActivation?: number;
  /**
   * Optional diagnostic comment emitted by the Rust discovery engine.
   * This must not affect ranking/selection logic.
   */
  comment?: string;
  /**
   * Variance-aware compensation emitted by NEAT-AI-Discovery (#1559/#1623).
   * When present, the applier consumes it instead of the mean-only bias fold
   * (Issue #1691). Absent for older Discovery builds — the applier then falls
   * back to the mean-only fold unchanged.
   */
  compensation?: RemoveNeuronCompensationData;
}

/**
 * Convert Rust removal candidate to local format.
 */
export function fromRustRemovalCandidate(
  rust: RustRemovalCandidate,
): RemovalCandidate {
  return {
    neuronUuid: rust.neuronUuid,
    totalError: rust.totalError,
    impact: rust.impact,
    reason: rust.reason,
    meanActivation: rust.meanActivation,
    comment: rust.comment,
    compensation: rust.compensation,
  };
}

/**
 * What the discovery analysis phase actually did.
 */
export type DiscoveryAnalysisOutcome =
  | "completed"
  | "heap-aborted"
  | "stalled"
  | "analysis-timeout"
  | "skipped-max-neurons"
  | "native-analysis-unavailable"
  | "native-analysis-partial"
  | "skipped-discovery-unavailable"
  | "skipped-recording-failed"
  | "skipped-record-coverage"
  | "skipped-heap-critical";

export interface DiscoverResult {
  ID: string;
  /**
   * What the analysis phase actually did. `completed` is the only value that
   * is evidence a search ran to the end; every other value means the search
   * was skipped or cut short. Absent on results from older versions.
   */
  analysisOutcome?: DiscoveryAnalysisOutcome;
  /**
   * What the record phase achieved. Present only on a
   * `skipped-record-coverage` result (GRQ #5914).
   */
  recordCoverage?: RecordCoverageReport;
  addHelpfulSynapses: CandidateSynapse[] | undefined;
  addHelpfulNeurons: CandidateNeuron[] | undefined;
  /** Grouped candidates with an ordered `operations[]` list. */
  coordinatedStructuralCandidates?:
    | CoordinatedStructuralCandidate[]
    | undefined;
  removeHarmfulSynapse: CandidateSynapse | undefined;
  removeHarmfulNeurons: CandidateHarmfulNeuron[] | undefined;
  /** Low-impact neurons flagged for removal (from Rust focus ranking). */
  removalCandidates: RemovalCandidate[] | undefined;

  candidateSquashes: CandidateSquash[] | undefined;
  reScoringTime?: number; // Time spent re-scoring candidates (ms)

  /**
   * Issue #2737: Set to `true` when `DataRecorder.recordFiles()` aborted at the
   * analysis-extension boundary because the V8 heap was at MemoryMonitor
   * CRITICAL pressure. When `true`, every candidate field above is `undefined`
   * — the analysis loop never ran — but the empty result still carries this
   * structured signal so the upstream training event pipeline can surface a
   * `"heap_critical_skip"` outcome instead of silently reporting
   * `"no_change"`.
   *
   * Consumers should treat `heapAbortedAtExtensionBoundary === true` as
   * evidence that structural search was prevented by memory pressure, not as
   * evidence that no structural improvement exists.
   */
  heapAbortedAtExtensionBoundary?: boolean;

  /**
   * Issue #3072: Set to `true` by the Rust discovery engine (NEAT-AI-Discovery
   * #1423) when novelty escalation is active for a plateaued creature. While
   * active, the TypeScript candidate filter bypasses the failure cache for the
   * top-K candidates so a plateaued creature is not starved of all candidates.
   */
  noveltyEscalationActive?: boolean;

  /**
   * Issue #3072: Set to `true` by the Rust discovery engine when the creature
   * drought alarm has fired (no accepted candidates for an extended period).
   * Treated identically to `noveltyEscalationActive` for failure-cache bypass.
   */
  creatureDroughtAlarm?: boolean;
}
