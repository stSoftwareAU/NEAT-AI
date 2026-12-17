import { assert, assertEquals, assertThrows } from "@std/assert";
import { ActivationError } from "@errors/ActivationError.ts";
import { Activations } from "@methods/activations/Activations.ts";
import { derivative } from "@wasm/ActivationMethods.ts";

// Tests verifying that the activation registry throws ActivationError
// (rather than a generic Error) for unknown names. The bridge derivative()
// throws ActivationError (NON_FINITE_INPUT) for a non-finite input, for every
// squash (Issue #4295), instead of WASM's silent 0/NaN. The cases below are the
// ones the base tests pinned against the removed TypeScript methods.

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

// --- Non-finite derivative input (Issue #4295) ---

/** Activations whose bridge derivative refuses a non-finite input. */
const NON_FINITE_DERIVATIVE_NAMES: readonly string[] = [
  "ReLU",
  "TANH",
  "Mish",
  "Softplus",
  "TAN",
  "LogSigmoid",
  "COMPLEMENT",
  "STEP",
  "SOFTSIGN",
  "ReLU6",
  "HARD_TANH",
  "LeakyReLU",
  "LOGISTIC",
  "SINE",
];

for (const name of NON_FINITE_DERIVATIVE_NAMES) {
  Deno.test(`${name}: derivative(NaN) throws ActivationError`, () => {
    assertThrows(() => derivative(name, NaN), ActivationError);
  });

  Deno.test(`${name}: derivative(Infinity) throws ActivationError`, () => {
    assertThrows(() => derivative(name, Infinity), ActivationError);
  });

  Deno.test(`${name}: derivative(-Infinity) throws ActivationError`, () => {
    assertThrows(() => derivative(name, -Infinity), ActivationError);
  });
}

Deno.test("ActivationError from derivative has correct reason", () => {
  const error = assertThrows(
    () => derivative("ReLU", NaN),
    ActivationError,
  );
  assertEquals(error.reason, "NON_FINITE_INPUT");
  assertEquals(error.activation, "ReLU");
});

Deno.test("derivative still returns a finite number for a finite input", () => {
  for (const name of NON_FINITE_DERIVATIVE_NAMES) {
    const result = derivative(name, 0.5);
    assert(
      Number.isFinite(result),
      `${name}: derivative(0.5) = ${result}, expected finite`,
    );
  }
});
