/**
 * Reads the crossover corpus under `test/fixtures/breed/crossover/` and breeds
 * its parents with the random answers a case lists (Issue #4475).
 * `RustCrossoverParity.ts` compares the child with the recorded one;
 * `test/fixtures/breed/crossover/record.ts` writes it down.
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Offspring } from "@architecture/Offspring.ts";
import { Creature } from "@creature";
import {
  getRandomNumberGenerator,
  type RandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

export interface CrossoverCase {
  name: string;
  notes: string;
  mother: CreatureExport;
  father: CreatureExport;
  /** What `Offspring.breed` is given beside the parents. */
  options: {
    geneticCompatibilityThreshold?: number;
    interSpeciesCrossoverThreshold?: number;
    forwardOnly?: boolean;
  };
  /** Every answer of the random source, in order. */
  draws: number[];
  /** Every UUID minted, in order. */
  uuids: string[];
  /** The child, or `null` when the parents have none. */
  expected: CreatureExport | null;
}

export const CASES = new URL(
  "../fixtures/breed/crossover/cases.json",
  import.meta.url,
);

export function readCrossoverCases(): CrossoverCase[] {
  return JSON.parse(Deno.readTextFileSync(CASES)).cases;
}

export interface RandomSource {
  draw(): number;
  uuid(): string;
}

/** Breeds a case's parents, taking every random answer from `source`. */
export function breed(
  { mother, father, options }: CrossoverCase,
  source: RandomSource,
): CreatureExport | null {
  const mum = Creature.fromJSON(structuredClone(mother), true);
  const dad = Creature.fromJSON(structuredClone(father), true);
  const rng: RandomNumberGenerator = {
    seeded: false,
    seed: null,
    random: () => source.draw(),
    randomInt: () => unused("randomInt"),
    choice: () => unused("choice"),
  };
  const previous = getRandomNumberGenerator();
  setRandomNumberGenerator(rng);
  // An unseeded generator leaves UUIDs to the platform, so stand in for that.
  Object.defineProperty(crypto, "randomUUID", {
    value: () => source.uuid(),
    configurable: true,
  });
  try {
    const child = Offspring.breed(mum, dad, { ...options });
    return child ? JSON.parse(JSON.stringify(child.exportJSON())) : null;
  } finally {
    delete (crypto as { randomUUID?: unknown }).randomUUID;
    setRandomNumberGenerator(previous);
  }
}

function unused(method: string): never {
  throw new Error(`crossover took a random answer through ${method}`);
}
