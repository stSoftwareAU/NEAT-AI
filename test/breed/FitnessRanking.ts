/**
 * What `FitnessRanking` does around NEAT-AI-core's ranking: it finds each
 * creature's score, and turns the positions core answers back into creatures.
 * `RustParentChoiceParity.ts` replays core's recorded choices through here.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { addTag } from "@stsoftware/tags/mod";
import { FitnessRanking } from "@breed/FitnessRanking.ts";
import { Creature } from "@creature";
import { ValidationError } from "@errors/ValidationError.ts";
import { initWasmForTests } from "../_initWasm.ts";

await initWasmForTests();

/** A creature for each score, named by its position. */
function population(scores: (number | undefined)[]): Creature[] {
  return scores.map((score, position) => {
    const creature = new Creature(1, 1);
    creature.uuid = `creature-${position}`;
    creature.score = score;
    return creature;
  });
}

Deno.test("a population is ranked and totalled by score", () => {
  const creatures = population([2, 5, -3]);
  const ranking = new FitnessRanking(creatures);
  assertEquals(
    ranking.sortedPopulation.map((creature) => creatures.indexOf(creature)),
    [1, 0, 2],
  );
  const { totalFitness, minFitness, adjustedTotalFitness } = ranking;
  assertEquals([totalFitness, minFitness, adjustedTotalFitness], [4, -3, 13]);
  assertEquals(ranking.getScore("creature-1"), 5);
  assertThrows(() => ranking.getScore("nobody"), Error, "not found");
});

Deno.test("a score is the adjusted one, then the creature's, then its tag's", () => {
  const creatures = population([1, 2, undefined, NaN, undefined]);
  addTag(creatures[1], "score", "20");
  addTag(creatures[2], "score", "3");
  addTag(creatures[3], "score", "4");
  addTag(creatures[4], "score", "none");
  const adjusted = new Map([["creature-0", 10], ["creature-1", NaN]]);
  const ranking = new FitnessRanking(creatures, adjusted);
  assertEquals(
    creatures.map(({ uuid }) => ranking.getScore(uuid!)),
    [10, 2, 3, 4, -Infinity],
  );
  assert(ranking.sortedPopulation[4] === creatures[4]);
});

Deno.test("nobody to choose from is an error", () => {
  assertThrows(
    () => new FitnessRanking([]),
    ValidationError,
    "Population cannot be empty",
  );
  const ranking = new FitnessRanking(population([1]));
  assertThrows(
    () => ranking.selectTournament(0, 0.5),
    ValidationError,
    "No parent found in tournament",
  );
});
