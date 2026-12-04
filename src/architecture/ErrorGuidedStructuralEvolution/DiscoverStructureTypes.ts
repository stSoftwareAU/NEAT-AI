/**
 * Types and interfaces for the Error-Guided Structural Evolution discovery system.
 *
 * This module contains all type definitions shared across the discovery pipeline:
 * recording, analysis, focus selection, and application phases.
 */

import type { RustRecordBatchStats } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import type {
  CoordinatedStructuralCandidate,
  RemoveNeuronCompensationData,
} from "@architecture/ErrorGuidedStructuralEvolution/CoordinatedStructuralCandidate.ts";
import type { TaskDescriptor } from "@costs/CostTaskDescriptor.ts";
import type { RequiredMemoryConfig } from "@config/MemoryConfig.ts";

export interface DiscoverRecord {
  activation: number;
  errors: number[];
  value?: number;
}

/**
 * Tracks which binary file records were selected during discovery.
 * Maps binary file paths to arrays of record indices.
 */
export interface BinaryRecordIndices {
  [binaryFile: string]: number[];
}

/**
 * Represents a potential new synapse and the associated metrics calculated during discovery.
 */
export interface NeuronStats {
  meanError: number;
  errorVariance: number;
  meanActivation: number;
  activationVariance: number;
  errorSpikeCount: number;
  activationSpikeCount: number;
  activationMin: number;
  activationMax: number;
}

/**
 * Represents a synapse candidate proposed during discovery.
 *
 * As of Rust v0.2.0, this interface uses creature-level metrics:
 * - targetNeuronImpact: 0.0-1.0, where output neurons = 1.0
 * - expectedCreatureErrorReduction: creature-level error reduction
 * - expectedCreatureScoreGain: creature-level score improvement
 *
 * These values are already scaled by the neuron's impact on creature output,
 * so TypeScript should NOT apply additional scaling.
 */
export interface CandidateSynapse {
  /** Stable wire-format source endpoint (`input-N` / `output-N` / hidden uuid). */
  fromNeuronUuid: string;
  /** Stable wire-format destination endpoint. */
  toNeuronUuid: string;
  weight: number;
  targetNeuronImpact: number;
  expectedCreatureErrorReduction: number;
  expectedCreatureScoreGain: number;
  improvedCount: number;
  totalCount: number;
  /**
   * Optional diagnostic comment (primarily surfaced from Rust candidates).
   * This must not affect ranking/selection logic.
   */
  comment?: string;
  targetNeuronStats?: NeuronStats;
}

/**
 * Represents a squash (activation function) change candidate.
 *
 * As of Rust v0.2.0, this interface uses creature-level metrics:
 * - expectedCreatureScoreGain: creature-level score improvement
 *
 * Note: Squash changes don't have targetNeuronImpact as they modify
 * existing neurons rather than adding new connections.
 */
export interface CandidateSquash {
  neuronUuid: string;
  previousSquash: string;
  squash: string;
  expectedCreatureScoreGain: number;
  improvedError: number;
  currentError: number;
  /**
   * Optional diagnostic comment (primarily for Rust experiments/telemetry).
   * This must not affect ranking/selection logic.
   */
  comment?: string;
}

/**
 * Represents a neuron candidate proposed during discovery.
 *
 * As of Rust v0.2.0, this interface uses creature-level metrics:
 * - targetNeuronImpact: 0.0-1.0, where output neurons = 1.0
 * - expectedCreatureErrorReduction: creature-level error reduction
 * - expectedCreatureScoreGain: creature-level score improvement
 *
 * These values are already scaled by the neuron's impact on creature output,
 * so TypeScript should NOT apply additional scaling.
 */
export interface CandidateNeuron {
  /** Stable wire-format source endpoint (`input-N` / `output-N` / hidden uuid). */
  fromNeuronUuid: string;
  /** Stable wire-format destination endpoint. */
  toNeuronUuid: string;
  incomingWeight: number;
  outgoingWeight: number;
  squash: string;
  bias: number;
  targetNeuronImpact: number;
  expectedCreatureErrorReduction: number;
  expectedCreatureScoreGain: number;
  improvedCount: number;
  totalCount: number;
  /**
   * Optional diagnostic comment (primarily surfaced from Rust candidates).
   * This must not affect ranking/selection logic.
   */
  comment?: string;
  targetNeuronStats?: NeuronStats;
}

/**
 * Represents a neuron identified as harmful (high error contribution).
 *
 * As of Rust v0.2.0, uses creature-level metrics:
 * - expectedCreatureScoreGain: expected score improvement from removal
 */
export interface CandidateHarmfulNeuron {
  neuronUuid: string;
  errorMagnitude: number;
  expectedCreatureScoreGain: number;
  sampleCount: number;
  averageActivation: number; // Average activation across all samples for efficient bias adjustment
  /**
   * Optional diagnostic comment (primarily for Rust experiments/telemetry).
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

export interface CandidateAnalysisBundle {
  helpfulSynapses?: CandidateSynapse[];
  harmfulSynapse?: CandidateSynapse;
  helpfulNeurons?: CandidateNeuron[];
  coordinatedStructuralCandidates?: CoordinatedStructuralCandidate[];
  /**
   * Optional metadata returned by NEAT-AI-Discovery for the synapse analysis path.
   * Used for logging only.
   */
  synapseMetadata?: { candidatesFound: number; candidatesReturned: number };
  /**
   * Optional metadata returned by NEAT-AI-Discovery for the neuron analysis path.
   * Used for logging only.
   */
  neuronMetadata?: { candidatesFound: number; candidatesReturned: number };
}

