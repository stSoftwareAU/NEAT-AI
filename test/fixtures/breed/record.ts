/**
 * Writes today's TypeScript answers into the breeding corpus (Issue #4474).
 *
 * A case is written by hand as its inputs; this fills in `expected`. Run it only
 * when the TypeScript was changed on purpose, and read the difference it makes:
 *
 *     deno run -A test/fixtures/breed/record.ts && deno fmt test/fixtures/breed
 */
import {
  alignedFather,
  ALIGNMENT,
  type AlignmentCase,
  DISTANCE,
  distance,
  type DistanceCase,
  readCases,
} from "../../breed/BreedCorpus.ts";
import { initWasmActivation } from "@wasm/mod.ts";

function record<T extends { expected: unknown }>(
  file: URL,
  answer: (recorded: T) => T["expected"],
) {
  const cases = readCases<T>(file).map((recorded) => ({
    ...recorded,
    expected: answer(recorded),
  }));
  Deno.writeTextFileSync(file, JSON.stringify({ cases }, null, 2) + "\n");
}

if (import.meta.main) {
  await initWasmActivation();
  record<DistanceCase>(DISTANCE, (c) => distance(c.father, c.mother));
  record<AlignmentCase>(ALIGNMENT, alignedFather);
}
