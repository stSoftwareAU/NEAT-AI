/**
 * Reads `test/fixtures/breed/parents/cases.json` and asks the TypeScript for its
 * answers (Issue #4476). The replay test compares them with the recorded ones;
 * `test/fixtures/breed/parents/record.ts` writes them down.
 */
import { assert, assertEquals } from "@std/assert";
import {
  type AdaptiveTournamentBounds,
  calculateAdaptiveTournamentSize,
} from "@breed/AdaptiveTournamentSize.ts";
import { FitnessRanking } from "@breed/FitnessRanking.ts";
import { geneticCompatibility } from "@breed/GeneticCompatibility.ts";
import {
  buildAdjustedFitnessMap,
  buildGroupRelativeAdvantageMap,
  selectMostDiverseFather,
  softCompatibilityGate,
} from "@breed/ParentSelection.ts";
import { Creature } from "@creature";
import { Genus } from "@neat/Genus.ts";
import { Species } from "@neat/Species.ts";
import {
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

export const PARENTS = new URL(
  "../fixtures/breed/parents/cases.json",
  import.meta.url,
);

/** `null` stands for no score, or for no answer. */
type Score = number | null;

interface Case<Expected> {
  name: string;
  notes: string;
  expected: Expected;
}
interface Scored extends Case<number> {
  scores: Score[];
  draws: number[];
}
interface Cohort extends Case<Score[]> {
  scores: Score[];
  species: (string | null)[];
}
interface Compared extends Case<number> {
  compatibilities: number[];
}

export interface ParentCases {
  power: (Scored & { power: number })[];
  fitnessProportionate: Scored[];
  tournament: (Scored & { size: number; probability: number })[];
  tournamentSize:
    (Case<number> & AdaptiveTournamentBounds & { population: number })[];
  fitnessSharing: Cohort[];
  groupRelativeAdvantage: (
    & Cohort
    & NonNullable<Parameters<typeof buildGroupRelativeAdvantageMap>[1]>
  )[];
  softGate: (Compared & { power: number; maxDraws: number; draws: number[] })[];
  mostDiverse: Compared[];
}

export function readParentCases(): ParentCases {
  return JSON.parse(Deno.readTextFileSync(PARENTS));
}

/** Hidden neurons in every creature built for a compatibility. */
const HIDDEN = 20;

/** A creature that shares its first `shared` hidden neurons with every other. */
function creature(label: string, shared: number): Creature {
  const hidden = Array.from(
    { length: HIDDEN },
    (_, i) => i < shared ? `shared-${i}` : `${label}-${i}`,
  );
  return Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      ...hidden.map((uuid) => ({
        type: "hidden" as const,
        uuid,
        bias: 0,
        squash: "IDENTITY",
      })),
      { type: "output", uuid: "output-0", bias: 0, squash: "IDENTITY" },
    ],
    synapses: hidden.flatMap((uuid) => [
      { fromUUID: "input-0", toUUID: uuid, weight: 1 },
      { fromUUID: uuid, toUUID: "output-0", weight: 1 },
    ]),
  });
}

function scored(scores: Score[]): Creature[] {
  return scores.map((score, i) => {
    const candidate = creature(`candidate-${i}`, 0);
    candidate.uuid = `candidate-${i}`;
    if (score !== null) candidate.score = score;
    return candidate;
  });
}

/** Runs `choose` on exactly the draws given: one too many or too few throws. */
function withDraws<T>(draws: number[], choose: () => T): T {
  const generator = getRandomNumberGenerator();
  let used = 0;
  setRandomNumberGenerator({
    ...generator,
    random: () => {
      assert(used < draws.length, `more than ${draws.length} draws`);
      return draws[used++];
    },
  });
  try {
    const chosen = choose();
    assertEquals(used, draws.length, "draws used");
    return chosen;
  } finally {
    setRandomNumberGenerator(generator);
  }
}

function rankedChoice(
  { scores, draws }: Scored,
  choose: (ranking: FitnessRanking) => Creature,
): number {
  const candidates = scored(scores);
  const ranking = new FitnessRanking(candidates);
  return candidates.indexOf(withDraws(draws, () => choose(ranking)));
}

function perCandidate(
  { scores, species }: Cohort,
  build: (genus: Genus) => Map<string, number>,
): Score[] {
  const genus = new Genus();
  const candidates = scored(scores);
  candidates.forEach((candidate, i) => {
    genus.population.push(candidate);
    const key = species[i];
    if (key === null) return;
    const members = genus.speciesMap.get(key) ?? new Species(key);
    genus.speciesMap.set(key, members);
    members.addCreature(candidate);
    genus.creatureToSpeciesMap.set(candidate.uuid!, key);
  });
  const answers = build(genus);
  return candidates.map(({ uuid }) => answers.get(uuid!) ?? null);
}

function comparedChoice(
  { compatibilities, draws }: Compared & { draws: number[] },
  choose: (mother: Creature, candidates: Creature[]) => Creature,
): number {
  // None of these gets a UUID, because distances are remembered by UUID.
  const mother = creature("mother", HIDDEN);
  const candidates = compatibilities.map((compatibility, i) => {
    const candidate = creature(
      `candidate-${i}`,
      Math.round(compatibility * HIDDEN),
    );
    assertEquals(geneticCompatibility(mother, candidate), compatibility);
    return candidate;
  });
  return candidates.indexOf(
    withDraws(draws, () => choose(mother, candidates)),
  );
}

/** What the TypeScript answers, for each kind of case. */
export const ANSWERS: {
  [Kind in keyof ParentCases]: (
    recorded: ParentCases[Kind][number],
  ) => ParentCases[Kind][number]["expected"];
} = {
  power: (c) => rankedChoice(c, (ranking) => ranking.selectPower(c.power)),
  fitnessProportionate: (c) =>
    rankedChoice(c, (ranking) => ranking.selectFitnessProportionate()),
  tournament: (c) =>
    rankedChoice(
      c,
      (ranking) => ranking.selectTournament(c.size, c.probability),
    ),
  tournamentSize: (c) => calculateAdaptiveTournamentSize(c.population, c),
  fitnessSharing: (c) => perCandidate(c, buildAdjustedFitnessMap),
  groupRelativeAdvantage: (c) =>
    perCandidate(c, (genus) => buildGroupRelativeAdvantageMap(genus, c)),
  softGate: (c) =>
    comparedChoice(
      c,
      (mother, candidates) =>
        softCompatibilityGate(mother, candidates, c.power, c.maxDraws),
    ),
  mostDiverse: (c) =>
    comparedChoice({ ...c, draws: [] }, selectMostDiverseFather),
};

/** Calls `visit` with every case, its name and the TypeScript's answer to it. */
export function forEachCase(
  cases: ParentCases,
  visit: (
    name: string,
    recorded: Case<unknown>,
    answer: () => unknown,
  ) => void,
) {
  const kinds = Object.keys(ANSWERS) as (keyof ParentCases)[];
  assertEquals(Object.keys(cases).sort(), kinds.sort(), "kinds of case");
  for (const kind of kinds) {
    assert(cases[kind].length > 0, `no ${kind} cases`);
    const answer = ANSWERS[kind] as (recorded: Case<unknown>) => unknown;
    for (const recorded of cases[kind]) {
      visit(`${kind}: ${recorded.name}`, recorded, () => answer(recorded));
    }
  }
}
