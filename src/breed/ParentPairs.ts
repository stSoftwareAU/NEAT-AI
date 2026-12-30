import { getTag } from "@stsoftware/tags/mod";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { createCompatibleFatherFromCreatures } from "@breed/Father.ts";
import type { NeatConfig } from "@config/NeatConfig.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import type { EvolutionWork } from "@neat/EvolutionWork.ts";
import type { Genus } from "@neat/Genus.ts";
import { keepInRust, scoresOf } from "@neat/Species.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";
import { Creature } from "../../mod.ts";

/** The parents of a child. The father is a copy that was made for it. */
export interface ParentPair {
  readonly mother: Creature;
  readonly father: Creature;
}

/** What Rust answers: the places of the parents in the genus. */
type Places = Partial<Record<keyof ParentPair, number>>;

/**
 * The parents of a number of children. Rust chooses them, in
 * `neat-ai/src/breeding.rs`, from the genus as it is when this is made. Here each
 * father is lined up with his mother just before their child is made, because a
 * generation's worth of such copies takes a lot of memory.
 */
export class ParentPairs {
  /** The fathers that could not be used (Issue #2523). */
  corruptParentSkips = 0;

  private readonly population: readonly Creature[];
  private readonly name: string = keepInRust(this, "breeding");

  /** `places` has how many of the mothers each species provides, by its key. */
  constructor(
    genus: Genus,
    private readonly config: NeatConfig,
    count: number,
    private readonly work?: EvolutionWork,
    places?: ReadonlyMap<string, number>,
  ) {
    const population = genus.population.slice();
    this.population = population;
    callNeatAi("breeding.start", {
      genus: genus.name,
      breeding: this.name,
      seed: seedForElsewhere(),
      count,
      places: places && Object.fromEntries(places),
      scores: scoresOf(population),
      earlier: earlierScores(population),
      hidden: config.diversityBreedingRate > 0
        ? hiddenNeurons(population)
        : undefined,
      options: {
        selection: config.selection.name,
        selectionPressure: config.selectionPressure,
        mcmc: config.mcmc,
        fitnessSharing: config.fitnessSharing,
        compatibilityGating: config.compatibilityGating,
        globalBreedingRate: config.globalBreedingRate,
        diversityBreedingRate: config.diversityBreedingRate,
      },
    });
  }

  /** The next parents, or none when there are no more or the run is over. */
  next(): ParentPair | undefined {
    let corrupt = false;
    while (!this.work?.abandoned()) {
      this.work?.report("father-selection");
      const { mother: mum, father: dad } = callNeatAi<Places>(
        "breeding.next",
        { breeding: this.name, corrupt },
      );
      if (mum === undefined || dad === undefined) return undefined;
      const mother = this.population[mum];
      const father = this.prepare(mother, this.population[dad]);
      if (father) return { mother, father };
      corrupt = true;
    }
    return undefined;
  }

  /** Lets Rust forget the choice. Without this it does when this object goes. */
  end(): void {
    callNeatAi("breeding.end", { breeding: this.name });
  }

  /** A copy of `father` lined up with `mother`, unless he cannot be used. */
  private prepare(mother: Creature, father: Creature): Creature | undefined {
    this.work?.report("compatible-father", father);
    const compatible = createCompatibleFatherFromCreatures(
      mother,
      father,
      this.config.syntheticAlignmentThreshold,
    );
    this.work?.report("father-load", father);
    try {
      return Creature.fromJSON(compatible);
    } catch (error) {
      if (
        error instanceof TopologyError &&
        this.config.tolerateCorruptParents !== false
      ) {
        this.corruptParentSkips++;
        getLogger().warn(
          `[breed-skip-corrupt-parent] uuid=${father.uuid} reason=${error.reason}`,
        );
        return undefined;
      }
      keepForDiagnosis(mother, father, compatible);
      throw error;
    }
  }
}

/** The scores that creatures without one had in an earlier run. */
function earlierScores(population: readonly Creature[]) {
  return population.flatMap((creature, place) => {
    if (Number.isFinite(creature.score)) return [];
    const score = parseFloat(getTag(creature, "score") ?? "");
    return Number.isFinite(score) ? [{ place, score }] : [];
  });
}

/** Which hidden neurons each creature has. Each UUID is sent once. */
function hiddenNeurons(population: readonly Creature[]) {
  const places = new Map<string, number>();
  const neurons = population.map((creature) =>
    Array.from(creature.getHiddenNeuronWireKeys(), (uuid) => {
      const place = places.get(uuid) ?? places.size;
      places.set(uuid, place);
      return place;
    })
  );
  return { uuids: [...places.keys()], neurons };
}

function keepForDiagnosis(
  mother: Creature,
  father: Creature,
  compatible: CreatureExport,
): void {
  const files = {
    "./.source_mother.json": mother.exportJSON(),
    "./.source_father.json": father.exportJSON(),
    "./.invalid_father.json": compatible,
  };
  try {
    for (const [file, creature] of Object.entries(files)) {
      Deno.writeTextFileSync(file, JSON.stringify(creature, null, 1));
    }
  } catch {
    // The caller gets the error that brought us here, and not this one.
  }
}
