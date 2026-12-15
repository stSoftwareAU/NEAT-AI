/**
 * The score-fidelity tag racing writes (Issues #3928, #3931).
 *
 * Racing is the one path in the build that produces an approximate score: a
 * creature abandoned mid-corpus. These tests pin that the tag it carries says
 * so, that an exact-only check refuses it, that a later full-corpus rescore
 * clears it, and that a default run tags nothing, so its exported creatures
 * keep their shape.
 */

import { assert, assertEquals, assertThrows } from "@std/assert";
import { getTag } from "@stsoftware/tags/mod";
import { rankAbandonedBelowScored } from "../../src/score/RacingRanking.ts";
import {
  assertExactScore,
  refreshExactScoreFidelity,
  SCORE_FIDELITY_TAG,
  scoreFidelity,
} from "@architecture/ScoreFidelity.ts";
import { ScoreFidelityError } from "@errors/ScoreFidelityError.ts";
import { buildForwardOnlyPopulation } from "./_racingFixtures.ts";
import { Creature } from "@creature";
import { Mutation } from "@neat/Mutation.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { withRngTestLock } from "../_rngTestLock.ts";

/** Three creatures, the last abandoned after `recordsScored` of 1000. */
function abandonLast(recordsScored: number): Creature[] {
  const population = buildForwardOnlyPopulation(3);
  population[0].score = 0.9;
  population[1].score = 0.5;
  rankAbandonedBelowScored(population, [{
    creature: population[2],
    partialError: 0.8,
    recordsScored,
    corpusRecords: 1000,
  }]);
  return population;
}

Deno.test("racing score fidelity — an abandoned creature carries its partial fidelity", () => {
  const population = abandonLast(250);

  assertEquals(scoreFidelity(population[2]), 0.25);
  // The creatures that finished the corpus were never approximated.
  for (const creature of [population[0], population[1]]) {
    assertEquals(getTag(creature, SCORE_FIDELITY_TAG), null);
  }
});

Deno.test("racing score fidelity — an abandoned creature is refused every exact-only slot", () => {
  const population = abandonLast(100);

  const abandoned = population[2];
  for (const slot of ["elitism", "previousFittest", "export"]) {
    const error = assertThrows(
      () => assertExactScore(abandoned, slot),
      ScoreFidelityError,
    );
    assertEquals(error.reason, "APPROXIMATE_SCORE");
    assert(error.message.includes(slot), error.message);
  }
  // And the fully-scored creatures pass the same check untouched.
  assertExactScore(population[0], "elitism");
  assertExactScore(population[1], "elitism");
});

Deno.test("racing score fidelity — a full-corpus rescore clears the stale fidelity", () => {
  const population = abandonLast(100);

  // The next generation scores it over the whole corpus, exactly as
  // `Fitness` does on both the batch and the per-creature path.
  refreshExactScoreFidelity(population[2]);
  assertEquals(scoreFidelity(population[2]), 1);
  assertExactScore(population[2], "elitism");
});

Deno.test("racing score fidelity — a default evolve tags nothing", async () => {
  await withRngTestLock(async () => {
    const previousRng = getRandomNumberGenerator();
    try {
      setRandomNumberGenerator(createSeededRng(3931));
      const trainingSet = [
        { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
        { input: new Float32Array([0, 1]), output: new Float32Array([0]) },
        { input: new Float32Array([1, 0]), output: new Float32Array([0]) },
        { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
      ];
      const creature = new Creature(2, 1);
      const result = await creature.evolveDataSet(trainingSet, {
        mutation: Mutation.FFW,
        elitism: 4,
        mutationRate: 0.5,
        populationSize: 20,
        iterations: 12,
        threads: 1,
      });

      assert(Number.isFinite(result.error), `error was ${result.error}`);
      // No creature acquired a fidelity tag, so the exported creature has the
      // same shape as one from a build without racing.
      assertEquals(getTag(creature, SCORE_FIDELITY_TAG), null);
      assertEquals(scoreFidelity(creature), null);
    } finally {
      setRandomNumberGenerator(previousRng);
    }
  });
});
