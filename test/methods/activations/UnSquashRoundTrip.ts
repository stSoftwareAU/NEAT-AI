import { assertAlmostEquals } from "@std/assert";
import { Activations } from "@methods/activations/Activations.ts";
import { hasScalarSquash } from "@methods/activations/TypeGuards.ts";
import { squash, unSquash } from "@wasm/ActivationMethods.ts";

/** Pre-squash values are held within +/-1e12, where f32 is too coarse. */
const limit = (value: number) => Math.max(-1e12, Math.min(1e12, value));

/** neat-core works in f32, which holds about seven significant digits. */
const tolerance = (value: number) => Math.max(0.1, Math.abs(value) * 1e-7);

for (const activation of Activations.list()) {
  if (!hasScalarSquash(activation)) continue;
  const name = activation.getName();
  Deno.test(`unSquash: ${name} round-trips an activation, clamped values included`, () => {
    const { low, high } = activation.range;
    for (const raw of [0.3, -0.3, 1.3, -1.6, 0, 7, -8, 1]) {
      const target = Math.max(low, Math.min(high, raw));
      const value = limit(unSquash(name, target));
      const again = limit(unSquash(name, squash(name, value), value));
      assertAlmostEquals(
        again,
        value,
        tolerance(value),
        `${name} at ${target}`,
      );
    }
  });
}
