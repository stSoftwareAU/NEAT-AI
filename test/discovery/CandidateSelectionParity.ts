import { assert, assertEquals, assertThrows } from "@std/assert";
import { dirname } from "@std/path/dirname";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { Creature } from "@creature";
import { filterCandidatesForEvaluation } from "@discovery/CandidateFiltering.ts";
import type { DiscoveryCandidate } from "@discovery/DiscoveryCandidates.ts";
import { recordFailureSync } from "@discovery/FailureCache.ts";
import { recordSuccessSync } from "@discovery/SuccessCache.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { callNeatAi, closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";

/**
 * The choice of what discovery evaluates, through the Rust library. The parity
 * gate runs these by name (Issue #4469).
 */

interface Recorded {
  name: string;
  draws: number[];
  candidates: {
    change: { type: string; expectedErrorReduction?: number | string };
    cached?: boolean;
  }[];
  selected: number[];
  skipped: number[];
  lines: string[];
}
const recorded: Recorded[] = JSON.parse(
  Deno.readTextFileSync(
    "test/fixtures/discovery/candidate-selection/cases.json",
  ),
);

/** Takes `neuronUuid` out. */
function removal(neuronUuid: string): DiscoveryCandidate {
  return {
    creature: new Creature(2, 1),
    change: {
      type: "remove-low-impact",
      description: "",
      removalCandidate: {
        neuronUuid,
        totalError: 1,
        impact: 0,
        reason: "low-impact",
      },
    },
  };
}

Deno.test("candidate_filter_recorded_draw_parity", () => {
  assert(recorded.length > 80);
  for (const { selected, skipped, lines, draws, ...given } of recorded) {
    const spare = given.candidates.slice(draws.length).map(() => 0.5);
    const answer = callNeatAi("discovery.selectCandidates", {
      ...given,
      // The recording spells out the numbers that JSON doesn't have.
      candidates: given.candidates.map(({ change, cached }) => ({
        change: {
          ...change,
          expectedErrorReduction: change.expectedErrorReduction === undefined
            ? undefined
            : Number(change.expectedErrorReduction),
        },
        cached,
      })),
      draws: [...draws, ...spare],
    });
    const expected = { selected, skipped, lines, drawsUsed: draws.length };
    assertEquals(answer, expected, given.name);
  }
  closeNeatAiLibrary();
});

Deno.test("candidate_filter_cache_errors", () => {
  const folder = Deno.makeTempDirSync();
  try {
    const candidates = [removal("hidden-1")];
    const damaged = `${folder}/remove-low-impact/` +
      "v2_remove-low-impact_hidden-1.json";
    Deno.mkdirSync(dirname(damaged));
    Deno.writeTextFileSync(damaged, "{ cut sh");

    for (const cache of ["failureCacheDir", "successCacheDir"]) {
      const error = assertThrows(
        () =>
          filterCandidatesForEvaluation(candidates, 1, createNeatConfig({}), {
            [cache]: folder,
          }),
        DiscoveryError,
        damaged,
      );
      // The cause: what is wrong with the file.
      assert(/line 1 column \d/.test(error.message), error.message);
    }
  } finally {
    Deno.removeSync(folder, { recursive: true });
    closeNeatAiLibrary();
  }
});

Deno.test("candidate_filter_reads_both_caches", () => {
  const folder = Deno.makeTempDirSync();
  try {
    const [failed, worked, untried] = ["hidden-1", "hidden-2", "hidden-3"]
      .map(removal);
    const failureCacheDir = `${folder}/failures`;
    const successCacheDir = `${folder}/successes`;
    const result = {
      originalScore: 0,
      candidateScore: 0,
      scoreDelta: 0,
      error: 1,
    };
    recordFailureSync(failureCacheDir, failed, result);
    // It only remembers which neuron when it is told what it started from.
    recordSuccessSync(successCacheDir, worked, result, new Creature(2, 1));

    const { filtered, skipped } = filterCandidatesForEvaluation(
      [failed, worked, untried],
      1,
      createNeatConfig({
        discoveryMinCandidatesPerCategory: { removeLowImpact: 1 },
      }),
      { failureCacheDir, successCacheDir },
    );
    assertEquals(filtered, [untried]);
    assertEquals(skipped, [worked]);
  } finally {
    Deno.removeSync(folder, { recursive: true });
    closeNeatAiLibrary();
  }
});
