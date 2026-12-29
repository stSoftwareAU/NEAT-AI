/**
 * Adaptive Tournament Selection Size (Issue #1019)
 *
 * This module provides functions to calculate tournament selection size
 * that scales with population size for better evolution efficiency.
 *
 * The formula balances exploration and exploitation:
 * - Small populations: tournament size is limited by population size
 * - Medium populations: roughly sqrt(population) for balanced pressure
 * - Large populations: capped at ~10% to avoid excessive selection pressure
 *
 * Research Context:
 * Tournament selection pressure is well-studied in evolutionary computation.
 * Larger tournaments increase selection pressure (favour best), while smaller
 * tournaments increase exploration (more random selection). Adaptive sizing
 * balances these factors based on population dynamics.
 *
 * @see https://en.wikipedia.org/wiki/Selection_(genetic_algorithm)#Tournament_Selection
 */

// This honours the workers' skip flag, so a worker still takes the bundle from its
// parent's payload.
import "@wasm/WasmAutoInit.ts";
import { coreParentChoice } from "@wasm/WasmParentChoice.ts";

/**
 * Tunable bounds for {@link calculateAdaptiveTournamentSize} (Issue #2929).
 *
 * The defaults reproduce the prior hardcoded formula
 * `max(3, min(floor(sqrt(pop)), floor(pop * 0.1)))` exactly.
 */
export interface AdaptiveTournamentBounds {
  /** Minimum tournament size (default: 3). */
  minSize?: number;
  /**
   * Population scaling exponent: `floor(population ^ exponent)`. The default
   * `0.5` reproduces square-root scaling.
   */
  sqrtExponent?: number;
  /** Cap as a fraction of population: `floor(population * fraction)` (default: 0.1). */
  capFraction?: number;
}

/**
 * Calculates the adaptive tournament size based on population size.
 *
 * The formula uses:
 * - A minimum size (default 3) ensuring meaningful selection pressure
 * - Exponent scaling for moderate selection pressure (default 0.5 → sqrt)
 * - A population-fraction cap (default 10%) preventing excessive pressure
 *
 * All three bounds are tunable via the optional {@link AdaptiveTournamentBounds}
 * argument (Issue #2929); omitting it reproduces the prior behaviour exactly.
 *
 * @param populationSize - The current population size
 * @param bounds - Optional tunable bounds (defaults reproduce prior behaviour)
 * @returns The recommended tournament size
 *
 * @example
 * ```ts
 * // Small population
 * calculateAdaptiveTournamentSize(10);  // Returns 3
 *
 * // Medium population
 * calculateAdaptiveTournamentSize(100); // Returns ~10 (sqrt(100))
 *
 * // Large population
 * calculateAdaptiveTournamentSize(1000); // Returns ~31 (sqrt(1000))
 * ```
 */
export function calculateAdaptiveTournamentSize(
  populationSize: number,
  bounds?: AdaptiveTournamentBounds,
): number {
  return coreParentChoice((core) =>
    core.tournament_size(
      populationSize,
      bounds?.minSize,
      bounds?.sqrtExponent,
      bounds?.capFraction,
    )
  );
}
