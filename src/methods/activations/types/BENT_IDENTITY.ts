import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * Bent Identity (BENT_IDENTITY) activation function: f(x) = (sqrt(x^2 + 1) - 1)/2 + x.
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class BENT_IDENTITY implements ActivationInterface {
  public mutationProbability = 20;
  public static NAME = "BENT_IDENTITY";

  private static rangeStatic: ActivationRange = new ActivationRange(
    BENT_IDENTITY.NAME,
    Number.MIN_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER,
  );

  public readonly range: ActivationRange = BENT_IDENTITY.rangeStatic;

  getName(): string {
    return BENT_IDENTITY.NAME;
  }
}
