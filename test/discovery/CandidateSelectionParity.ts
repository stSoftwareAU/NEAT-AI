import { assert, assertEquals } from "@std/assert";
import { callNeatAi, closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";

/**
 * The choice of what discovery evaluates, through the Rust library. The parity
 * gate runs this by name (Issue #4469).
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
