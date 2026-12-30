/**
 * Puts the next generation together without going over the population's budget
 * (Issue #3508). How many of each slice stay is settled in
 * `neat-ai/src/budget.rs`.
 */
import type { Creature } from "@creature";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/** The five slices that make up the next generation, in population order. */
export interface PopulationSlices {
  /** Elites carried forward unchanged. Never trimmed. */
  elitists: Creature[];
  /** Creatures returned by completed training, discovery and replay tasks. */
  trained: Creature[];
  /** Fine-tuned variants of the fittest creature. */
  fineTuned: Creature[];
  /** Creative-thinking clone plus the bred offspring. */
  bred: Creature[];
  /** CRISPR (DNA) enhanced creatures. */
  dna: Creature[];
}

/** Outcome of {@link assemblePopulationWithinBudget}. */
export interface BudgetedPopulation {
  /** The assembled population, capped at the budget. */
  population: Creature[];
  /** Creatures excluded by the cap, so the caller can dispose of them. */
  dropped: Creature[];
}

/** Slices in the order they appear in the assembled population. */
const POPULATION_ORDER = [
  "elitists",
  "trained",
  "fineTuned",
  "bred",
  "dna",
] as const;

/**
 * The slices one after another, with no more creatures than `budget`. The bred
 * ones are left out first, and the elitists never.
 */
export function assemblePopulationWithinBudget(
  slices: PopulationSlices,
  budget: number,
): BudgetedPopulation {
  const sizes = POPULATION_ORDER.map((name) => [name, slices[name].length]);
  const kept = callNeatAi<Record<keyof PopulationSlices, number>>(
    "budget.generation",
    { ...Object.fromEntries(sizes), most: budget },
  );
  return {
    population: POPULATION_ORDER.flatMap((name) =>
      slices[name].slice(0, kept[name])
    ),
    dropped: POPULATION_ORDER.flatMap((name) => slices[name].slice(kept[name])),
  };
}
