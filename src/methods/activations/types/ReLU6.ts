import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * ReLU6 Activation Function
 *
 * f(x) = min(max(0, x), 6)
 * f⁻¹(y) = y for 0 < y < 6
 *         = hint if y = 0 or 6 (ambiguous region)
 *
 * Reference:
 * https://www.tensorflow.org/api_docs/python/tf/nn/relu6
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class ReLU6 implements ActivationInterface {
  public mutationProbability = 3;
  public static readonly NAME = "ReLU6";

  public static readonly rangeStatic: ActivationRange = new ActivationRange(
    ReLU6.NAME,
    0,
    6,
  );

  public readonly range = ReLU6.rangeStatic;

  getName(): string {
    return ReLU6.NAME;
  }

  /**
   * Indicates how suitable it is to propagate error through a ReLU6 neuron.
   *
   * ReLU6 is a capped linear function:
   *    f(x) = 0 when x ≤ 0
   *         = x when 0 < x < 6
   *         = 6 when x ≥ 6
   *
   * Safe propagation occurs in the linear zone. Recovery is allowed from the
   * saturation zones if the error direction would push back into the linear region.
   * Otherwise, backpropagation is disabled to prevent wasted effort.
   *
   * @param rawInput The raw input to the neuron before applying ReLU6.
   * @param error The error from the output layer.
   * @returns A value from 0 (do not propagate) to 1 (fully propagate).
   */
  safeZoneAdjustment(
    rawInput: number,
    error: number,
  ): number {
    if (!Number.isFinite(rawInput)) return 0;

    if (rawInput > 0 && rawInput < 6) {
      return 1;
    }

    if (rawInput <= 0 && error > 0) {
      return 1; // Try to reactivate
    }

    if (rawInput >= 6 && error < 0) {
      return 1; // Try to lower from saturated high
    }

    return 0;
  }
}
