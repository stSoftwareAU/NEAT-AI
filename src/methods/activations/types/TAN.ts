import type { SimplifyBiasInterface } from "@optimize/SimplifyBiasInterface.ts";
import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * TAN Activation Function
 *
 * f(x) = tan(x)
 * f⁻¹(y) = atan(y) + πk, where k ∈ ℤ
 *
 * Reference:
 * https://en.wikipedia.org/wiki/Trigonometric_functions#Tangent
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class TAN implements ActivationInterface, SimplifyBiasInterface {
  public mutationProbability = 2;
  public static readonly NAME = "TAN";

  /** Output clamp to prevent numerical overflow near asymptotes (#2151). */
  private static readonly OUTPUT_CLAMP = 1000;

  public readonly range: ActivationRange = new ActivationRange(
    TAN.NAME,
    -TAN.OUTPUT_CLAMP,
    TAN.OUTPUT_CLAMP,
  );

  getName(): string {
    return TAN.NAME;
  }

  simplifyBias(bias: number): number {
    return bias % Math.PI;
  }
}
