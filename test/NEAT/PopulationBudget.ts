/**
 * Issue #3508: a generation never exceeds its budget. How many of each kind
 * stay is tested in `neat-ai/src/budget/tests.rs`; here TypeScript takes that
 * many of the creatures, in order, and hands back the others.
 */

import { assertEquals, assertThrows } from "@std/assert";
import type { Creature } from "@creature";
import {
  assemblePopulationWithinBudget,
  type PopulationSlices,
} from "@neat/PopulationBudget.ts";

/** Minimal creature stub: the assembler only moves references around. */
function creature(uuid: string): Creature {
  return { uuid } as unknown as Creature;
}

/** `count` stubs named `${prefix}0`, `${prefix}1`, … */
function creatures(prefix: string, count: number): Creature[] {
  return Array.from({ length: count }, (_, i) => creature(`${prefix}${i}`));
}

function slices(counts: Partial<Record<keyof PopulationSlices, number>>) {
  return {
    elitists: creatures("e", counts.elitists ?? 0),
    trained: creatures("t", counts.trained ?? 0),
    fineTuned: creatures("f", counts.fineTuned ?? 0),
    bred: creatures("b", counts.bred ?? 0),
    dna: creatures("d", counts.dna ?? 0),
  };
}

function uuids(population: Creature[]): string[] {
  return population.map((c) => c.uuid as string);
}

Deno.test("assemblePopulationWithinBudget - keeps the creatures in population order", () => {
  const input = slices({
    elitists: 2,
    trained: 1,
    fineTuned: 1,
    bred: 3,
    dna: 1,
  });
  const result = assemblePopulationWithinBudget(input, 8);

  assertEquals(
    uuids(result.population),
    ["e0", "e1", "t0", "f0", "b0", "b1", "b2", "d0"],
  );
  assertEquals(result.dropped, []);
});

Deno.test("assemblePopulationWithinBudget - hands back the last ones of each slice", () => {
  const input = slices({
    elitists: 2,
    trained: 3,
    fineTuned: 2,
    bred: 2,
    dna: 1,
  });
  const result = assemblePopulationWithinBudget(input, 6);

  assertEquals(
    uuids(result.population),
    ["e0", "e1", "t0", "f0", "f1", "d0"],
  );
  assertEquals(uuids(result.dropped), ["t1", "t2", "b0", "b1"]);
});

Deno.test("assemblePopulationWithinBudget - non-finite budget fails loudly", () => {
  const input = slices({ elitists: 1, bred: 2 });

  for (const budget of [Number.NaN, Number.POSITIVE_INFINITY]) {
    assertThrows(
      () => assemblePopulationWithinBudget(input, budget),
      Error,
      "finite",
    );
  }
});
