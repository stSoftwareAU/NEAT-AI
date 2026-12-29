/**
 * Issue #2791: resolve a sensible default for `trainPerGen` (the number of
 * creatures that receive a per-generation backpropagation step).
 *
 * The historical default of `1` starved supervised gradient training: with the
 * default population of 50 only a single creature per generation received any
 * gradient step, leaving the rest to rely on slow random weight mutation.
 *
 * When a labelled-dataset / regression-or-classification cost is in use we
 * therefore scale the default with `populationSize` so gradient descent covers
 * a meaningful fraction of the population. Unrecognised costs (which cannot be
 * assumed to be supervised) keep the conservative default of `1`, so
 * evolution-only tasks see no change in behaviour.
 */

import { BUILT_IN_COST_NAMES } from "@costs/BuiltInCost.ts";

/**
 * Fraction of the population trained per generation for supervised costs.
 *
 * Chosen so the default population of 50 trains 10 creatures per generation —
 * a 10× lift in gradient coverage over the historical default of one creature.
 */
export const SUPERVISED_TRAIN_PER_GEN_FRACTION = 0.2;

/**
 * The costs that NEAT-AI-core knows. A list, and not a question to core,
 * because options are also read before the WebAssembly is there, or without it
 * (Issue #4549).
 */
const SUPERVISED_COST_NAMES: ReadonlySet<string> = new Set([
  ...BUILT_IN_COST_NAMES,
  "BINARY_CROSS_ENTROPY",
]);

/** Conservative default used for evolution-only / unrecognised-cost tasks. */
export const EVOLUTION_ONLY_TRAIN_PER_GEN = 1;

/**
 * Compute the default `trainPerGen` for a configuration.
 *
 * @param populationSize - The configured population size (>= 2).
 * @param costName - The configured cost name.
 * @returns The number of creatures to train per generation by default.
 *
 * - Recognised built-in supervised costs scale with the population:
 *   `max(1, round(populationSize * SUPERVISED_TRAIN_PER_GEN_FRACTION))`.
 * - Unrecognised costs return {@link EVOLUTION_ONLY_TRAIN_PER_GEN}.
 *
 * The result never exceeds `populationSize` and is always at least 1.
 */
export function resolveDefaultTrainPerGen(
  populationSize: number,
  costName: string,
): number {
  if (!SUPERVISED_COST_NAMES.has(costName)) {
    return EVOLUTION_ONLY_TRAIN_PER_GEN;
  }

  const scaled = Math.round(populationSize * SUPERVISED_TRAIN_PER_GEN_FRACTION);
  return Math.min(populationSize, Math.max(1, scaled));
}
