import { crossoverOptions } from "@breed/CrossoverOptions.ts";
import type { EvolutionWork } from "@neat/EvolutionWork.ts";
import type { Creature } from "../../mod.ts";
import { Offspring } from "@architecture/Offspring.ts";
import type { NeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import type { Genus } from "@neat/Genus.ts";
import { ParentPairs } from "@breed/ParentPairs.ts";
import { getLogger } from "@utils/Logger.ts";

/**
 * Handles breeding operations between creatures in a NEAT population.
 *
 * One child at a time, to replace a duplicate. Rust chooses the parents, as it
 * does for a whole generation in {@link ParallelBreeding}.
 *
 * @example
 * ```ts
 * const breed = new Breed(genus, config);
 * const offspring = breed.breed();
 * if (offspring) {
 *   getLogger().info("New offspring created");
 * }
 * ```
 */
export class Breed {
  /** The genus containing the population to breed from */
  readonly genus: Genus;

  /**
   * Mutable options for DeDuplicator's globalBreedingRate override.
   * The DeDuplicator temporarily sets globalBreedingRate = 1 on retry.
   */
  readonly options: NeatOptions;

  /**
   * Cached NeatConfig created once at construction time (Issue #1538).
   * Used directly in breed() instead of re-creating via createNeatConfig()
   * on every call.
   */
  private readonly cachedConfig: NeatConfig;

  /**
   * Issue #2523: Number of corrupt parent candidates skipped during the
   * most recent `breed()` call.
   */
  lastCorruptParentSkips = 0;

  /**
   * Creates a new Breed instance.
   *
   * @param genus - The genus containing the population
   * @param config - NEAT configuration options (used directly, no re-parsing)
   */
  constructor(genus: Genus, config: NeatConfig) {
    this.genus = genus;
    this.options = { ...config };
    this.cachedConfig = config;
  }

  /**
   * Returns the effective config, handling the DeDuplicator's
   * globalBreedingRate override. When the mutable options diverge
   * from the cached config, a lightweight override object is returned.
   */
  private getEffectiveConfig(): NeatConfig {
    if (
      this.options.globalBreedingRate !== this.cachedConfig.globalBreedingRate
    ) {
      // Return a thin override rather than re-running full createNeatConfig().
      // Only globalBreedingRate is ever mutated by DeDuplicator.
      return Object.freeze({
        ...this.cachedConfig,
        globalBreedingRate: this.options.globalBreedingRate!,
      });
    }
    return this.cachedConfig;
  }

  /**
   * Breeds a child from two parents of the genus as it is now.
   *
   * @returns The child, or undefined when no parents suit or crossover fails
   */
  breed(work?: EvolutionWork): Creature | undefined {
    if (work?.abandoned()) return undefined;
    work?.report("replacement-parent-selection");
    const config = this.getEffectiveConfig();
    const parents = new ParentPairs(this.genus, config, 1, work);
    let pair;
    try {
      pair = parents.next();
    } finally {
      this.lastCorruptParentSkips = parents.corruptParentSkips;
      parents.end();
    }
    if (work?.abandoned()) return undefined;
    if (!pair) {
      getLogger().warn("No father found");
      return undefined;
    }

    work?.report("replacement-crossover", pair.mother);
    return Offspring.breed(
      pair.mother,
      pair.father,
      {
        ...crossoverOptions(config),
        onStage: (stage) => work?.report(stage, pair.mother),
      },
    );
  }
}
