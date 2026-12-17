import { Activations } from "@methods/activations/Activations.ts";
import { hasScalarSquash } from "@methods/activations/TypeGuards.ts";
import { derivative, unSquash } from "@wasm/ActivationMethods.ts";

const TEST_INPUTS = [0, 0.5, -0.5, 5, -5, 1e-8, -1e-8];

Activations.list().forEach((activation) => {
  if (!hasScalarSquash(activation)) return;

  const name = activation.getName();
  const limitedInputs = TEST_INPUTS.map((input) =>
    Math.max(
      Math.min(input, activation.range.high),
      activation.range.low,
    )
  );
  Deno.bench(`${name} - unSquash`, () => {
    for (const input of limitedInputs) {
      unSquash(name, input, input);
    }
  });

  Deno.bench(`${name} - derivative`, () => {
    for (const input of limitedInputs) {
      derivative(name, input);
    }
  });
});
