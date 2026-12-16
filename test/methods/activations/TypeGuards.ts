import { assertAlmostEquals, assertEquals } from "@std/assert";
import {
  hasSimplifyBias,
  hasScalarSquash,
} from "@methods/activations/TypeGuards.ts";
import { Activations } from "@methods/activations/Activations.ts";

Deno.test("hasScalarSquash returns true for LOGISTIC", () => {
  assertEquals(hasScalarSquash(Activations.find("LOGISTIC")), true);
});

Deno.test("hasScalarSquash returns false for aggregates", () => {
  for (const name of ["IF", "MAXIMUM", "MINIMUM"]) {
    assertEquals(hasScalarSquash(Activations.find(name)), false, name);
  }
});

Deno.test("hasSimplifyBias returns true for Cosine", () => {
  // Cosine has a simplifyBias method
  const cosine = Activations.find("Cosine");
  assertEquals(hasSimplifyBias(cosine), true);
});

Deno.test("hasSimplifyBias returns true for SINE", () => {
  const sine = Activations.find("SINE");
  assertEquals(hasSimplifyBias(sine), true);
});

Deno.test("hasSimplifyBias returns false for LOGISTIC", () => {
  const logistic = Activations.find("LOGISTIC");
  assertEquals(hasSimplifyBias(logistic), false);
});

Deno.test("hasSimplifyBias type guard narrows type correctly", () => {
  const activation = Activations.find("SINE");
  assertEquals(
    hasSimplifyBias(activation),
    true,
    "SINE must have simplifyBias",
  );
  if (hasSimplifyBias(activation)) {
    // After narrowing, simplifyBias should be callable and return a finite number.
    // 0.5 is within the period, so it should be preserved
    const result = activation.simplifyBias(0.5);
    assertAlmostEquals(result, 0.5, 1e-6);
  }
});
