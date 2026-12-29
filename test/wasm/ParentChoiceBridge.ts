/** The bridge to core's choice of parents fails loud (Issue #4480). */
import { assertEquals, assertStrictEquals, assertThrows } from "@std/assert";
import { WasmError } from "@errors/WasmError.ts";
import { initWasmActivation } from "@wasm/mod.ts";
import { coreParentChoice } from "@wasm/WasmParentChoice.ts";

await initWasmActivation();

Deno.test("parent choice: a missing bundle is an error, not a guess", () => {
  const cause = new Error("no such file");
  const error = assertThrows(
    () => coreParentChoice((core) => core.tournament_size(100), null, cause),
    WasmError,
    "./build.sh",
  );
  assertEquals(error.reason, "MODULE_NOT_LOADED");
  assertStrictEquals(error.cause, cause);
});

Deno.test("parent choice: core's own refusal is passed on", () => {
  const error = assertThrows(
    () => coreParentChoice((core) => core.most_diverse(1, () => NaN)),
    WasmError,
    "no parent chosen: ",
  );
  assertEquals(error.reason, "INVALID_REQUEST");
});

Deno.test("parent choice: a callback's error comes back as it was", () => {
  const thrown = new RangeError("no more draws");
  const fail = () => {
    throw thrown;
  };
  const caught = assertThrows(() =>
    coreParentChoice((core) =>
      new core.FitnessRanking(Float64Array.of(1, 2)).power(4, fail)
    )
  );
  assertStrictEquals(caught, thrown);
});
