import { assertEquals, assertThrows } from "@std/assert";
import { ActivationError } from "@errors/ActivationError.ts";
import { Activations } from "@methods/activations/Activations.ts";
import { derivative } from "@wasm/ActivationMethods.ts";

// Tests verifying that the activation registry throws ActivationError
// (rather than a generic Error) for unknown names. The non-finite-input throws
// that used to live in the TypeScript derivative()/unSquash() methods were
// removed with that maths (Issue #4295); the WASM bridge does not throw.

Deno.test("Activations.find() with unknown name throws ActivationError", () => {
  assertThrows(
    () => Activations.find("NONEXISTENT_ACTIVATION"),
    ActivationError,
  );
});

Deno.test("ActivationError from Activations.find has UNKNOWN_ACTIVATION reason", () => {
  const error = assertThrows(
    () => Activations.find("DOES_NOT_EXIST"),
    ActivationError,
  );
  assertEquals(error.reason, "UNKNOWN_ACTIVATION");
  assertEquals(error.activation, "DOES_NOT_EXIST");
});

Deno.test("ArcTan: derivative still works for finite inputs", () => {
  assertEquals(derivative("ArcTan", 0), 1);
});
