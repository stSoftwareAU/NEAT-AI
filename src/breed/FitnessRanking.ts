import { assert } from "@std/assert";
import { getTag } from "@stsoftware/tags/mod";
import type { Creature } from "@creature";
import { ValidationError } from "@errors/ValidationError.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import {
  type CoreFitnessRanking,
  coreParentChoice,
  type Random,
} from "@wasm/WasmParentChoice.ts";

/**
 * A population ranked once by score, to choose many parents from.
 *
 * NEAT-AI-core ranks and chooses (Issue #4480). This class reads the scores and
 * turns the positions it answers back into creatures.
 *
 * @example
 * ```ts
 * const ranking = new FitnessRanking(population);
 * const parent1 = ranking.selectFitnessProportionate();
 * const parent2 = ranking.selectPower(4);
 * ```
 */
export class FitnessRanking {
  /** Population sorted by fitness score in descending order (highest first) */
  readonly sortedPopulation: readonly Creature[];

  /** Sum of all fitness scores */
  readonly totalFitness: number;

  /** The lowest score, or 0 when none is negative */
  readonly minFitness: number;

  /** Total fitness adjusted for negative scores (all scores shifted to positive) */
  readonly adjustedTotalFitness: number;

  /** Map from creature UUID to fitness score for O(1) lookup */
  private readonly scoreMap = new Map<string, number>();

  /** In the order that core's positions count. */
  readonly #population: readonly Creature[];
  readonly #ranking: CoreFitnessRanking;

  /**
   * Creates a new FitnessRanking from a population.
   *
   * @param population - The population of creatures to rank
   * @param adjustedScores - Optional UUID → adjusted fitness map
   *   (Issue #2453). When provided, ranking and selection use these scores
   *   instead of the creature's raw `score`. Used for NEAT fitness sharing
   *   where adjusted fitness = rawFitness / speciesSize. Any creature
   *   missing from the map falls back to its raw score.
   * @throws {Error} When population is empty
   */
  constructor(
    population: Creature[],
    adjustedScores?: ReadonlyMap<string, number>,
  ) {
    if (population.length === 0) {
      throw new ValidationError("Population cannot be empty", "OTHER");
    }

    const scores = new Float64Array(population.length);
    for (const [position, creature] of population.entries()) {
      assert(creature.uuid, "Creature UUID is undefined");

      // Issue #2453: Prefer the supplied adjusted-fitness value when present.
      const adjusted = adjustedScores?.get(creature.uuid);
      const score = adjusted !== undefined && Number.isFinite(adjusted)
        ? adjusted
        : this.extractScore(creature);
      this.scoreMap.set(creature.uuid, score);
      scores[position] = score;
    }

    this.#population = population.slice();
    this.#ranking = coreParentChoice((core) => new core.FitnessRanking(scores));
    this.sortedPopulation = Array.from(
      this.#ranking.order(),
      (position) => population[position],
    );
    this.totalFitness = this.#ranking.total();
    this.minFitness = this.#ranking.min();
    this.adjustedTotalFitness = this.#ranking.adjusted_total();
  }

  /**
   * Extracts the fitness score from a creature.
   * Checks creature.score first, then falls back to the "score" tag.
   *
   * @param creature - The creature to extract score from
   * @returns The fitness score (NEGATIVE_INFINITY if not found)
   */
  private extractScore(creature: Creature): number {
    if (Number.isFinite(creature.score)) {
      return creature.score!;
    }

    const scoreTxt = getTag(creature, "score");
    if (scoreTxt) {
      const score = parseFloat(scoreTxt);
      if (Number.isFinite(score)) {
        return score;
      }
    }

    return Number.NEGATIVE_INFINITY;
  }

  /**
   * Gets the fitness score for a creature by UUID.
   *
   * @param uuid - The UUID of the creature
   * @returns The fitness score
   * @throws {Error} When UUID not found in ranking
   */
  getScore(uuid: string): number {
    const score = this.scoreMap.get(uuid);
    assert(score !== undefined, `UUID ${uuid} not found in ranking`);
    return score;
  }

  /** The creature at the position `choose` answers. */
  #select(
    choose: (ranking: CoreFitnessRanking, random: Random) => number,
  ): Creature {
    const generator = getRandomNumberGenerator();
    return this.#population[
      coreParentChoice(() => choose(this.#ranking, () => generator.random()))
    ];
  }

  /**
   * Selects a parent using power selection, which is biased towards the better
   * ranked.
   *
   * @param power - The power exponent (higher = more bias towards top)
   * @returns The selected creature
   */
  selectPower(power: number): Creature {
    return this.#select((ranking, random) => ranking.power(power, random));
  }

  /**
   * Selects a parent using fitness proportionate (roulette wheel) selection.
   *
   * Each individual's selection probability is proportional to their fitness.
   * Negative fitness scores are shifted to ensure all probabilities are positive.
   *
   * @returns The selected creature
   */
  selectFitnessProportionate(): Creature {
    return this.#select((ranking, random) =>
      ranking.fitness_proportionate(random)
    );
  }

  /**
   * Selects a parent using tournament selection.
   *
   * A random subset of individuals is chosen, then the best individual
   * from this subset is selected with some probability. If not selected,
   * the next best is considered, and so on.
   *
   * @param size - Number of individuals in the tournament
   * @param probability - Probability of selecting the best individual
   * @returns The selected creature
   * @throws {Error} When the tournament has nobody in it
   */
  selectTournament(size: number, probability: number): Creature {
    if (size < 1) {
      throw new ValidationError("No parent found in tournament", "OTHER");
    }
    return this.#select((ranking, random) =>
      ranking.tournament(size, probability, random)
    );
  }
}
