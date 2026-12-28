/**
 * Writes today's TypeScript answers into `cases.json` (Issue #4476).
 *
 * A case is written by hand as its inputs; this fills in `expected`. Run it only
 * when the TypeScript was changed on purpose, and read the difference it makes:
 *
 *     deno run -A test/fixtures/breed/parents/record.ts && deno fmt test/fixtures/breed/parents
 */
import {
  forEachCase,
  PARENTS,
  readParentCases,
} from "../../../breed/ParentChoiceCorpus.ts";
import { initWasmActivation } from "@wasm/mod.ts";

if (import.meta.main) {
  await initWasmActivation();
  const cases = readParentCases();
  forEachCase(cases, (name, recorded, answer) => {
    try {
      recorded.expected = answer();
    } catch (cause) {
      throw new Error(name, { cause });
    }
  });
  Deno.writeTextFileSync(PARENTS, JSON.stringify(cases, null, 2) + "\n");
}
