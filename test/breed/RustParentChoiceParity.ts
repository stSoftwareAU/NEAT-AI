/**
 * The parents that the Rust has to choose too (Issue #4476).
 * See `test/fixtures/breed/parents/README.md`. Do not edit a case to make this
 * pass.
 */
import { assertEquals } from "@std/assert";
import { initWasmActivation } from "@wasm/mod.ts";
import { forEachCase, readParentCases } from "./ParentChoiceCorpus.ts";

await initWasmActivation();

forEachCase(readParentCases(), (name, { expected }, answer) => {
  Deno.test(name, () => assertEquals(answer(), expected, name));
});
