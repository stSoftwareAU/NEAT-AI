/**
 * Shared stand-ins for the in-process evolution studies under `scripts/`.
 *
 * Each study measures one mechanism against a small deterministic regression
 * scored in-process by activating the creature, rather than the corpus a
 * production run scores through the Rust scorer. Cost is therefore counted in
 * **records scored**, which is what the real corpus charges for. The
 * creatures, the crossover ({@link Offspring.breed}) and the mutation operators
 * ({@link Mutator}) are the production ones.
 *
 * @module studyHarness
 */

import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Offspring } from "@architecture/Offspring.ts";
import type { Mutator } from "@neat/Mutator.ts";
import type { createNeatConfig } from "@config/NeatConfig.ts";
import {
  createSeededRng,
  type RandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

/** One record of the synthetic corpus. */
export interface ABRecord {
  readonly input: Float32Array;
  readonly target: number;
}

/** How one study run is set up. Every field is explicit so a run is reproducible. */
export interface ABSettings {
  /** Seed for every random draw the run makes. */
  readonly seed: number;
  /** Records in the full corpus — the cost of one exact evaluation. */
  readonly corpusRecords: number;
  /** Creatures evaluated exactly per generation. */
  readonly populationSize: number;
  /** Generations to run. */
  readonly generations: number;
  /** Creatures carried into the next generation unchanged. */
  readonly elitism: number;
  /** Fraction of the corpus a cheap, strided score covers, in `(0, 1)`. */
  readonly cheapRate: number;
}

/** Sensible defaults; each study overrides its own knobs. */
export const DEFAULT_AB_SETTINGS: ABSettings = Object.freeze({
  seed: 3932,
  corpusRecords: 4_000,
  populationSize: 24,
  generations: 30,
  elitism: 2,
  cheapRate: 0.05,
});

/**
 * Build the corpus a study scores against.
 *
 * A smooth non-linear target with per-record noise: the noise is what makes a
 * strided sub-sample disagree with the full corpus.
 *
 * @param settings - The run settings.
 * @returns The corpus, deterministic given the seed.
 */
export function buildCorpus(settings: ABSettings): ABRecord[] {
  const rng = createSeededRng(settings.seed);
  const records: ABRecord[] = [];
  for (let r = 0; r < settings.corpusRecords; r++) {
    const a = rng.random() * 2 - 1;
    const b = rng.random() * 2 - 1;
    const noise = (rng.random() - 0.5) * 0.05;
    records.push({
      input: new Float32Array([a, b]),
      target: 0.6 * Math.tanh(1.5 * a) - 0.35 * b * b + noise,
    });
  }
  return records;
}

/**
 * Mean squared error of a creature over a stride of the corpus, as a score.
 *
 * @param creature - The creature to score.
 * @param corpus - The corpus.
 * @param stride - `1` scores every record; `n` scores every nth.
 * @param feedbackLoop - `true` takes the recurrent path, which carries state across records in order.
 * @returns `-MSE`, so higher is better, and the records it cost.
 */
export function scoreCreature(
  creature: Creature,
  corpus: readonly ABRecord[],
  stride = 1,
  feedbackLoop = false,
): { score: number; records: number } {
  let sum = 0;
  let count = 0;
  for (let r = 0; r < corpus.length; r += stride) {
    const record = corpus[r];
    const output = creature.activate(record.input, feedbackLoop);
    const delta = output[0] - record.target;
    sum += delta * delta;
    count++;
  }
  if (count === 0) return { score: -Infinity, records: 0 };
  const mse = sum / count;
  return { score: Number.isFinite(mse) ? -mse : -Infinity, records: count };
}

/**
 * How much of the smaller creature's hidden neurons the other has too, as
 * NEAT-AI-core's `genetic_compatibility` has it.
 */
function geneticCompatibility(a: Creature, b: Creature): number {
  const [mine, theirs] = [a, b].map((made) => made.getHiddenNeuronWireKeys());
  const smaller = Math.min(mine.size, theirs.size);
  return smaller === 0 ? 1 : mine.intersection(theirs).size / smaller;
}

/** Mean pairwise genetic distance over a population, in `[0, 1]`. */
export function meanGeneticDistance(population: readonly Creature[]): number {
  if (population.length < 2) return 0;
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < population.length; i++) {
    for (let j = i + 1; j < population.length; j++) {
      sum += 1 - geneticCompatibility(population[i], population[j]);
      pairs++;
    }
  }
  return sum / pairs;
}

/** `populationSize` structurally distinct creatures from one seed. */
export function seedPopulation(
  settings: Pick<ABSettings, "populationSize">,
  rng: RandomNumberGenerator,
): Creature[] {
  const population: Creature[] = [];
  for (let i = 0; i < settings.populationSize; i++) {
    const creature = new Creature(2, 1, {
      layers: [{ count: 1 + (i % 3) }],
    });
    for (const neuron of creature.neurons) {
      if (neuron.type === "input") continue;
      neuron.bias = (rng.random() - 0.5) * 2;
    }
    for (const synapse of creature.synapses) {
      synapse.weight = (rng.random() - 0.5) * 2;
    }
    delete creature.uuid;
    CreatureUtil.makeUUID(creature);
    population.push(creature);
  }
  return population;
}

/**
 * Breed `count` children from a score-sorted population by crossover alone —
 * no mutation, so a caller can look at the child before the operators touch it.
 */
export function breedChildren(
  population: readonly Creature[],
  count: number,
  config: ReturnType<typeof createNeatConfig>,
  rng: RandomNumberGenerator,
): Creature[] {
  const offspring: Creature[] = [];
  for (let i = 0; i < count; i++) {
    // Rank-biased draw: the square favours the fitter half without ever
    // excluding the tail, which is where novel topology comes from.
    const mum = population[
      Math.floor(rng.random() * rng.random() * population.length)
    ];
    const dad = population[
      Math.floor(rng.random() * rng.random() * population.length)
    ];
    const child = Offspring.breed(mum, dad, {
      geneticCompatibilityThreshold: config.geneticCompatibilityThreshold,
      interSpeciesCrossoverThreshold: config.interSpeciesCrossoverThreshold,
      forwardOnly: true,
    });
    if (child === undefined) continue;
    delete child.score;
    offspring.push(child);
  }
  return offspring;
}

/** Breed `count` offspring from a score-sorted population, then mutate them. */
export function breedOffspring(
  population: readonly Creature[],
  count: number,
  mutator: Mutator,
  config: ReturnType<typeof createNeatConfig>,
  rng: RandomNumberGenerator,
): Creature[] {
  const offspring = breedChildren(population, count, config, rng);
  mutator.mutate(offspring);
  for (const child of offspring) {
    delete child.score;
    if (child.uuid === undefined) CreatureUtil.makeUUID(child);
  }
  return offspring;
}