export type FocusSelectionMode =
  | "weighted"
  | "forced"
  | "all"
  | "random"
  | "round-robin";

export interface FocusSelectionSummaryEntry {
  id: number;
  weight?: number;
}

export interface FocusSelectionSummary {
  key: string;
  mode: FocusSelectionMode;
  reason: string;
  neurons: FocusSelectionSummaryEntry[];
  totalWeight?: number;
  /**
   * Share of the (diversity-floored) roulette weight held by the single
   * heaviest neuron, in `[0, 1]` (Issue #3074). A value near 1 means one
   * neuron dominates the wheel and the nominally-distinct focus neurons
   * collapse onto one target; the diversity floor keeps this well below 1 on
   * plateaued networks.
   */
  weightConcentrationRatio?: number;
}

export interface NeuronScanStats {
  processed: number;
  total: number;
  timedOut: boolean;
  durationMs: number;
}

/**
 * Detailed neuron focus candidate for JSON analysis output.
 * Includes all metrics needed to understand neuron selection and potential.
 */
export interface FocusNeuronCandidate {
  neuronId: number;
  totalError: number;
  impact: number;
  potentialErrorReduction: number;
  activationAffectPct: number;
  weightedScore: number;
  selected: boolean;
}

/**
 * Low-impact neuron candidate for potential removal.
 * These neurons contribute little to outputs and might be pruned.
 */
export interface LowImpactNeuron {
  neuronId: number;
  impact: number;
  activationAffectPct: number;
  totalError: number;
  reason: string;
}

/**
 * Complete focus selection analysis for JSON output.
 * Documents all candidates, selection method, and low-impact neurons.
 */
export interface FocusSelectionAnalysis {
  discoveryID: string;
  timestamp: string;
  costOfGrowth: number;
  selectionMethod: string;
  totalCandidates: number;
  selectedCount: number;
  totalWeightedSum: number;
  /**
   * Share of the (diversity-floored) roulette weight held by the single
   * heaviest neuron, in `[0, 1]` (Issue #3074). Acceptance target on
   * plateaued fixtures: `weightConcentrationRatio < 0.5` after the floor.
   */
  weightConcentrationRatio?: number;
  candidates: FocusNeuronCandidate[];
  lowImpactNeurons: LowImpactNeuron[];
  retryNumber?: number;
}

/**
 * Represents a neuron and its total accumulated error for ranking neurons during discovery.
 * Impact measures how much a neuron affects outputs through its outgoing synapse weights.
 */
export interface NeuronErrorInfo {
  id: number;
  totalError: number;
  impact: number;
}

export interface NeuronImpactInfo {
  id: number;
  neuronType: string;
  impact: number;
}

export interface RustFlushMetrics extends RustRecordBatchStats {
  recordsWithNoNeuronData: number;
  recordsWithMismatchedNeuronCount: number;
  recordsWithInputMismatch: number;
  recordsWithOutputMismatch: number;
  missingUuidEntries: number;
  nonFiniteActivationCount: number;
  nonFiniteValueCount: number;
  nonFiniteErrorCount: number;
  firstMissingUuidLocation?: string;
  firstNonFiniteActivationLocation?: string;
  firstNonFiniteValueLocation?: string;
  firstNonFiniteErrorLocation?: string;
}

export interface RustFlushDiagnostics {
  summary: string;
  warnings: string[];
  errors: string[];
  metrics: RustFlushMetrics;
}

export interface RustFlushAggregation {
  expectedInputLength: number;
  expectedOutputLength: number;
  expectedNeuronCount: number;
  metrics: RustFlushMetrics;
}

/**
 * Options for configuring DiscoverStructure behaviour (primarily for debugging/testing).
 */
export interface DiscoverStructureOptions {
  /**
   * Base directory for discovery temporary files.
   * Defaults to `.discovery` in the current working directory.
   */
  baseDirectory?: string;

  /**
   * When true, skips cleanup of temporary files after discovery.
   * Useful for debugging to examine parquet files.
   */
  disableCleanup?: boolean;

  /**
   * When true, skips the record phase if parquet files already exist.
   * Useful for debugging to re-run analysis on existing data.
   */
  skipRecordPhase?: boolean;

  /**
   * Estimated payload size threshold (in bytes) before forcing a Rust flush.
   *
   * Primarily for testing and production tuning; defaults to ~50 MiB.
   */
  rustFlushBytesThreshold?: number;

  /**
   * Structural descriptor of the configured cost (Issue #2785), sent to
   * Discovery on `recordDiscovery` and `analyzeParallel`. When omitted, the
   * neutral `OTHER` descriptor is used.
   */
  taskDescriptor?: TaskDescriptor;

  /**
   * Analysis-phase memory budget in megabytes forwarded to Discovery on
   * `analyze_parallel` (Issue #3432). Omitted or `<= 0` means no Rust-side
   * budget is sent, which is Discovery's "unbounded" mode.
   */
  maxAnalysisMemoryMb?: number;

  /**
   * Memory configuration for the live analysis guard: while a pass runs, host
   * RSS plus isolated GPU child RSS is sampled and a breach cancels the pass.
   * Omitted ⇒ the pass runs unguarded.
   */
  memoryConfig?: RequiredMemoryConfig;
}
