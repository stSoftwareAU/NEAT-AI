/** The bridge to core's `father_renames` fails loud (Issue #4478). */
import { assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { WasmError } from "@errors/WasmError.ts";
import {
  type AlignmentParent,
  coreFatherRenames,
} from "@wasm/WasmFatherAlignment.ts";
import { initWasmActivation } from "@wasm/mod.ts";

await initWasmActivation();

/** One input, one hidden neuron and one output, in a chain. */
function parent(hidden: string): AlignmentParent {
  return {
    input: 1,
    neurons: [
      { type: "hidden", uuid: hidden },
      { type: "output", uuid: "output-0" },
    ],
    synapses: new Float64Array([0, 1, 1, 1, 2, 1]),
  };
}

Deno.test("father alignment: a missing bundle is an error, not a guess", () => {
  const cause = new Error("no such file");
  const error = assertThrows(
    () => coreFatherRenames(parent("m"), parent("f"), 0.2, null, cause),
    WasmError,
    "./build.sh",
  );
  assertEquals(error.reason, "MODULE_NOT_LOADED");
  assertEquals(error.cause, cause);
});

Deno.test("father alignment: an answer that is not name pairs is an error", () => {
  for (const answer of ["{}", "null", '["f"]', '[["f"]]', '[["f", 1]]']) {
    const error = assertThrows(
      () => coreFatherRenames(parent("m"), parent("f"), 0.2, () => answer),
      WasmError,
      "name pairs",
    );
    assertEquals(error.reason, "INVALID_REQUEST");
  }
});

Deno.test("father alignment: core's own refusal is passed on", () => {
  const broken = { ...parent("f"), synapses: new Float64Array([0, 9, 1]) };
  const error = assertThrows(
    () => coreFatherRenames(parent("m"), broken, 0.2),
    WasmError,
  );
  assertStringIncludes(error.message, "the father: synapse 0");
  assertEquals(error.reason, "INVALID_REQUEST");
});

Deno.test("father alignment: a UUID with an escape in it reaches core", () => {
  const odd = 'quote " and \\ and \n and é';
  assertEquals(
    coreFatherRenames(parent(odd), parent("f"), 0.2),
    new Map([["f", odd]]),
  );
});
