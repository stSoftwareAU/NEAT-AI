/**
 * Reads the breeding corpus under `test/fixtures/breed/` and asks the TypeScript
 * for its answers (Issue #4474). The replay tests compare them with the recorded
 * ones; `test/fixtures/breed/record.ts` writes them down.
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
