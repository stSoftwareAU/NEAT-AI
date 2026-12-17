import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * COMPLEMENT Activation Function
 *
 * f(x) = 1 - x
 * f⁻¹(y) = 1 - y
 *
 * Used in normalization or feature mirroring.
 *
 * Reference:
 * https://en.wikipedia.org/wiki/Feature_scaling
 * https://en.wikipedia.org/wiki/Complement_coding
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class COMPLEMENT implements ActivationInterface {
  public mutationProbability = 1;
  public static NAME = "COMPLEMENT";

  public static readonly rangeStatic: ActivationRange = new ActivationRange(
    COMPLEMENT.NAME,
    Number.MIN_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER,
  );

  public readonly range = COMPLEMENT.rangeStatic;

  getName(): string {
    return COMPLEMENT.NAME;
  }
}
