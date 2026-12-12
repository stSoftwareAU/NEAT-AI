/**
 * HYPOT, HYPOTv2 and MEAN were removed from NEAT-AI. A creature that still
 * names one must fail with a message that says the activation was removed,
 * not the generic "Unknown activation".
 *
 * @module
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { Activations } from "@methods/activations/Activations.ts";
import { ActivationError } from "@errors/ActivationError.ts";
import { getSquashType, SquashType } from "@wasm/SquashType.ts";

const REMOVED = ["HYPOT", "HYPOTv2", "MEAN"];

Deno.test("Removed activations: find() says the activation was removed", () => {
  for (const name of REMOVED) {
    const error = assertThrows(
      () => Activations.find(name),
      ActivationError,
    );
    assert(
      error.message.includes(`Activation ${name} was removed from NEAT-AI`),
      `expected a removal message for ${name}, got: ${error.message}`,
    );
  }
});

Deno.test("Removed activations: no longer listed or registered", () => {
  const names = Activations.list().map((activation) => activation.getName());
  for (const name of REMOVED) {
    assert(!names.includes(name), `${name} must not be registered`);
  }
});

Deno.test("Removed activations: genuinely unknown names keep the generic message", () => {
  const error = assertThrows(
    () => Activations.find("NOT_A_SQUASH"),
    ActivationError,
  );
  assertEquals(error.message, "Unknown activation: NOT_A_SQUASH");
});

Deno.test("Removed activations: WASM squash lookup no longer maps them", () => {
  for (const name of REMOVED) {
    assertEquals(getSquashType(name), SquashType.Identity);
  }
});
