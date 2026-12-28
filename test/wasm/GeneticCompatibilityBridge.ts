/** The bridge to core's `genetic_compatibility` fails loud (Issue #4477). */
import { assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { WasmError } from "@errors/WasmError.ts";
import { coreGeneticCompatibility } from "@wasm/WasmGeneticCompatibility.ts";
import { initWasmActivation } from "@wasm/mod.ts";

await initWasmActivation();

Deno.test("genetic distance: a missing bundle is an error, not a guess", () => {
  const cause = new Error("no such file");
  const error = assertThrows(
    () => coreGeneticCompatibility(["a"], ["a"], null, cause),
    WasmError,
    "./build.sh",
  );
  assertEquals(error.reason, "MODULE_NOT_LOADED");
  assertEquals(error.cause, cause);
});

Deno.test("genetic distance: an answer that is not a share is an error", () => {
  for (const answer of [undefined, NaN, -0.5, 1.5, "1"]) {
    const error = assertThrows(
      () => coreGeneticCompatibility([], [], () => answer as number),
      WasmError,
      "from 0 to 1",
    );
    assertEquals(error.reason, "INVALID_REQUEST");
  }
});

Deno.test("genetic distance: core's own refusal is passed on", () => {
  const error = assertThrows(
    () => coreGeneticCompatibility(["a"], [1 as unknown as string]),
    WasmError,
  );
  assertStringIncludes(error.message, "the father's hidden neurons");
});

Deno.test("genetic distance: a UUID with an escape in it reaches core", () => {
  const odd = 'quote " and \\ and \n and é';
  assertEquals(coreGeneticCompatibility([odd, "a"], [odd, "b"]), 0.5);
});
