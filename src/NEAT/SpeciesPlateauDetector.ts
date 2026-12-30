/**
 * Finds the species that have stopped improving, and gives their places to the
 * others. The work is done in `neat-ai/src/species/stagnation.rs`.
 *
 * @module
 */

import type { RequiredSpeciesStagnationConfig } from "@config/SpeciesStagnationConfig.ts";
import type { Genus } from "@neat/Genus.ts";
import { keepInRust } from "@neat/Species.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

export class SpeciesPlateauDetector {
  private readonly history = keepInRust(this, "history");

  constructor(private readonly stagnation: RequiredSpeciesStagnationConfig) {}

  /** Takes in a generation, once its species have their statistics. */
  recordGeneration({ name }: Genus): void {
    callNeatAi("species.follow", { history: this.history, genus: name });
  }

  /** The places of each species, once stagnant ones have given theirs up. */
  applyToQuotas(quotas: ReadonlyMap<string, number>): Map<string, number> {
    const { places } = callNeatAi<{ places: Record<string, number> }>(
      "species.share",
      {
        history: this.history,
        stagnation: this.stagnation,
        places: Object.fromEntries(quotas),
      },
    );
    return new Map(Object.entries(places));
  }
}
