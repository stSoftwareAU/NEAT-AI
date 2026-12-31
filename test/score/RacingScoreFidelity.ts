/** An ordinary run has only exact scores, and leaves no word of it (Issue #3931). */
import { assert, assertEquals } from "@std/assert";
import { SCORE_FIDELITY_TAG } from "@architecture/ScoreFidelity.ts";
import { Creature } from "@creature";
import { Mutation } from "@neat/Mutation.ts";
import { getTag } from "@stsoftware/tags/mod";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { withRngTestLock } from "../_rngTestLock.ts";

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
    } finally {
      setRandomNumberGenerator(previousRng);
    }
  });
});
