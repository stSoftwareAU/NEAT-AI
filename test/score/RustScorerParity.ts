/**
 * The scorer program and the library say the same about the same creatures
 * (Issues #3853, #3854, #3870).
 *
 * This runs the real `rust_scorer`, and is left out where there is none.
 * `quality.sh` always has one.
 */
import { assert, assertEquals } from "@std/assert";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { BUILT_IN_COST_NAMES } from "@costs";
import { usualConfig } from "@config/NeatConfig.ts";
import { TestWorker } from "../_worker.ts";
import {
  buildScoringCreature,
  libraryScorerConfig,
  liveScorerConfig,
  makeScoringDataDir,
  relativeDifference,
  resolveRustScorerBinary,
} from "./NativeScorerFixtures.ts";

const BINARY = resolveRustScorerBinary();

BUILT_IN_COST_NAMES.forEach((costName) =>
  Deno.test({
    name: `the scorer program and the library agree on ${costName}`,
    ignore: BINARY === undefined,
    async fn() {
      const dir = makeScoringDataDir();
      const lane = new TestWorker(dir, costName);
      // The second has a loop, and weights that tell the two apart.
      const creatures = [
        buildScoringCreature(false),
        buildScoringCreature(true, 0.5),
      ];
      for (const creature of creatures) CreatureUtil.makeUUID(creature);
      const scoresOf = async (byProgram: boolean) => {
        const config = byProgram ? liveScorerConfig : libraryScorerConfig;
        const { response } = lane.score(creatures, {
          scored: [],
          costOfGrowth: 0,
          feedbackLoop: false,
          rustScorer: { ...config(BINARY!), batch: true },
          racing: usualConfig().racing,
          elitism: 2,
          threads: 1,
        });
        const answer = (await response).evaluate!;
        assertEquals(
          [answer.calls, answer.byProgram, answer.byLibrary],
          byProgram ? [1, 2, 0] : [0, 0, 2],
        );
        return answer.scores.map(({ error }) => Number(error));
      };
      try {
        const program = await scoresOf(true);
        const library = await scoresOf(false);
        assert(relativeDifference(library[0], library[1]) > 1e-4);
        program.forEach((error, at) =>
          assert(
            // They add up in another order.
            relativeDifference(error, library[at]) <= 1e-6,
            `creature ${at}: the program says ${error}, the library ` +
              `${library[at]}`,
          )
        );
      } finally {
        lane.terminate();
        await Deno.remove(dir, { recursive: true });
      }
    },
  })
);
