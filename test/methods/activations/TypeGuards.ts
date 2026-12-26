import { assertEquals } from "@std/assert";
import {
  hasScalarSquash,
  isFixableActivation,
} from "@methods/activations/TypeGuards.ts";
import { Activations } from "@methods/activations/Activations.ts";

const AGGREGATES = ["IF", "MAXIMUM", "MINIMUM"];

Deno.test("hasScalarSquash is false for the three aggregates and true for every other squash", () => {
  for (const activation of Activations.list()) {
    const name = activation.getName();
    assertEquals(hasScalarSquash(activation), !AGGREGATES.includes(name), name);
  }
});

Deno.test("isFixableActivation holds only when an activation has a fix method", () => {
  const activation = Activations.find("LOGISTIC");
  assertEquals(isFixableActivation(activation), false);
  assertEquals(isFixableActivation(Activations.find("IF")), true);
});
