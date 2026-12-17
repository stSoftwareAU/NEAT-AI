import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";
import { safeZoneAdjustment } from "@methods/activations/SafeZoneAdjustment.ts";

/**
 * Softsign Activation Function
 *
 * f(x) = x / (1 + |x|)
 * f⁻¹(y) = y / (1 - |y|)
 *
 * Reference:
 * https://en.wikipedia.org/wiki/Activation_function#Comparison_of_activation_functions
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class SOFTSIGN implements ActivationInterface {
  public mutationProbability = 22;
  public static readonly NAME = "SOFTSIGN";
  private static readonly LIMIT = 0.99;

  public readonly range: ActivationRange = new ActivationRange(
    SOFTSIGN.NAME,
    -SOFTSIGN.LIMIT,
    SOFTSIGN.LIMIT,
  );

  getName(): string {
    return SOFTSIGN.NAME;
  }

  safeZoneAdjustment(rawInput: number, error: number, weight: number): number {
    return safeZoneAdjustment(rawInput, error, weight, -10, 10);
  }
}
