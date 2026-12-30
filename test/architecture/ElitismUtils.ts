/**
 * Unit tests for ElitismUtils.
 *
 * Issue #1407: Targeted unit tests for architecture core - elitism selection,
 * population sorting by score, and verbose logging utilities.
 */

import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertThrows,
} from "@std/assert";
import { addTag, getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { logVerbose, rankGeneration } from "@architecture/ElitismUtils.ts";

/**
 * Helper to create a scored creature.
 */
function makeScoredCreature(score: number): Creature {
  const creature = new Creature(2, 1);
  creature.score = score;
  addTag(creature, "error", (1 - score).toString());
  return creature;
}

/** The scores of some creatures. */
function scores(creatures: Creature[]): (number | undefined)[] {
  return creatures.map((creature) => creature.score);
}

Deno.test("rankGeneration - puts the best first, in the same array", () => {
  const creatures = [0.2, 0.9, -5, 0.9].map(makeScoredCreature);
  const [low, best, lowest, equal] = creatures;
  const { averageScore } = rankGeneration(creatures);
  assertEquals(creatures, [best, equal, low, lowest]);
  assertAlmostEquals(averageScore, -0.75);
});

Deno.test("rankGeneration - keeps the best and trains the best", () => {
  const creatures = [1, 2, 3, 4].map(makeScoredCreature);
  const usual = rankGeneration([...creatures]);
  assertEquals([scores(usual.elitists), scores(usual.toTrain)], [[4], []]);
  const asked = rankGeneration([...creatures], { elitism: 3, trainPerGen: 2 });
  assertEquals(
    [scores(asked.elitists), scores(asked.toTrain)],
    [[4, 3, 2], [4, 3]],
  );
  const most = rankGeneration([...creatures], {
    elitism: 9,
    trainPerGen: Infinity,
  });
  assertEquals([most.elitists.length, most.toTrain.length], [4, 4]);
});

Deno.test("rankGeneration - the first generation keeps two", () => {
  const creatures = [1, 2, 3].map(makeScoredCreature);
  const { elitists } = rankGeneration(creatures, { first: true });
  assertEquals(scores(elitists), [3, 2]);
});

Deno.test("rankGeneration - a creature without a score is last and not trained", () => {
  const unscored = new Creature(2, 1);
  const creatures = [unscored, makeScoredCreature(-Infinity), 1, 2]
    .map((made) => typeof made === "number" ? makeScoredCreature(made) : made);
  const { toTrain, averageScore } = rankGeneration(creatures, {
    trainPerGen: 4,
  });
  assertEquals(scores(creatures), [2, 1, undefined, -Infinity]);
  assertEquals(scores(toTrain), [2, 1]);
  assertEquals(averageScore, -Infinity);
});

Deno.test("rankGeneration - refuses an empty generation", () => {
  assertThrows(
    () => rankGeneration([]),
    Error,
    "Population must have creatures",
  );
});

// --- logVerbose tests ---

Deno.test("logVerbose - marks trained creatures as notified", () => {
  const creature = makeScoredCreature(0.8);
  addTag(creature, "trainID", "test-train-001");
  addTag(creature, "untrained-error", "0.5");

  logVerbose([creature]);

  assertEquals(getTag(creature, "notified"), "Yes");
});

Deno.test("logVerbose - skips already-notified creatures", () => {
  const creature = makeScoredCreature(0.8);
  addTag(creature, "trainID", "test-train-001");
  addTag(creature, "untrained-error", "0.5");
  addTag(creature, "notified", "Yes");

  logVerbose([creature]);
  assertEquals(getTag(creature, "trainMsg"), null);
});

Deno.test("logVerbose - handles creatures without trainID", () => {
  const creature = makeScoredCreature(0.5);

  logVerbose([creature]);
  assertEquals(getTag(creature, "notified"), null);
});

Deno.test("logVerbose - sets trainMsg tag for trained creatures", () => {
  const creature = makeScoredCreature(0.8);
  addTag(creature, "trainID", "test-train-002");
  addTag(creature, "untrained-error", "0.9");
  addTag(creature, "approach", "compact");

  logVerbose([creature]);

  const trainMsg = getTag(creature, "trainMsg");
  assert(trainMsg !== undefined, "trainMsg tag should be set");
  assert(
    typeof trainMsg === "string" && trainMsg.length > 0,
    "trainMsg should be a non-empty string",
  );
});

Deno.test("logVerbose - a creature made by a CRISPR is compared with its source", () => {
  const [source, made] = [0.4, 0.8].map(makeScoredCreature);
  source.uuid = "source";
  addTag(made, "CRISPR-SOURCE", "source");
  logVerbose([source, made]);
  assertEquals(getTag(made, "notified"), "Yes");
  assertEquals(getTag(source, "notified"), null);
});
