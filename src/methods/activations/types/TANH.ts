import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * TANH (Hyperbolic Tangent) Activation Function
 *
 * f(x) = tanh(x)
 * f⁻¹(y) = 0.5 * log((1 + y) / (1 - y))
 *
 * Reference:
 * https://en.wikipedia.org/wiki/Hyperbolic_functions#Hyperbolic_tangent
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class TANH implements ActivationInterface {
  public mutationProbability = 30;
  public static readonly NAME = "TANH";

  public readonly range: ActivationRange = new ActivationRange(
    TANH.NAME,
    -1,
    1,
  );

  getName(): string {
    return TANH.NAME;
  }
}
