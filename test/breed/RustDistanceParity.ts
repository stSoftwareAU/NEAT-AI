/**
 * The Rust gives the genetic distances the TypeScript gave (Issues #4474, #4477).
 * See `test/fixtures/breed/README.md`. Do not edit a case to make this pass.
 */
import { assert, assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { geneticCompatibility } from "@breed/GeneticCompatibility.ts";
import { Creature } from "@creature";
import { initWasmActivation } from "@wasm/mod.ts";
import {
  DISTANCE,
  distance,
  type DistanceCase,
  readCases,
} from "./BreedCorpus.ts";

await initWasmActivation();

const cases = readCases<DistanceCase>(DISTANCE);

Deno.test("the distance corpus has cases", () => assert(cases.length > 0));

for (const { name, mother, father, expected } of cases) {
  Deno.test(`distance: ${name}`, () => {
    assertEquals(distance(mother, father), expected, name);
    assertEquals(distance(father, mother), expected, `${name}, swapped`);
  });
}

// A deliberate difference: the TypeScript answered 1. Core names a neuron from a
// file older than UUIDs after its place, so two unrelated files hold that name.
Deno.test("distance: neurons named for their place are not shared", () => {
  const old: CreatureExport = {
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "legacy-neuron-at-0", bias: 0, squash: "TANH" },
      { type: "output", uuid: "output-0", bias: 0, squash: "IDENTITY" },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "legacy-neuron-at-0", weight: 1 },
      { fromUUID: "legacy-neuron-at-0", toUUID: "output-0", weight: 1 },
    ],
  };
  assertEquals(distance(old, structuredClone(old)), 0);
});

Deno.test("distance: goes by names and not by the numbers neurons have here", () => {
  const [a, b] = [12_345_678, 87_654_321].map((id) => {
    const creature = Creature.fromJSON({
      input: 1,
      output: 1,
      neurons: [
        { type: "hidden", uuid: "same", bias: 0, squash: "TANH" },
        { type: "output", uuid: "output-0", bias: 0, squash: "IDENTITY" },
      ],
      synapses: [
        { fromUUID: "input-0", toUUID: "same", weight: 1 },
        { fromUUID: "same", toUUID: "output-0", weight: 1 },
      ],
    });
    creature.neurons[1].id = id;
    return creature;
  });
  assertEquals(geneticCompatibility(a, b), 1);
});
