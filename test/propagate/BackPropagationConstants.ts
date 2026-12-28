/** What a training configuration defaults to, and what it refuses. */
import { assertAlmostEquals, assertThrows } from "@std/assert";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";

Deno.test("createBackPropagationConfig - the learning rate decays by 0.95", () => {
  const config = createBackPropagationConfig();
  assertAlmostEquals(config.learningRateDecay, 0.95, 1e-10);
});

Deno.test("createBackPropagationConfig - refuses an option of the wrong type", () => {
  for (const learningRate of ["0.1", NaN, {}]) {
    assertThrows(
      () =>
        createBackPropagationConfig({
          learningRate: learningRate as unknown as number,
        }),
      ConfigurationError,
      "learningRate",
    );
  }
});
