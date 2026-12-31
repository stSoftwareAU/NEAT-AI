import { assert } from "@std/assert";
import type { Creature } from "@creature";
import {
  buildOf,
  scoresOf,
  Species,
  type SpeciesStatistics,
} from "@neat/Species.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/** How well a species does, for the training event of a generation. */
export interface SpeciesSummary {
  readonly speciesKey: string;
  readonly size: number;
  readonly bestRawFitness: number;
  readonly meanRawFitness: number;
  /** The best raw fitness, shared among the members. */
  readonly adjustedFitness: number;
}

/** Tells Rust to forget a genus that nothing here holds any more. */
const finaliser = new FinalizationRegistry<string>((genus) =>
  callNeatAi("species.end", { genus })
);

/**
 * The creatures of a generation, by species. The sorting is done in
 * `neat-ai/src/species.rs`; this finds the creatures that Rust names.
 */
export class Genus {
  readonly speciesMap: Map<string, Species> = new Map();
  readonly creatureToSpeciesMap: Map<string, string> = new Map();
  readonly population: Creature[] = [];

  /** What Rust knows it by. */
  readonly name: string = crypto.randomUUID();

  constructor() {
    finaliser.register(this, this.name);
  }

  /** Adds a creature, unless it is there already, and gives its species. */
  addCreature(creature: Creature): Species {
    const { uuid } = creature;
    assert(uuid, "No creature UUID");
    const { speciesKey } = this.call<{ speciesKey: string }>("species.add", {
      uuid,
      build: buildOf(creature),
    });

    let species = this.speciesMap.get(speciesKey);
    if (!species) {
      species = new Species(speciesKey);
      this.speciesMap.set(speciesKey, species);
    }
    if (!this.creatureToSpeciesMap.has(uuid)) {
      this.creatureToSpeciesMap.set(uuid, speciesKey);
      this.population.push(creature);
      species.addCreature(creature);
    }
    return species;
  }

  findSpeciesByCreatureUUID(uuid: string): Species {
    const speciesKey = this.creatureToSpeciesMap.get(uuid);
    assert(speciesKey, `No species for creature ${uuid}`);
    const species = this.speciesMap.get(speciesKey);
    assert(species, "Existing species not found");
    return species;
  }

  /** Takes the statistics of every species from the creatures' scores. */
  updateSpeciesStatistics(): void {
    const { species } = this.call<
      { species: (SpeciesStatistics & { speciesKey: string })[] }
    >("species.measure", { scores: scoresOf(this.population) });
    for (const statistics of species) {
      this.speciesMap.get(statistics.speciesKey)?.setStatistics(statistics);
    }
  }

  /** The statistics of every species, in the order of their keys. */
  speciesSummary(): SpeciesSummary[] {
    const summary = [...this.speciesMap.values()].map((species) => ({
      speciesKey: species.speciesKey,
      size: species.size,
      bestRawFitness: species.bestRawFitness,
      meanRawFitness: species.meanRawFitness,
      adjustedFitness: species.adjustedFitness,
    }));
    return summary.sort((a, b) => a.speciesKey.localeCompare(b.speciesKey));
  }

  /**
   * Shares `places` for children among the species, by their mean score once each
   * has the `least` (Issue #2453). The statistics must be up to date.
   */
  sharePlaces(places: number, least: number): Map<string, number> {
    const shared = this.call<{ places: Record<string, number> }>(
      "species.places",
      { places: Math.max(0, places), least },
    );
    return new Map(Object.entries(shared.places));
  }

  /** The species nearest in size to a creature, other than its own. */
  findClosestMatchingSpecies(creature: Creature): Species | null {
    assert(creature.uuid, "creature.uuid is undefined");
    const { speciesKey } = this.call<{ speciesKey: string | null }>(
      "species.closest",
      { uuid: creature.uuid, neurons: creature.neurons.length },
    );
    return this.speciesMap.get(speciesKey ?? "") ?? null;
  }

  private call<Answer>(call: string, fields: Record<string, unknown>): Answer {
    return callNeatAi(call, { genus: this.name, ...fields });
  }
}
