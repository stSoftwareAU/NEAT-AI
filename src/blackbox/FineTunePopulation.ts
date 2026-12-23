/**
 * Builds the per-generation fine-tune (memetic evolution) population.
 *
 * `FindTunePopulation.make` orchestrates the fine-tune step across a whole
 * generation: it pairs the fittest creature with suitable lower-scoring
 * partners (the previous fittest, a restored source, and same-species
 * neighbours), drives each pairing through `fineTuneImprovementCooperatively`,
 * dedupes by UUID, and adds the resulting candidates to the genus for selection.
 *
 * `make` yields before each fine-tune sub-step (compaction, each tune, `fix()`,
 * exact-zero finalisation, memetic prune, UUID hash), so a generation's
 * fine-tune step does not freeze the event loop for a whole candidate. It
 * reports each sub-step by name, and the memetic restore as
 * `fine-tune-restore`, so a stall names the operation (Issue #4316). It stops
 * admitting work once its work controller is abandoned, and keeps the
 * candidates it has already accepted (Issue #4231).
 *
 * The pairings of the generation's fittest creature share one compaction of it
 * (`createCompactOnce`). Its core call, and that of a retry pairing, runs in a
 * pool worker when one can take it (`compactOnWorkerPool`). The time the thread
 * is yielded, including the wait for that worker, is reported as
 * `fine-tune-yield` (Issue #4316).
 *
 * @module
 */
import { assert } from "@std/assert";
import { type Creature, CreatureUtil } from "../../mod.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import type { Genus } from "@neat/Genus.ts";
import {
  createCompactOnce,
  fineTuneImprovementCooperatively,
} from "@blackbox/FineTune.ts";
import { Species } from "@neat/Species.ts";
import type { Neat } from "@neat/Neat.ts";
import { logApproach } from "@neat/LogApproach.ts";
import { continueEvolution, type EvolutionWork } from "@neat/EvolutionWork.ts";
import { restoreSource } from "@blackbox/RestoreSource.ts";
import type { AdaptiveFineTuneTracker } from "@blackbox/AdaptiveFineTuneTracker.ts";

import { retryCooperatively } from "@blackbox/Retry.ts";
import { compactOnWorkerPool } from "@compact/OffThreadCompaction.ts";
import { appendAll } from "@utils/ArrayAppend.ts";
import { getLogger } from "@utils/Logger.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";

/**
 * Issue #3506: a score is usable for fine-tune ordering when it is a real
 * number. Truthiness must never be used here — `0` is a legitimate score
 * (with `costOfGrowth: 0` the score is `1 - error`, so an error of exactly `1`
 * yields exactly `0`) and rejecting it aborted the whole run. `-Infinity` stays
 * acceptable: creatures that suffered a WASM panic are scored `-Infinity`
 * (issue #2214) and are deliberately retained in the population.
 */
function hasUsableScore(score: number | undefined): score is number {
  return typeof score === "number" && !Number.isNaN(score);
}

/**
 * Admission for the fine-tune step (Issue #4231). Fine-tune admits candidates
 * until the generation is abandoned or the run's end time passes, so a
 * generation started before the end time can finish and bank instead of
 * running into the hard deadline. The fine-tune of a training result uses the
 * same rule, passing its own `phase` (Issue #4316).
 */
export function fineTuneWork(
  neat: Neat,
  epoch: number,
  now: () => number = neat.runNow,
  phase: Parameters<Neat["evolutionWork"]>[0] = "fine-tune",
): EvolutionWork {
  const base = neat.evolutionWork(phase, epoch);
  return {
    ...base,
    abandoned: () =>
      neat.isRunAbandonedSince(epoch) ||
      (neat.endTimeTS > 0 && now() >= neat.endTimeTS),
  };
}

export class FindTunePopulation {
  private neat: Neat;
  private fineTuneTracker?: AdaptiveFineTuneTracker;
  constructor(neat: Neat, fineTuneTracker?: AdaptiveFineTuneTracker) {
    this.neat = neat;
    this.fineTuneTracker = fineTuneTracker;
  }

