/**
 * Tests for GroupRelativeAdvantage (Issue #2527).
 *
 * The advantage of a whole cohort is NEAT-AI-core's, tested there (Issue #4480).
 */

import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import {
  computeAdvantageStats,
  DEFAULT_ADVANTAGE_CLIP,
  DEFAULT_ADVANTAGE_EPS,
  normaliseDeltaWithCohortStd,
} from "@neat/GroupRelativeAdvantage.ts";
import * as advantageModule from "@neat/GroupRelativeAdvantage.ts";

Deno.test("GRPO advantage: default clip is ±10", () => {
  // sanity-check the exported constant matches the docstring.
  assertEquals(DEFAULT_ADVANTAGE_CLIP, 10);
  assert(DEFAULT_ADVANTAGE_EPS > 0 && DEFAULT_ADVANTAGE_EPS < 1e-3);
});

Deno.test(
  "GRPO advantage: DEFAULT_MIN_COHORT_SIZE is not part of the module surface (Issue #3148)",
  () => {
    // The unused export was removed; nothing wires a min-cohort default in.
    assert(
      !("DEFAULT_MIN_COHORT_SIZE" in advantageModule),
      "DEFAULT_MIN_COHORT_SIZE must not be exported — it had no consumer",
    );
  },
);

Deno.test("computeAdvantageStats: skips non-finite entries", () => {
  const stats = computeAdvantageStats([1, NaN, 3, Infinity, 5]);
  assertEquals(stats.count, 3);
  assertAlmostEquals(stats.mean, (1 + 3 + 5) / 3, 1e-9);
});

Deno.test("computeAdvantageStats: zero-length cohort", () => {
  const stats = computeAdvantageStats([]);
  assertEquals(stats, { mean: 0, std: 0, count: 0 });
});

Deno.test("normaliseDeltaWithCohortStd: divides delta by std + eps", () => {
  // delta=2, std=1 → ~2 (eps is tiny).
  const v = normaliseDeltaWithCohortStd(2, 1);
  assertAlmostEquals(v, 2, 1e-6);
});

Deno.test(
  "normaliseDeltaWithCohortStd: zero-std cohort still finite (no divide by zero)",
  () => {
    const v = normaliseDeltaWithCohortStd(2, 0);
    assert(Number.isFinite(v));
  },
);

Deno.test("normaliseDeltaWithCohortStd: clipped symmetrically", () => {
  // huge raw delta on a tiny cohortStd; clip 5 must bound the result.
  const v = normaliseDeltaWithCohortStd(1_000, 0.0001, { clip: 5 });
  assertEquals(v, 5);
  const vNeg = normaliseDeltaWithCohortStd(-1_000, 0.0001, { clip: 5 });
  assertEquals(vNeg, -5);
});

Deno.test(
  "normaliseDeltaWithCohortStd: non-finite delta returns 0",
  () => {
    assertEquals(normaliseDeltaWithCohortStd(NaN, 1), 0);
    assertEquals(normaliseDeltaWithCohortStd(Infinity, 1), 0);
  },
);
