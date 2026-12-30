/**
 * The parents that Rust chooses for the TypeScript that breeds them (Issue #4500).
 *
 * How they are chosen is tested in `neat-ai/src/breeding/tests.rs` and in
 * NEAT-AI-core (`neat-core/tests/parent_choice.rs`). Here the settings, the scores
 * and the hidden neurons reach Rust, and a father who cannot be loaded makes way
 * for another (Issue #2523).
 */
import {
  assert,
  assertEquals,
  assertStrictEquals,
  assertThrows,
} from "@std/assert";
import { stub } from "@std/testing/mock";
import { addTag } from "@stsoftware/tags/mod";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Breed } from "@breed/Breed.ts";
import { type ParentPair, ParentPairs } from "@breed/ParentPairs.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { Creature } from "@creature";
import { TopologyError } from "@errors/TopologyError.ts";
import { Selection } from "@methods/Selection.ts";
import { Genus } from "@neat/Genus.ts";
import {
  createSeededRng,
  resetGlobalRandomNumberGeneratorForTesting,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { initWasmForTests } from "../_initWasm.ts";

await initWasmForTests();

/** A creature with a chain of `hidden` neurons, known by its bias. */
function creature(bias: number, hidden: string[], score?: number): Creature {
  const chain = ["input-0", ...hidden, "output-0"];
  const made = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      ...hidden.map((uuid) => ({
        type: "hidden" as const,
        uuid,
        squash: "TANH",
        bias,
      })),
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias },
    ],
    synapses: chain.slice(1).map((toUUID, i) => ({
      fromUUID: chain[i],
      toUUID,
      weight: 0.5,
    })),
  });
  CreatureUtil.makeUUID(made);
  made.score = score;
  return made;
}

/** Ten creatures in the same species. The first is the best, the last the worst. */
const TEN = Array.from(
  { length: 10 },
  (_, place) => creature(place, [`hidden-${place}`], 100 - place),
);

const ANYWHERE: NeatOptions = {
  selection: Selection.POWER,
  globalBreedingRate: 1,
};

function pairsOf(
  creatures: Creature[],
  options: NeatOptions,
  count: number,
): ParentPairs {
  const genus = new Genus();
  for (const creature of creatures) genus.addCreature(creature);
  genus.updateSpeciesStatistics();
  return new ParentPairs(genus, createNeatConfig(options), count);
}

function all(pairs: ParentPairs): ParentPair[] {
  const made: ParentPair[] = [];
  for (let pair = pairs.next(); pair; pair = pairs.next()) made.push(pair);
  return made;
}

/** A creature's place in {@link TEN}: its bias, which a father's copy keeps. */
function place(creature: Creature): number {
  return creature.neurons.at(-1)!.bias;
}

