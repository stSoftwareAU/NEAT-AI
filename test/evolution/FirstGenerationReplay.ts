/**
 * Holds the TypeScript to the recorded first generation (Issue #4493).
 * The Rust evolution loop is ported against the same files.
 */
import { assert, assertEquals } from "@std/assert";
import { initWasmForTests } from "../_initWasm.ts";
import {
  differences,
  EXPECTED,
  type FirstGeneration,
  type FirstGenerationInput,
  INPUT,
  readJson,
  runFirstGeneration,
} from "./FirstGeneration.ts";

const expected = readJson<FirstGeneration>(EXPECTED);

Deno.test("first generation: two replays are identical and as recorded", async () => {
  await initWasmForTests();
  const input = readJson<FirstGenerationInput>(INPUT);
  const first = await runFirstGeneration(input);
  const second = await runFirstGeneration(input);
  assertEquals(second, first);
  assertEquals(differences(first, expected), []);
});

Deno.test("first generation: every identity it mentions is there to look up", () => {
  const scored = new Set(expected.population.map((c) => c.uuid));
  const known = new Set([
    ...scored,
    ...expected.nextPopulation.map((c) => c.uuid),
  ]);
  for (const { uuid } of [...expected.scores, expected.champion]) {
    assert(scored.has(uuid), `${uuid} has a score but was not scored`);
  }
  for (const { mother, father } of expected.breeding) {
    assert(known.has(mother), `mother ${mother}`);
    assert(known.has(father), `father ${father}`);
  }
  for (const { creatures } of expected.species) {
    for (const uuid of creatures) assert(known.has(uuid), `member ${uuid}`);
  }
});

const alterations: Record<string, (altered: FirstGeneration) => void> = {
  "a score": (g) => g.scores[3].score *= 1 + 1e-6,
  "the champion": (g) => g.champion = g.scores[1],
  "the order of two scores": (g) => g.scores.push(g.scores.shift()!),
  "a creature lost from the population": (g) => g.population.pop(),
  "a weight in the population": (g) =>
    g.population[2].creature.synapses[0].weight += 1e-12,
  "the error a creature is tagged with": (g) => {
    const tagged = g.nextPopulation.find((c) =>
      c.creature.tags?.some((t) => t.name === "error")
    );
    const tag = tagged!.creature.tags!.find((t) => t.name === "error")!;
    tag.value = String(Number(tag.value) * (1 + 1e-6));
  },
  "a species member": (g) => g.species[0].creatures.pop(),
  "a parent": (g) => g.breeding[0].father = g.breeding[3].father,
  "a random draw": (g) => g.draws[0] /= 2,
  "a missing field": (g) => delete (g as Partial<FirstGeneration>).champion,
};

for (const [what, alter] of Object.entries(alterations)) {
  Deno.test(`first generation: comparison fails on ${what}`, () => {
    const altered = structuredClone(expected);
    alter(altered);
    assert(differences(altered, expected).length > 0);
    assert(differences(expected, altered).length > 0);
  });
}

Deno.test("first generation: comparison lets a score differ by rounding", () => {
  const altered = structuredClone(expected);
  for (const s of altered.scores) s.score *= 1 + 1e-13;
  assertEquals(differences(altered, expected), []);
});
