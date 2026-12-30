/**
 * A run says the same about the same creatures whether the scorer program or
 * the library scores them (Issues #3853, #3854, #3870).
 *
 * This runs the real `rust_scorer`, and is left out where there is none.
 * `quality.sh` always has one.
 */
import { assert, assertEquals } from "@std/assert";
import { BUILT_IN_COST_NAMES } from "@costs";
import { evolveDir } from "@creature/EvolveDir.ts";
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
      /** The best error among the creatures that a seeded run starts with. */
      const errorOf = async (byProgram: boolean, magnitude: number) => {
        const config = byProgram ? liveScorerConfig : libraryScorerConfig;
        const { error, scorerUtilisation: used } = await evolveDir(
          buildScoringCreature(false, magnitude),
          dir,
          {
            seed: 3870,
            costName,
            costOfGrowth: 0,
            iterations: 1,
            populationSize: 4,
            threads: 1,
            trainPerGen: 0,
            discoverySampleRate: -1,
            rustScorer: { ...config(BINARY!), batch: true },
          },
        );
        const counts = [
          used.creaturesBatchScored,
          used.creaturesPerCreatureScored,
        ];
        assertEquals(counts.map((count) => count > 0), [byProgram, !byProgram]);
        return error;
      };
      try {
        const errors = await Promise.all(
          [1, 0.5].map((magnitude) =>
            Promise.all([true, false].map((by) => errorOf(by, magnitude)))
          ),
        );
        for (const [program, library] of errors) {
          assert(
            // They add up in another order.
            relativeDifference(program, library) <= 1e-6,
            `the program says ${program}, the library ${library}`,
          );
        }
        // The two starts are told apart.
        assert(relativeDifference(errors[0][1], errors[1][1]) > 1e-4);
      } finally {
        await Deno.remove(dir, { recursive: true });
      }
    },
  })
);
