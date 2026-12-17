import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";
import { safeZoneAdjustment } from "@methods/activations/SafeZoneAdjustment.ts";

/**
 * Bipolar Sigmoid Activation Function
 *
 * Common in neural networks where bipolar outputs [-1, 1] are desired.
 *
 * Formula: f(x) = 2 / (1 + exp(-x)) - 1
 * Inverse: f⁻¹(y) = -ln((2 / (y + 1)) - 1)
 *
 * Reference:
 * https://en.wikipedia.org/wiki/Activation_function#Bipolar_sigmoid
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class BIPOLAR_SIGMOID implements ActivationInterface {
  public mutationProbability = 1;
  public static NAME = "BIPOLAR_SIGMOID";

  private static readonly rangeStatic = new ActivationRange(
    BIPOLAR_SIGMOID.NAME,
    -1,
    1,
  );

  public readonly range: ActivationRange = BIPOLAR_SIGMOID.rangeStatic;

  getName(): string {
    return BIPOLAR_SIGMOID.NAME;
  }

  safeZoneAdjustment(rawInput: number, error: number, weight: number): number {
    if (!Number.isFinite(weight)) return 0;
    return safeZoneAdjustment(rawInput, error, weight, -4, 4, 4);
  }
}
