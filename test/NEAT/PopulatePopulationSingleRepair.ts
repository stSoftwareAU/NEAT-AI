/**
 * Issue #4281: generation-0 construction ran `fix()` twice on every mutated
 * seed clone, once in `Mutator.repairAfterMutation` and again in
 * `Neat.populatePopulation`. At ~13k neurons each pass costs ~650 ms, so the
 * main thread froze. Each clone must now be fixed exactly once, and unmutated
 * clones must still be fixed (Issue #2302).
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "../../src/Creature.ts";
import type { NeatOptions } from "../../src/config/NeatOptions.ts";
import { Neat } from "../../src/NEAT/Neat.ts";

const POPULATION_SIZE = 12;
const CLONES = POPULATION_SIZE - 1;

async function populate(
  options: Partial<NeatOptions>,
  seed: Creature,
): Promise<{ neat: Neat; operations: string[] }> {
  const dir = await Deno.makeTempDir();
  try {
    const neat = new Neat(3, 2, {
      seed: 4281,
      populationSize: POPULATION_SIZE,
      experimentStore: dir,
      ...options,
    } as NeatOptions, []);
    const operations: string[] = [];
    let inDedup = false;
    neat.setPhaseObserver((_phase, operation) => {
      const m = /operation=(\S+)/.exec(operation ?? "");
      // Only the seed-clone loop: dedup replacements mutate and repair later.
      if (m && !inDedup) {
        if (m[1].startsWith("dedup-")) inDedup = true;
        else operations.push(m[1]);
      }
    });
    await neat.populatePopulation(seed);
    return { neat, operations };
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

const count = (ops: string[], name: string) =>
  ops.filter((o) => o === name).length;

Deno.test("populatePopulation: each mutated clone is fixed exactly once (Issue #4281)", async () => {
  const seed = new Creature(3, 2, { layers: [{ count: 6 }] });
  const { operations } = await populate(
    { mutationRate: 1, mutationAmount: 2 },
    seed,
  );
  assert(count(operations, "repair-fix") >= 1, "mutation should have repaired");
  assertEquals(
    count(operations, "repair-fix") + count(operations, "population-repair"),
    CLONES,
  );
});

Deno.test("populatePopulation: unmutated clones are still fixed (Issue #2302)", async () => {
  const seed = new Creature(3, 2, { layers: [{ count: 6 }] });
  const { operations } = await populate({ mutationRate: 0.0011 }, seed);
  assertEquals(count(operations, "population-repair"), CLONES);
  assertEquals(count(operations, "repair-fix"), 0);
});

Deno.test("populatePopulation: skipping the second fix changes nothing (Issue #4281)", async () => {
  const seed = new Creature(3, 2, { layers: [{ count: 6 }] });
  const { neat } = await populate({ mutationRate: 1, mutationAmount: 2 }, seed);
  for (const member of neat.population) {
    if (member === seed) continue;
    const before = JSON.parse(JSON.stringify(member.exportJSON()));
    const copy = member.shallowClone();
    copy.fix({ forwardOnly: true });
    assertEquals(JSON.parse(JSON.stringify(copy.exportJSON())), before);
  }
});
