/**
 * `selectParent` hands each strategy the knobs of the config (Issue #2929).
 * What a strategy then chooses is NEAT-AI-core's to test.
 */
import { assertEquals } from "@std/assert";
import { FitnessRanking } from "@breed/FitnessRanking.ts";
import { selectParent } from "@breed/ParentSelection.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { Creature } from "@creature";
import { Selection } from "@methods/Selection.ts";
import {
  createSeededRng,
  resetGlobalRandomNumberGeneratorForTesting,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { initWasmForTests } from "../_initWasm.ts";

await initWasmForTests();

/** The best of these is the first, so a position is also a rank. */
const POPULATION = Array.from({ length: 100 }, (_, i) => {
  const creature = new Creature(1, 1);
  creature.uuid = `creature-${i}`;
  creature.score = 100 - i;
  return creature;
});

/** The ranks chosen by 50 calls of `choose` with the same random numbers. */
function ranks(choose: (ranking: FitnessRanking) => Creature): number[] {
  const ranking = new FitnessRanking(POPULATION);
  setRandomNumberGenerator(createSeededRng(2929));
  try {
    return Array.from(
      { length: 50 },
      () => POPULATION.indexOf(choose(ranking)),
    );
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
}

const CASES: [string, NeatOptions, (ranking: FitnessRanking) => Creature][] = [
  [
    "a power",
    { selection: Selection.POWER, selectionPressure: { power: 7 } },
    (ranking) => ranking.selectPower(7),
  ],
  [
    "fitness",
    { selection: Selection.FITNESS_PROPORTIONATE },
    (ranking) => ranking.selectFitnessProportionate(),
  ],
  [
    "a tournament of a tenth, by default",
    { selection: Selection.TOURNAMENT },
    (ranking) => ranking.selectTournament(10, 0.5),
  ],
  [
    "a tournament of its own size",
    {
      selection: Selection.TOURNAMENT,
      selectionPressure: {
        adaptiveTournament: false,
        tournamentSize: 25,
        tournamentProbability: 0.9,
      },
    },
    (ranking) => ranking.selectTournament(25, 0.9),
  ],
  [
    "a tournament of its own bounds",
    {
      selection: Selection.TOURNAMENT,
      selectionPressure: {
        adaptiveTournamentMinSize: 4,
        adaptiveTournamentSqrtExponent: 1,
        adaptiveTournamentCapFraction: 0.4,
      },
    },
    (ranking) => ranking.selectTournament(40, 0.5),
  ],
  [
    "a tournament of its own least size",
    {
      selection: Selection.TOURNAMENT,
      selectionPressure: { adaptiveTournamentMinSize: 60 },
    },
    (ranking) => ranking.selectTournament(60, 0.5),
  ],
];

for (const [name, options, direct] of CASES) {
  Deno.test(`the config chooses by ${name}`, () => {
    const config = createNeatConfig(options);
    assertEquals(
      ranks((ranking) => selectParent(ranking, config)),
      ranks(direct),
    );
  });
}
