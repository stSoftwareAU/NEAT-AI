/**
 * The Rust makes the child the TypeScript made (Issues #4475, #4479). See
 * `test/fixtures/breed/crossover/README.md`. Do not edit a case to make this
 * pass.
 */
import { assert, assertEquals } from "@std/assert";
import { initWasmForTests } from "../_initWasm.ts";
import { breed, CASES, readCrossoverCases } from "./CrossoverCorpus.ts";

const cases = readCrossoverCases();

for (const crossover of cases) {
  const { name, mother, father, draws, uuids, expected } = crossover;
  Deno.test(`crossover corpus: ${name}`, async () => {
    await initWasmForTests();
    let drawn = 0;
    let minted = 0;
    const child = breed(crossover, {
      draw() {
        assert(drawn < draws.length, `${name}: took a draw too many`);
        return draws[drawn++];
      },
      uuid() {
        assert(minted < uuids.length, `${name}: minted a UUID too many`);
        return uuids[minted++];
      },
    });
    assertEquals(child, expected, name);
    assertEquals(drawn, draws.length, `${name}: draws used`);
    assertEquals(minted, uuids.length, `${name}: UUIDs used`);

    const known = new Set([
      ...uuids,
      ...[mother, father].flatMap((p) => p.neurons.map((n) => n.uuid)),
    ]);
    for (const { type, uuid } of expected?.neurons ?? []) {
      if (type !== "hidden") continue;
      assert(known.has(uuid), `${name}: no parent or draw gave ${uuid}`);
    }
  });
}

Deno.test("crossover corpus: names neurons by UUID only", () => {
  const forbidden = Deno.readTextFileSync(CASES).match(
    /"(id|fromId|toId)"\s*:|legacy-neuron-/g,
  );
  assertEquals(forbidden, null);
});

// Test discovery imports the recorder as it does every `test/**/*.ts` file, so
// an import must not record (Issue #4532).
Deno.test({
  name: "crossover corpus: importing the recorder writes nothing",
  permissions: { read: true, write: false },
  async fn() {
    await import("../fixtures/breed/crossover/record.ts");
  },
});
