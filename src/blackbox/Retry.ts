/**
 * Re-runs fine-tuning (memetic evolution) on creatures whose live score has
 * drifted from their recorded memetic score.
 *
 * `retryCooperatively` scans a population for creatures whose current score
 * differs from the score stored in their memetic record, picks one (weighted
 * towards the largest improvement), and fine-tunes it against its restored
 * source — either pushing forward (`retry`) or backtracking when the source
 * scored higher. It yields between candidates and stops admission when its work
 * controller is abandoned (Issue #4231). Given an off-thread route, the retried
 * creature's compaction runs in a worker (Issue #4316).
 *
 * @module
 */
import { assert } from "@std/assert";
import { addTag } from "@stsoftware/tags/mod";
import type { Creature } from "../../mod.ts";
import type { RequiredQuantumStepConfig } from "@config/QuantumStepConfig.ts";
import type { Approach } from "@neat/LogApproach.ts";
import type { EvolutionWork } from "@neat/EvolutionWork.ts";
import type { CompactOffThread } from "@compact/OffThreadCompaction.ts";
import {
  createCompactOnce,
  fineTuneImprovementCooperatively,
} from "@blackbox/FineTune.ts";
import { restoreSource } from "@blackbox/RestoreSource.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";

export type Filter = "NONE" | "FORWARD" | "BACKWARDS";

const PLANK_CONSTANT = 0.000_000_000_001;

/** The pairing a retry fine-tunes, and the approach tag it carries. */
interface RetryPair {
  fittest: Creature;
  previous: Creature;
  approach: Approach;
}

/** Picks the creature to retry and its pairing; undefined when there is none. */
function selectRetryPair(
  population: Creature[],
  filter?: Filter,
): RetryPair | undefined {
  const effectiveFilter = filter ?? "NONE";
  const possibleRetryPopulation = population.filter((creature) => {
    if (creature.memetic) {
      assert(creature.score);
      const difference = creature.score - creature.memetic.score;
      const absDifference = Math.abs(difference);

      // Check if the absolute difference exceeds the plank constant
      if (absDifference <= PLANK_CONSTANT) {
        return false;
      }

      // Apply the filter logic
      if (effectiveFilter === "FORWARD" && difference <= 0) {
        return false;
      }
      if (effectiveFilter === "BACKWARDS" && difference >= 0) {
        return false;
      }

      return true;
    }
    return false;
  });

  if (possibleRetryPopulation.length === 0) return undefined;

  // Sort by adjusted score
  possibleRetryPopulation.sort((a, b) => {
    const diffA = a.score! - a.memetic!.score;
    const diffB = b.score! - b.memetic!.score;

    const adjustedScoreA = diffA > 0
      ? a.score! + diffA
      : a.score! + 0.5 * Math.abs(diffA);
    const adjustedScoreB = diffB > 0
      ? b.score! + diffB
      : b.score! + 0.5 * Math.abs(diffB);

    return adjustedScoreB - adjustedScoreA;
  });

  // Get the index by multiplying two random numbers (favouring the top, but can be anywhere)
  const rng = getRandomNumberGenerator();
  const randomIndx = Math.floor(
    possibleRetryPopulation.length * rng.random() * rng.random(),
  );
  const tmpCreature = possibleRetryPopulation[randomIndx];

  const restoredCreature = restoreSource(tmpCreature);
  if (!restoredCreature) return undefined;

  if (tmpCreature.score! > restoredCreature.score!) {
    return {
      fittest: tmpCreature,
      previous: restoredCreature,
      approach: "retry",
    };
  }
  return {
    fittest: restoredCreature,
    previous: tmpCreature,
    approach: "backtrack",
  };
}

/** Tags each retried candidate with the approach that produced it. */
function tagRetryApproach(creatures: Creature[], approach: Approach): void {
  creatures.forEach((creature) => {
    addTag(creature, "approach", approach);
  });
}

/**
 * Fine-tunes a retry (or backtrack) pairing from the population, yielding
 * between candidates (Issue #4231). A stopped retry returns the candidates
 * accepted so far, tagged the same way as a complete one. `offThread` runs the
 * retried creature's compaction in a worker (Issue #4316).
 */
export async function retryCooperatively(
  population: Creature[],
  feedbackLoop: boolean,
  filter?: Filter,
  quantumStepConfig?: RequiredQuantumStepConfig,
  work?: EvolutionWork,
  offThread?: CompactOffThread,
): Promise<Creature[]> {
  const pair = selectRetryPair(population, filter);
  if (!pair) return [];

  const retryPopulation = await fineTuneImprovementCooperatively(
    work,
    pair.fittest,
    pair.previous,
    feedbackLoop,
    2,
    pair.approach === "backtrack",
    quantumStepConfig,
    createCompactOnce(pair.fittest, feedbackLoop, offThread),
  );

  tagRetryApproach(retryPopulation, pair.approach);
  return retryPopulation;
}
