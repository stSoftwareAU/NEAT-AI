/**
 * SpeciesDiversity.ts - Species diversity metric.
 *
 * Extracted from the removed `HyperparameterEvolution.ts` (Issue #3569). The
 * adaptive population sizing that first consumed it has been removed too; the
 * measurement harnesses still report it.
 */

/**
 * Compute species diversity as the fraction of distinct species in the population.
 *
 * Returns a value in [0, 1] where 0 means all creatures are in one species
 * and 1 means each creature is its own species.
 */
export function computeSpeciesDiversity(
  speciesCount: number,
  populationSize: number,
): number {
  if (populationSize <= 1) return 1;
  return Math.min(1, speciesCount / populationSize);
}
