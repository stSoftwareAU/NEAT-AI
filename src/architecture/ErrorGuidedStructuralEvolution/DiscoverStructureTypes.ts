/**
 * Types and interfaces for the Error-Guided Structural Evolution discovery system.
 *
 * These are the candidates that the analysis finds.
 */

import type { RemoveNeuronCompensationData } from "@architecture/ErrorGuidedStructuralEvolution/CoordinatedStructuralCandidate.ts";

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