/** Runs `work` with the same random numbers each time. */
function seeded<T>(work: () => T): T {
  setRandomNumberGenerator(createSeededRng(4500));
  try {
    return work();
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
}

Deno.test("a father is never the mother, and there are as many pairs as asked", () => {
  const pairs = all(pairsOf(TEN, ANYWHERE, 50));
  assertEquals(pairs.length, 50);
  for (const { mother, father } of pairs) {
    assert(TEN.includes(mother), "the mother is one of the genus");
    assert(!TEN.includes(father), "the father is a copy");
    assert(place(father) !== place(mother));
  }
});

Deno.test("a creature by itself has nobody to breed with", () => {
  assertEquals(all(pairsOf(TEN.slice(0, 1), ANYWHERE, 5)), []);
});

Deno.test("each species provides its own mothers", () => {
  const genus = new Genus();
  const uuids = [1, 11].map((hidden) => {
    const members = [1, 2, 3].map((score) =>
      creature(
        score,
        Array.from({ length: hidden }, (_, i) => `${hidden}-${score}-${i}`),
        score,
      )
    );
    for (const member of members) genus.addCreature(member);
    return members[0].uuid!;
  });
  genus.updateSpeciesStatistics();
  const [small, large] = uuids.map((uuid) =>
    genus.creatureToSpeciesMap.get(uuid)!
  );
  const pairs = all(
    new ParentPairs(
      genus,
      createNeatConfig(ANYWHERE),
      5,
      undefined,
      new Map([[small, 2], [large, 3]]),
    ),
  );
  const species = pairs.map(({ mother }) =>
    genus.creatureToSpeciesMap.get(mother.uuid!)
  );
  assertEquals(species.sort(), [small, small, large, large, large].sort());
});

/** Settings, and where the average place of the mothers is with them. */
const MOTHERS: [string, NeatOptions, [number, number]][] = [
  [
    "a high power",
    { selection: Selection.POWER, selectionPressure: { power: 1e6 } },
    [0, 0],
  ],
  [
    "a tournament of ten",
    {
      selection: Selection.TOURNAMENT,
      selectionPressure: {
        adaptiveTournament: false,
        tournamentSize: 10,
        tournamentProbability: 1,
      },
    },
    [0.1, 1.5],
  ],
  [
    "a tournament of one",
    {
      selection: Selection.TOURNAMENT,
      selectionPressure: { adaptiveTournament: false, tournamentSize: 1 },
    },
    [3.5, 5.5],
  ],
  [
    "a tournament of as many as its own bounds",
    {
      selection: Selection.TOURNAMENT,
      selectionPressure: {
        adaptiveTournamentMinSize: 10,
        tournamentProbability: 1,
      },
    },
    [0.1, 1.5],
  ],
  [
    "in proportion to the scores",
    { selection: Selection.FITNESS_PROPORTIONATE },
    [3.5, 5.5],
  ],
];

for (const [name, options, [least, most]] of MOTHERS) {
  Deno.test(`the settings choose the mothers: ${name}`, () => {
    const pairs = seeded(() =>
      all(pairsOf(TEN, { fitnessSharing: { enabled: false }, ...options }, 200))
    );
    const places = pairs.map(({ mother }) => place(mother));
    const average = places.reduce((sum, place) => sum + place) / places.length;
    assert(average >= least && average <= most, `${average}`);
  });
}

Deno.test("a creature without a score has the one of its tag", () => {
  const scored = TEN.slice(5);
  const earlier = creature(0, ["hidden-earlier"]);
  addTag(earlier, "score", "1000");
  const options = { ...ANYWHERE, selectionPressure: { power: 1e6 } };
  const fathers = all(pairsOf([...scored, earlier], options, 20))
    .filter(({ mother }) => mother !== earlier)
    .map(({ father }) => place(father));
  assertEquals(new Set(fathers), new Set([0]));
});

const UNLIKE: [string, NeatOptions][] = [
  ["a power of zero", { compatibilityGating: { power: 0 } }],
  ["no gate", { compatibilityGating: { enabled: false } }],
];

for (const [name, options] of UNLIKE) {
  Deno.test(`${name} takes the father who is least like the mother`, () => {
    const shared = creature(1, ["a", "b"], 3);
    const half = creature(2, ["a", "c"], 2);
    // More neurons than the others, so that a mother cannot be mistaken for him.
    const stranger = creature(3, ["d", "e", "f"], 1);
    const pairs = all(pairsOf([shared, half, stranger], {
      ...ANYWHERE,
      ...options,
      diversityBreedingRate: 1,
      selectionPressure: { power: 1 },
    }, 30));
    assertEquals(pairs.length, 30);
    for (const { mother, father } of pairs) {
      if (mother !== stranger) assertEquals(place(father), 3);
    }
  });
}

const CORRUPT = { name: "corrupt", value: "true" };

/** Runs `work` while a creature with the {@link CORRUPT} tag cannot be loaded. */
function withCorrupt<T>(error: () => Error, work: () => T): T {
  const load = Creature.fromJSON.bind(Creature);
  using _stubbed = stub(Creature, "fromJSON", (json, validate) => {
    const { tags } = json as CreatureExport;
    if (tags?.some(({ name }) => name === CORRUPT.name)) throw error();
    return load(json, validate);
  });
  return work();
}

/** The best creature is corrupt, and so are as many more as asked. */
function someCorrupt(corrupt: number): Creature[] {
  return TEN.slice(0, 5).map((good, place) => {
    const made = creature(place, [`hidden-${place}`], good.score);
    if (place < corrupt) addTag(made, CORRUPT.name, CORRUPT.value);
    return made;
  });
}

const invalid = () =>
  new TopologyError("a connection goes back", "INVALID_CONNECTION");

Deno.test("a father who cannot be loaded makes way for another", () => {
  const pairs = pairsOf(someCorrupt(1), ANYWHERE, 40);
  const made = withCorrupt(invalid, () => all(pairs));
  assertEquals(made.length, 40);
  assert(pairs.corruptParentSkips > 0, "the best was tried");
  assert(made.every(({ father }) => place(father) !== 0));
});

Deno.test("when no father can be loaded there are no pairs, and no error", () => {
  const pairs = pairsOf(someCorrupt(5), ANYWHERE, 3);
  assertEquals(withCorrupt(invalid, () => all(pairs)), []);
  assert(pairs.corruptParentSkips >= 4, "everyone was tried");
});

Deno.test("config - tolerateCorruptParents defaults to true (Issue #2523)", () => {
  assertEquals(createNeatConfig({}).tolerateCorruptParents, true);
});

const FATAL: [string, NeatOptions, () => Error][] = [
  [
    "a corrupt father, when they are not tolerated",
    { tolerateCorruptParents: false },
    invalid,
  ],
  ["any other error", {}, () => new Error("the disk has gone")],
];

for (const [name, options, failure] of FATAL) {
  Deno.test(`${name} ends the run as it is`, async () => {
    const error = failure();
    const files = ["source_mother", "source_father", "invalid_father"]
      .map((file) => `./.${file}.json`);
    try {
      const pairs = pairsOf(someCorrupt(5), { ...ANYWHERE, ...options }, 1);
      const thrown = assertThrows(() =>
        withCorrupt(() => error, () => all(pairs))
      );
      assertStrictEquals(thrown, error);
      assertEquals(pairs.corruptParentSkips, 0);
    } finally {
      await Promise.all(files.map((file) => Deno.remove(file)));
    }
  });
}

/** A creature whose two outputs have the same hidden neuron. */
function parent(value: number, score: number, frozen?: true): Creature {
  const output = (uuid: string) => ({
    type: "output" as const,
    uuid,
    squash: "IDENTITY",
    bias: value,
  });
  const made = Creature.fromJSON({
    input: 1,
    output: 2,
    neurons: [
      { type: "hidden", uuid: "shared", squash: "TANH", bias: value, frozen },
      output("output-0"),
      output("output-1"),
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "shared", weight: value },
      { fromUUID: "shared", toUUID: "output-0", weight: value, frozen },
      { fromUUID: "shared", toUUID: "output-1", weight: value },
    ],
  });
  CreatureUtil.makeUUID(made);
  made.score = score;
  return made;
}

Deno.test("a child inherits the father's frozen values and flags", () => {
  const genus = new Genus();
  genus.addCreature(parent(-0.2, 2));
  genus.addCreature(parent(0.3, 1, true));
  genus.updateSpeciesStatistics();
  // The better one is always the mother.
  const config = createNeatConfig({
    ...ANYWHERE,
    selectionPressure: { power: 1e6 },
  });
  const breed = new Breed(genus, config);
  const children = seeded(() =>
    Array.from({ length: 40 }, () => breed.breed())
      .filter((child) => child !== undefined)
      .map((child) => child.exportJSON())
  );
  assert(children.length > 0, "the parents can have children");
  for (const { neurons, synapses } of children) {
    const hidden = neurons.find(({ uuid }) => uuid === "shared");
    assertEquals([hidden?.bias, hidden?.frozen], [0.3, true]);
    const first = synapses.find(({ toUUID }) => toUUID === "output-0");
    assertEquals([first?.weight, first?.frozen], [0.3, true]);
    const output = neurons.find(({ uuid }) => uuid === "output-0");
    assertEquals(output?.frozen, undefined);
  }
});
