import type { NeatConfig } from "@config/NeatConfig.ts";

/**
 * The settings that decide how two parents are crossed. All are required, so
 * that no way of breeding can leave one out (Issue #4607).
 */
export interface CrossoverOptions {
  /** See {@link NeatConfig.geneticCompatibilityThreshold}. */
  geneticCompatibilityThreshold: number;
  /** See {@link NeatConfig.interSpeciesCrossoverThreshold}. */
  interSpeciesCrossoverThreshold: number;
  /** Whether the child is forward-only. */
  forwardOnly: boolean;
}

/** How a run with this configuration crosses its parents. */
export function crossoverOptions(config: NeatConfig): CrossoverOptions {
  return {
    geneticCompatibilityThreshold: config.geneticCompatibilityThreshold,
    interSpeciesCrossoverThreshold: config.interSpeciesCrossoverThreshold,
    forwardOnly: config.feedbackLoop !== true,
  };
}
