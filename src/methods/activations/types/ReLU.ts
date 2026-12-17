import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * ReLU (Rectified Linear Unit) Activation Function
 *
 * f(x) = max(0, x)
 * f⁻¹(y) = y (if y > 0), otherwise use hint or return 0
 *
 * Reference:
 * https://en.wikipedia.org/wiki/Rectifier_(neural_networks)
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class ReLU implements ActivationInterface {
  public mutationProbability = 5;
  public static readonly NAME = "ReLU";

  public readonly range = new ActivationRange(
    ReLU.NAME,
    0,
    Number.MAX_SAFE_INTEGER,
  );

  getName(): string {
    return ReLU.NAME;
  }

  /**
   * Indicates how safe or meaningful it is to propagate error through a ReLU neuron.
   *
   * ReLU (Rectified Linear Unit):
   *    f(x) = x when x > 0
   *         = 0 otherwise
   *
   * Only positive raw inputs allow error propagation. Neurons with x ≤ 0 are "dead"
   * unless the error is positive, in which case we attempt to reactivate them.
   *
   * A negative raw input with a negative error makes no sense for ReLU and likely
   * indicates an upstream squash mismatch or learning conflict.
   *
   * @param rawInput The raw (pre-squash) input value.
   * @param error The error value from the output layer.
   * @returns A value from 0 (useless) to 1 (safe to propagate).
   */
  safeZoneAdjustment(
    rawInput: number,
    error: number,
  ): number {
    if (!Number.isFinite(rawInput)) return 0;

    if (rawInput > 0) {
      return 1; // Fully active
    }

    // Recovery: try to push back into positive zone
    if (rawInput <= 0 && error > 0) {
      return 1;
    }

    // Dead and shouldn't wake up
    return 0;
  }
}
