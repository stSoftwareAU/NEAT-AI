import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * Absolute (ABSOLUTE) activation function: f(x) = |x|, range [0, MAX_SAFE_INTEGER].
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class ABSOLUTE implements ActivationInterface {
  public mutationProbability = 14;
  public static NAME = "ABSOLUTE";
  private static rangeStatic: ActivationRange = new ActivationRange(
    ABSOLUTE.NAME,
    0,
    Number.MAX_SAFE_INTEGER,
  );

  public readonly range: ActivationRange = ABSOLUTE.rangeStatic;

  getName() {
    return ABSOLUTE.NAME;
  }
}
