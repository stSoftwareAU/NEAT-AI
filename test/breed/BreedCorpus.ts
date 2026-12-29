/**
 * Reads the breeding corpus under `test/fixtures/breed/`, the TypeScript's
 * recorded answers (Issue #4474), and asks the Rust the same.
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { createCompatibleFather } from "@breed/Father.ts";
import { geneticCompatibility } from "@breed/GeneticCompatibility.ts";
import { Creature } from "@creature";

export interface Case<Expected> {
  name: string;
  notes: string;
  mother: CreatureExport;
  father: CreatureExport;
  expected: Expected;
}

/** `expected` is the value `geneticCompatibility` returns. */
export type DistanceCase = Case<number>;

/** `expected` is the father `createCompatibleFather` returns. */
export interface AlignmentCase extends Case<CreatureExport> {
  syntheticAlignmentThreshold: number;
}

export const DISTANCE = new URL(
  "../fixtures/breed/distance/cases.json",
  import.meta.url,
);
export const ALIGNMENT = new URL(
  "../fixtures/breed/alignment/cases.json",
  import.meta.url,
);

export function readCases<T>(file: URL): T[] {
  return JSON.parse(Deno.readTextFileSync(file)).cases;
}

export function distance(a: CreatureExport, b: CreatureExport): number {
  return geneticCompatibility(
    Creature.fromJSON(structuredClone(a)),
    Creature.fromJSON(structuredClone(b)),
  );
}

export function alignedFather(
  { mother, father, syntheticAlignmentThreshold }: AlignmentCase,
): CreatureExport {
  const aligned = createCompatibleFather(
    structuredClone(mother),
    structuredClone(father),
    syntheticAlignmentThreshold,
  );
  return JSON.parse(JSON.stringify(aligned));
}
