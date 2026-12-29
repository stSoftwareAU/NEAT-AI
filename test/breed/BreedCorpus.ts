/**
 * Reads the breeding corpus under `test/fixtures/breed/`, the TypeScript's
 * recorded answers (Issue #4474), and asks the Rust the same.
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { createCompatibleFatherFromCreatures } from "@breed/Father.ts";
import { geneticCompatibility } from "@breed/GeneticCompatibility.ts";
import { Creature } from "@creature";
import { CreatureExportBuilder } from "@utils/CreatureExportBuilder.ts";

export interface Case<Expected> {
  name: string;
  notes: string;
  mother: CreatureExport;
  father: CreatureExport;
  expected: Expected;
}

/** `expected` is the value `geneticCompatibility` returns. */
export type DistanceCase = Case<number>;

/** `expected` is the father with the names that he takes from the mother. */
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

function load(creature: CreatureExport): Creature {
  return Creature.fromJSON(structuredClone(creature));
}

export function distance(a: CreatureExport, b: CreatureExport): number {
  return geneticCompatibility(load(a), load(b));
}

export function aligned(
  mother: CreatureExport,
  father: CreatureExport,
  syntheticAlignmentThreshold?: number,
): CreatureExport {
  return createCompatibleFatherFromCreatures(
    load(mother),
    load(father),
    syntheticAlignmentThreshold,
  );
}

/** As a father comes back when he is loaded and nothing is renamed. */
export function unchanged(father: CreatureExport): CreatureExport {
  return new CreatureExportBuilder(load(father)).build(false, false);
}
