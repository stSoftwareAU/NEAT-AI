/**
 * Holds the TypeScript to the recorded merging of finished training, discovery
 * and replay work (Issue #4493). When that work finishes depends on the
 * machine, so these cases say in what order it did.
 */
import { assertEquals, assertNotEquals } from "@std/assert";
import { initWasmForTests } from "../_initWasm.ts";
import { mergeResults, readCompletedResults } from "./CompletedResults.ts";

const cases = readCompletedResults();

for (const given of cases) {
  Deno.test(`completed results: ${given.name}`, async () => {
    await initWasmForTests();
    assertEquals(mergeResults(given), given.expected);
  });
}

Deno.test("completed results: the answer follows the order the work finished", async () => {
  await initWasmForTests();
  const given = cases.find((c) => c.training.length > 1)!;
  const other = { ...given, training: given.training.toReversed() };
  assertNotEquals(mergeResults(other), given.expected);
});