  async make(
    fittest: Creature,
    previousFittest: Creature | undefined,
    genus: Genus,
    work?: EvolutionWork,
  ): Promise<Creature[]> {
    if (!(await continueEvolution(work))) return [];

    const fittestUUID = CreatureUtil.makeUUID(fittest);

    const uniqueUUID = new Set<string>([fittestUUID]);

    const tmpFineTunePopulation = [];

    let tmpPreviousFittest: Creature | undefined = undefined;
    // Add previousFittest first if it's different from fittest and not null
    if (
      previousFittest
    ) {
      const previousUUID = CreatureUtil.makeUUID(previousFittest);
      if (!uniqueUUID.has(previousUUID)) {
        if (
          hasUsableScore(previousFittest.score) && hasUsableScore(fittest.score)
        ) {
          if (previousFittest.score < fittest.score) {
            tmpPreviousFittest = previousFittest;
            tmpFineTunePopulation.push(previousFittest);
          } else if (previousFittest.score > fittest.score) {
            throw new ValidationError(
              `Previous fittest has a higher score than fittest, this should not happen`,
              "OTHER",
            );
          }
        } else {
          throw new ValidationError(
            "Previous fittest has no score, excluded from fine tune population",
            "OTHER",
          );
        }

        uniqueUUID.add(previousUUID);
      }
    }

    work?.report("fine-tune-restore", fittest);
    const restoredCreature = restoreSource(fittest);

    if (restoredCreature) {
      CreatureUtil.makeUUID(restoredCreature);
      if (!tmpPreviousFittest) {
        tmpPreviousFittest = restoredCreature;
      }
    }

    // The UUID hash of every population member below is a sub-step of its own.
    work?.report("fine-tune-uuid", fittest);
    // Add remaining creatures from the population excluding fittest and previousFittest
    for (const creature of this.neat.population) {
      const creatureUUID = CreatureUtil.makeUUID(creature);
      if (!uniqueUUID.has(creatureUUID)) {
        if (hasUsableScore(creature.score) && hasUsableScore(fittest.score)) {
          if (creature.score < fittest.score) {
            if (!tmpPreviousFittest) {
              tmpPreviousFittest = creature;
            }
            tmpFineTunePopulation.push(creature);
          } else if (creature.score > fittest.score) {
            throw new ValidationError(
              `Previous fittest has a higher score than fittest, this should not happen`,
              "OTHER",
            );
          }
        } else {
          throw new ValidationError(
            `Creature ${creatureUUID} has invalid score`,
            "OTHER",
          );
        }

        uniqueUUID.add(creatureUUID);
      }
    }

    let fineTunedPopulation: Creature[] = [];
    if (!tmpPreviousFittest) {
      getLogger().warn(
        "Failed to find previous fittest creature, all the same score as fittest. Skipping fine tuning.",
      );
    } else {
      /** Issue #1323: Adaptive fine-tune population size based on improvement rate */
      const fineTunePopSize = this.fineTuneTracker
        ? this.fineTuneTracker.calculatePopSize(
          this.neat.config.populationSize,
          this.neat.population.length,
          this.neat.config.elitism,
          this.neat.trainingComplete.length,
        )
        : Math.max(
          Math.ceil(
            this.neat.config.populationSize / 5,
          ),
          this.neat.config.populationSize - this.neat.population.length -
            this.neat.config.elitism -
            this.neat.trainingComplete.length,
        );

      const tunedUUID = new Set<string>();

      tunedUUID.add(fittestUUID);
      // Every pairing below compacts this same fittest, so do it once.
      const offThread = compactOnWorkerPool(this.neat);
      const compactOnce = createCompactOnce(
        fittest,
        this.neat.config.feedbackLoop,
        offThread,
      );
      assert(tmpPreviousFittest.uuid, "tmpPreviousFittest UUID is undefined");
      tunedUUID.add(tmpPreviousFittest.uuid);
      if (fittestUUID !== tmpPreviousFittest.uuid) {
        work?.report(
          "fineTuneImprovement",
          tmpPreviousFittest,
          `${fineTunedPopulation.length}/${fineTunePopSize}`,
        );
        fineTunedPopulation = await fineTuneImprovementCooperatively(
          work,
          fittest,
          tmpPreviousFittest,
          this.neat.config.feedbackLoop,
          fineTunePopSize - 1,
          false,
          this.neat.config.quantumStep,
          compactOnce,
        );
        logApproach(fittest, tmpPreviousFittest);
      }

      if (restoredCreature) {
        const restoredUUID = restoredCreature.uuid;
        assert(restoredUUID);
        if (!tunedUUID.has(restoredUUID) && !work?.abandoned()) {
          tunedUUID.add(restoredUUID);
          work?.report(
            "fineTuneImprovement",
            restoredCreature,
            `${fineTunedPopulation.length}/${fineTunePopSize}`,
          );
          const restoredTunedPopulation =
            await fineTuneImprovementCooperatively(
              work,
              fittest,
              restoredCreature,
              this.neat.config.feedbackLoop,
              2,
              false,
              this.neat.config.quantumStep,
              compactOnce,
            );

          // Issue #2900: stack-safe append; fineTunedPopulation scales with
          // populationSize via fineTunePopSize, so spreading risks RangeError.
          appendAll(fineTunedPopulation, restoredTunedPopulation);
        }
      } else if (!work?.abandoned()) {
        work?.report(
          "retry",
          undefined,
          `${fineTunedPopulation.length}/${fineTunePopSize}`,
        );
        const retryPopulation = await retryCooperatively(
          genus.population,
          this.neat.config.feedbackLoop,
          undefined,
          this.neat.config.quantumStep,
          work,
          offThread,
        );
        appendAll(fineTunedPopulation, retryPopulation);
      }

      for (let attempts = 0; attempts < 12; attempts++) {
        // Issue #4231: stop admitting pairings once the work is abandoned.
        if (work?.abandoned()) break;
        /**
         * Now, after we do the fine tuning of the fittest versus the previous fittest,
         * I want to find another creature from the same species of the fittest creature ( but not the fittest or previous fittest creatures)
         * and perform the fine tuning comparing the fittest creature to another within the species.
         *
         * We should favour the highest score creatures in that species.
         */

        const speciesFineTunePopSize = fineTunePopSize -
          fineTunedPopulation.length;

        if (speciesFineTunePopSize < 1) break;

        const speciesKey = Species.calculateKey(fittest);
        const species = genus.speciesMap.get(speciesKey);

        if (species) {
          if (species.creatures.length > 0) { // Ensure there's more than one to choose from
            let eligibleCreatures = species.creatures.filter((creature) =>
              !tunedUUID.has((creature as { uuid: string }).uuid)
            );

            /** If there is no eligible creatures try find the closest species. */
            if (eligibleCreatures.length === 0) {
              const closestSpecies = genus.findClosestMatchingSpecies(fittest);
              if (closestSpecies) {
                if (closestSpecies && closestSpecies.creatures.length > 0) {
                  eligibleCreatures = closestSpecies.creatures.filter(
                    (creature) =>
                      !tunedUUID.has((creature as { uuid: string }).uuid),
                  );
                }
              }
            }

            if (eligibleCreatures.length > 0) {
              // Introduce random selection, weighted towards higher score creatures
              const nextBestCreature = this.weightedRandomSelect(
                eligibleCreatures,
              );

              assert(nextBestCreature.uuid, "Creature UUID is undefined");
              tunedUUID.add(nextBestCreature.uuid);
              work?.report(
                "fineTuneImprovement",
                nextBestCreature,
                `${fineTunedPopulation.length}/${fineTunePopSize}`,
              );
              const extendedTunedPopulation =
                // deno-lint-ignore no-await-in-loop
                await fineTuneImprovementCooperatively(
                  work,
                  fittest,
                  nextBestCreature,
                  this.neat.config.feedbackLoop,
                  speciesFineTunePopSize,
                  false,
                  this.neat.config.quantumStep,
                  compactOnce,
                );

              appendAll(fineTunedPopulation, extendedTunedPopulation);
            }
          }
        } else {
          throw new ValidationError(
            `No species found for key ${speciesKey}`,
            "OTHER",
          );
        }

        if (work?.abandoned()) break;

        const extendedFineTunePopSize = fineTunePopSize -
          fineTunedPopulation.length;
        if (extendedFineTunePopSize > 0 && tmpFineTunePopulation.length > 0) {
          /* Choose a creature from near the top of the list. */
          const rng = getRandomNumberGenerator();
          const location = Math.floor(
            tmpFineTunePopulation.length * rng.random() * rng.random(),
          );

          const extendedPreviousFittest = tmpFineTunePopulation[location];
          if (!extendedPreviousFittest) {
            throw new ValidationError(
              `No creature found at location ${location} in tmpFineTunePopulation.`,
              "OTHER",
            );
          }
          assert(extendedPreviousFittest.uuid, "Creature UUID is undefined");
          tunedUUID.add(extendedPreviousFittest.uuid);
          work?.report(
            "fineTuneImprovement",
            extendedPreviousFittest,
            `${fineTunedPopulation.length}/${fineTunePopSize}`,
          );
          const extendedTunedPopulation =
            // deno-lint-ignore no-await-in-loop
            await fineTuneImprovementCooperatively(
              work,
              fittest,
              extendedPreviousFittest,
              this.neat.config.feedbackLoop,
              extendedFineTunePopSize,
              false,
              this.neat.config.quantumStep,
              compactOnce,
            );

          appendAll(fineTunedPopulation, extendedTunedPopulation);

          /* Remove the chosen creature from the array */
          tmpFineTunePopulation.splice(location, 1);
        } else {
          break;
        }
      }
    }

    for (const creature of fineTunedPopulation) {
      genus.addCreature(creature);
    }

    return fineTunedPopulation;
  }

  /* Assuming weightedRandomSelect selects based on score, weighting higher scores more heavily.*/

  weightedRandomSelect(creatures: Creature[]) {
    let totalWeight = 0;
    for (let i = 0; i < creatures.length; i++) {
      totalWeight += 1 / (i + 1);
    }
    let random = getRandomNumberGenerator().random() * totalWeight;

    for (let i = 0; i < creatures.length; i++) {
      random -= 1 / (i + 1);
      if (random <= 0) {
        return creatures[i];
      }
    }
    return creatures[0]; // Fallback to the first creature if no selection occurs
  }
}
