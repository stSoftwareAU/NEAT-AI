import type { Creature } from "@creature";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/** How well a species does, as Rust says it. JSON has no infinity: it is null. */
export interface SpeciesStatistics {
  size: number;
  bestRawFitness: number | null;
  meanRawFitness: number;
  adjustedFitness: number | null;
}

/**
 * Creatures that are built alike. Which species a creature belongs to, and how
 * well a species does, is worked out in `neat-ai/src/species.rs`.
 */
export class Species {
  readonly creatures: Creature[] = [];

  /** The members when the statistics were taken, or 0 before that. */
  size = 0;
  bestRawFitness = -Infinity;
  meanRawFitness = 0;
  /** The best raw fitness, shared among the members. */
  adjustedFitness = -Infinity;

  constructor(readonly speciesKey: string) {}

  addCreature(creature: Creature) {
    this.creatures.push(creature);
  }

  setStatistics(
    { size, bestRawFitness, meanRawFitness, adjustedFitness }:
      SpeciesStatistics,
  ): void {
    this.size = size;
    this.bestRawFitness = bestRawFitness ?? -Infinity;
    this.meanRawFitness = meanRawFitness;
    this.adjustedFitness = adjustedFitness ?? -Infinity;
  }

  /** The key of the species that the creature belongs to. */
  static calculateKey(creature: Creature): string {
    const { speciesKey } = callNeatAi<{ speciesKey: string }>(
      "species.likeness",
      { build: buildOf(creature) },
    );
    return speciesKey;
  }
}

/** What Rust has to know of a creature to find its species. */
export function buildOf({ neurons, output, synapses }: Creature) {
  const squashes: Record<string, number> = {};
  for (const { squash = "IDENTITY" } of neurons) {
    squashes[squash] = (squashes[squash] ?? 0) + 1;
  }
  return {
    neurons: neurons.length,
    outputs: output,
    synapses: synapses.length,
    squashes,
  };
}

/** The scores for Rust. One that is not finite becomes null in JSON. */
export function scoresOf(creatures: readonly Creature[]) {
  return creatures.map(({ score }) => score ?? null);
}

/** Drops from Rust what is kept there for an object that is gone here. */
const finaliser = new FinalizationRegistry<Record<string, string>>(
  (kept) => callNeatAi("species.end", kept),
);

/** Names what Rust is to keep under `kind` for as long as `owner` lives. */
export function keepInRust(owner: object, kind: "genus" | "history"): string {
  const name = crypto.randomUUID();
  finaliser.register(owner, { [kind]: name });
  return name;
}
