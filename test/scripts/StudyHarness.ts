/**
 * The shared stand-ins of the in-process evolution studies
 * (`scripts/lib/studyHarness.ts`): the corpus is deterministic, the score is a
 * real activation over it, and the diversity number comes from the production
 * genetic distance.
 */

import { assert, assertAlmostEquals, assertEquals } from "@std/assert";
import {
  type ABSettings,
  buildCorpus,
  DEFAULT_AB_SETTINGS,
  meanGeneticDistance,
  scoreCreature,
} from "../../scripts/lib/studyHarness.ts";
import { Creature } from "@creature";

/** A corpus small enough for a unit test. */
const SMALL: ABSettings = {
  ...DEFAULT_AB_SETTINGS,
  corpusRecords: 120,
  populationSize: 10,
  generations: 4,
  elitism: 2,
};

Deno.test("study harness — the corpus is deterministic given the seed", () => {
  const first = buildCorpus(SMALL);
  const second = buildCorpus(SMALL);
  assertEquals(first.length, SMALL.corpusRecords);
  for (let i = 0; i < first.length; i++) {
    assertEquals(first[i].target, second[i].target);
    assertEquals(Array.from(first[i].input), Array.from(second[i].input));
  }
  const other = buildCorpus({ ...SMALL, seed: SMALL.seed + 1 });
  assert(
    other.some((record, i) => record.target !== first[i].target),
    "a different seed must produce a different corpus",
  );
});

Deno.test("study harness — scoring is a real activation and a stride costs less", () => {
  const corpus = buildCorpus(SMALL);
  const creature = new Creature(2, 1, { layers: [{ count: 2 }] });
  const exact = scoreCreature(creature, corpus);
  assertEquals(exact.records, corpus.length);
  assert(exact.score <= 0, "the score is -MSE, so it is never positive");

  const cheap = scoreCreature(creature, corpus, 4);
  assertEquals(cheap.records, Math.ceil(corpus.length / 4));
  assert(cheap.records < exact.records, "a stride scores fewer records");
});

Deno.test("study harness — mean genetic distance is bounded and self-zero", () => {
  const creature = new Creature(2, 1, { layers: [{ count: 2 }] });
  assertAlmostEquals(meanGeneticDistance([creature, creature]), 0, 1e-9);
  assertEquals(meanGeneticDistance([creature]), 0);

  const other = new Creature(2, 1, { layers: [{ count: 3 }, { count: 2 }] });
  const distance = meanGeneticDistance([creature, other]);
  assert(distance >= 0 && distance <= 1, `distance ${distance} out of range`);
});
