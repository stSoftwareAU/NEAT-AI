/**
 * @module
 *
 * Who of a generation lives on, for the evolutionary loop. Rust ranks it, in
 * `neat-ai/src/breeding/survivors.rs`; {@link logVerbose} says how its trained
 * creatures did.
 */
import { assert } from "@std/assert";
import { blue, bold, green, red, white, yellow } from "@std/fmt/colors";
import { addTag, getTag } from "@stsoftware/tags/mod";
import type { Creature } from "@creature";
import type { Approach } from "@neat/LogApproach.ts";
import { scoresOf } from "@neat/Species.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/** A generation, ranked by score. */
export interface Ranked {
  /** Those who go into the next generation as they are, best first. */
  readonly elitists: Creature[];
  /** Those worth training, best first. */
  readonly toTrain: Creature[];
  /** The average score: `-Infinity` when a creature has none. */
  readonly averageScore: number;
}

/**
 * Puts `creatures` in the order of their scores, best first. `first` is for the
 * first generation of a run, which keeps at least two.
 */
export function rankGeneration(
  creatures: Creature[],
  { elitism = 1, first = false, trainPerGen = 0 } = {},
): Ranked {
  assert(creatures.length > 0, "Population must have creatures");
  const { order, average, elitists, toTrain } = callNeatAi<{
    order: number[];
    average: number | null;
    elitists: number;
    toTrain: number;
  }>("breeding.survivors", {
    scores: scoresOf(creatures),
    elitism,
    first,
    // It may be infinite, which JSON has no word for.
    trainPerGen: Math.min(trainPerGen, creatures.length),
  });
  const ranked = order.map((place) => creatures[place]);
  creatures.splice(0, creatures.length, ...ranked);
  return {
    elitists: ranked.slice(0, elitists),
    toTrain: ranked.slice(0, toTrain),
    averageScore: average ?? -Infinity,
  };
}

/** Logs how each creature did that was trained or changed by a CRISPR. */
export function logVerbose(creatures: readonly Creature[]): void {
  for (const creature of creatures) {
    const score = creature.score;
    assert(score !== undefined, "Creature must have a score");

    const error = getTag(creature, "error");
    assert(error, "Creature must have an error");
    const notified = getTag(creature, "notified");
    if (notified === "Yes") {
      continue;
    }
    const trainID = getTag(creature, "trainID");
    if (trainID) {
      addTag(creature, "notified", "Yes");

      const approach = getTag(creature, "approach") as Approach;
      const trainVariant = getTag(creature, "trainVariant");
      const untrainedError = getTag(creature, "untrained-error") ?? "99999";

      const diff = Number.parseFloat(untrainedError) -
        Number.parseFloat(error);
      const tmpApproach = approach ?? "unknown";
      const approachName = `${
        tmpApproach.substring(0, 1).toUpperCase() + tmpApproach.substring(1)
      }`;

      let trainMsg = `${approachName} ${blue(trainID)} Score: ${
        yellow(score.toString())
      }, Error: ${yellow(untrainedError)} -> ${yellow(error)}, `;

      const diffAmount = diff.toPrecision(3);
      if (diff > 0) {
        trainMsg += "👌 " + bold(green(diffAmount));
      } else if (diff < 0) {
        trainMsg += "👿 " + red(diffAmount);
      } else {
        trainMsg += white(" 🫥");
      }
      if (trainVariant) {
        trainMsg += `, Variant: ${trainVariant}`;
      }
      getLogger().info(trainMsg);
      addTag(creature, "trainMsg", trainMsg);
    }
    const sourceUUID = getTag(creature, "CRISPR-SOURCE");
    if (sourceUUID) {
      addTag(creature, "notified", "Yes");
      const sourceCreature = creatures.find((c) => c.uuid === sourceUUID);

      if (sourceCreature) {
        const sourceError = getTag(sourceCreature, "error");
        assert(sourceError, "Creature must have an error");
        const diff = Number.parseFloat(sourceError) -
          Number.parseFloat(error);
        const dnaID = getTag(creature, "CRISPR-DNA");

        getLogger().info(
          `CRISPR ${blue(dnaID ?? "unknown")} Score: ${
            yellow(score.toString())
          }, Error: ${yellow(sourceError)} -> ${yellow(error)}` + (diff > 0
            ? ` ${"improved " + bold(green(diff.toString()))}`
            : diff < 0
            ? ` ${"regression " + red(diff.toString())}`
            : white(" neutral")),
        );
      }
    }
  }
}
