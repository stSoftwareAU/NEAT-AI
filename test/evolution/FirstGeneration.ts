/**
 * Runs the first generation recorded under
 * `test/fixtures/evolution/first-generation/` (Issue #4493) and says what
 * happened in it, in JSON that any language can compare.
 * `test/fixtures/evolution/first-generation/record.ts` writes it down and
 * `FirstGenerationReplay.ts` holds the TypeScript to it.
 */
import { assert } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import { ParallelBreeding } from "@breed/ParallelBreeding.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import type { SpeciesSummaryEntry } from "@config/TrainingEvent.ts";
import { Creature } from "@creature";
import type { Neat } from "@neat/Neat.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  type RandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { evolveDir } from "../../src/creature/CreatureTraining.ts";

const FIXTURE = new URL(
  "../fixtures/evolution/first-generation/",
  import.meta.url,
);
export const INPUT = new URL("input.json", FIXTURE);
export const EXPECTED = new URL("expected.json", FIXTURE);

/** What the generation starts from. */
export interface FirstGenerationInput {
  seed: number;
  options: NeatOptions;
  startingCreature: CreatureExport;
  /** In the order they are written to disk, which is the order they are read. */
  records: { input: number[]; output: number[] }[];
}

/** A creature under the identity its content gives it. */
export interface NamedCreature {
  uuid: string;
  creature: CreatureExport;
}

/** What happened, in the order it happened. */
export interface FirstGeneration {
  /** Every answer of the main random source. */
  draws: number[];
  /** The population that was scored. */
  population: NamedCreature[];
  /** Best first. */
  scores: { uuid: string; error: number; score: number }[];
  /** Sorted by key, as the event reports them. */
  species: (SpeciesSummaryEntry & { creatures: string[] })[];
  /** Each pair as it was handed over to breed, and the seed it went with. */
  breeding: { seed: number; mother: string; father: string }[];
  champion: { uuid: string; error: number; score: number };
  /** The population that the second generation would score. */
  nextPopulation: NamedCreature[];
}

export function readJson<T>(file: URL): T {
  return JSON.parse(Deno.readTextFileSync(file));
}

export async function runFirstGeneration(
  { seed, options, startingCreature, records }: FirstGenerationInput,
): Promise<FirstGeneration> {
  const draws: number[] = [];
  const seen: Partial<FirstGeneration> = { breeding: [] };
  let neat: Neat | undefined;

  const creature = Creature.fromJSON(structuredClone(startingCreature), true);
  const dataDir = makeDataDir(
    records.map(({ input, output }) => ({
      input: new Float32Array(input),
      output: new Float32Array(output),
    })),
    records.length,
    { input: creature.input, output: creature.output },
  );
  const previous = getRandomNumberGenerator();
  const restoreBreeding = recordSpeciesMembers((members) => {
    for (const species of seen.species ?? []) {
      species.creatures = members.get(species.speciesKey) ?? [];
    }
  });
  try {
    await evolveDir(creature, dataDir, {
      ...options,
      rng: recordingRng(seed, draws),
      onTrainingEvent(event) {
        if (event.kind === "species_adjusted") {
          assert(neat && event.speciesSummary);
          seen.scores = neat.population.map((c) => scoreOf(c, c.uuid));
          seen.species = event.speciesSummary.map((s) => ({
            ...s,
            creatures: [],
          }));
        } else if (event.kind === "generation_complete") {
          assert(neat);
          seen.nextPopulation = neat.population.map(named);
        }
      },
    }, {
      onNeatReady(ready) {
        neat = ready;
        seen.population = ready.population.map(named);
        for (const worker of ready.fastWorkerHandlers) {
          const breed = worker.breed.bind(worker);
          worker.breed = (mother, father, ...rest) => {
            const pair = { mother: identity(mother), father: identity(father) };
            const answer = breed(mother, father, ...rest);
            // `breed` takes one draw, for the seed of the worker's own source.
            const drawn = draws.at(-1);
            assert(drawn !== undefined);
            seen.breeding!.push({
              seed: asInt(drawn, 1, 0xFFFF_FFFF),
              ...pair,
            });
            return answer;
          };
        }
      },
    });
  } finally {
    restoreBreeding();
    setRandomNumberGenerator(previous);
    await Deno.remove(dataDir, { recursive: true });
  }

  assert(seen.scores?.length && seen.nextPopulation, "no generation ran");
  // The run hands its best creature back in the one it was started with.
  const uuid = identity(creature);
  const champion = seen.scores.find((s) => s.uuid === uuid);
  assert(champion, `the champion ${uuid} was never scored`);
  return JSON.parse(JSON.stringify({ ...seen, champion, draws }));
}

/** The library's own seeded source, with every answer written down. */
function recordingRng(seed: number, draws: number[]): RandomNumberGenerator {
  const source = createSeededRng(seed);
  const random = () => {
    const next = source.random();
    draws.push(next);
    return next;
  };
  const randomInt = (min: number, max: number) => asInt(random(), min, max);
  return {
    seeded: true,
    seed,
    random,
    randomInt,
    choice: (array) => array[randomInt(0, array.length - 1)],
  };
}

function asInt(draw: number, min: number, max: number): number {
  return Math.floor(draw * (max - min + 1)) + min;
}

/** The species exist only inside the generation, so look when breeding starts. */
function recordSpeciesMembers(
  tell: (members: Map<string, string[]>) => void,
): () => void {
  const original = ParallelBreeding.prototype.breedBatch;
  ParallelBreeding.prototype.breedBatch = function (...args) {
    const members = new Map<string, string[]>();
    for (const [key, species] of this.genus.speciesMap) {
      members.set(key, species.creatures.map((c) => c.uuid!));
    }
    tell(members);
    return original.apply(this, args);
  };
  return () => {
    ParallelBreeding.prototype.breedBatch = original;
  };
}

function named(creature: Creature): NamedCreature {
  return { uuid: identity(creature), creature: creature.exportJSON() };
}

/** Worked out afresh, because a father comes without one. */
function identity(creature: Creature): string {
  const copy = Creature.fromJSON(creature.exportJSON());
  delete copy.uuid;
  return CreatureUtil.makeUUID(copy);
}

function scoreOf(creature: Creature, uuid: string | undefined) {
  const { score } = creature;
  const error = creature.tags?.find((t) => t.name === "error")?.value;
  assert(uuid && score !== undefined && error !== undefined, "not scored");
  return { uuid, error: Number(error), score };
}

/** What a score, an error or a fitness may differ by, relative to itself. */
const TOLERANCE = 1e-9;
const MEASURED = /^(score|error|\w+Fitness)$/;

/**
 * Where two generations differ, by the rules in the fixture's README: a
 * measured number may be off by {@link TOLERANCE}, and all else is exact.
 */
export function differences(
  actual: unknown,
  expected: unknown,
  path = "",
  measured = false,
): string[] {
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) {
      return [`${path}: ${actual.length} entries, not ${expected.length}`];
    }
    return actual.flatMap((a, i) =>
      differences(a, expected[i], `${path}[${i}]`)
    );
  }
  if (isObject(actual) && isObject(expected)) {
    const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
    return [...keys].flatMap((key) =>
      differences(
        actual[key],
        expected[key],
        `${path}.${key}`,
        // A tag holds its number as text, under the name beside it.
        MEASURED.test(key === "value" ? String(expected.name) : key),
      )
    );
  }
  const same = measured
    ? Math.abs(Number(actual) - Number(expected)) <=
      TOLERANCE * Math.abs(Number(expected))
    : Object.is(actual, expected);
  return same ? [] : [`${path}: ${actual}, not ${expected}`];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
