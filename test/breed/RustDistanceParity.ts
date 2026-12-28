/**
 * The genetic distance answers that the Rust has to give too (Issue #4474).
 * See `test/fixtures/breed/README.md`. Do not edit a case to make this pass.
 */
import { assert, assertEquals } from "@std/assert";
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
