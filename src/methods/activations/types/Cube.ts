import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * Cube activation function: f(x) = x^3, clamped to the output range.
 *
 * Reference:
 * https://en.wikipedia.org/wiki/Power_function
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class Cube implements ActivationInterface {
  public mutationProbability = 13;
  public static NAME = "Cube";

  /** Output clamp to prevent numerical overflow (#2151). */
  private static readonly OUTPUT_CLAMP = 1e6;

  // Safe maximum input value to prevent overflow when cubing

  public readonly range: ActivationRange = new ActivationRange(
    Cube.NAME,
    -Cube.OUTPUT_CLAMP,
    Cube.OUTPUT_CLAMP,
  );

  getName() {
    return Cube.NAME;
  }
}
