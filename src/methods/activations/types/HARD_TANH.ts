import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * Hard Tanh Activation Function
 * Piecewise linear function that clips input values to [-1, 1].
 * Formula: f(x) = max(-1, min(1, x))
 * Source: A Fast Learning Algorithm for Deep Belief Nets. Geoffrey Hinton et al., 2006
 * https://www.cs.toronto.edu/~fritz/absps/fastnc.pdf
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class HARD_TANH implements ActivationInterface {
  public mutationProbability = 21;
  public static NAME = "HARD_TANH";
  public readonly range: ActivationRange = new ActivationRange(
    HARD_TANH.NAME,
    -1,
    1,
  );

  getName() {
    return HARD_TANH.NAME;
  }

  /**
   * Returns a score indicating how safe it is to back propagate through HARD_TANH.
   *
   * HARD_TANH behaves like a clipped linear function:
   *    f(x) = -1 for x ≤ -1
   *           x  for -1 < x < 1
   *           1  for x ≥ 1
   *
   * It is only differentiable in the linear zone (-1, 1). Outside that range,
   * backpropagation will have no effect unless the error pushes the raw input
   * back into the linear region.
   *
   * This function returns:
   * - 1.0 in the fully linear zone
   * - ~0.2 if recovery is possible
   * - 0 outside of useful range
   *
   * @param rawInput The raw input to the neuron before squash
   * @param error The current output error
   * @returns A float in [0, 1] representing propagation safety
   */
  safeZoneAdjustment(
    rawInput: number,
    error: number,
  ): number {
    if (!Number.isFinite(rawInput)) return 0;

    const safeLow = -0.9;
    const safeHigh = 0.9;
    const min = -1.2;
    const max = 1.2;

    // Fully safe region
    if (rawInput >= safeLow && rawInput <= safeHigh) return 1;

    // Recovery: out of bounds but error would bring it back
    if (rawInput <= -1 && error > 0) return 0.2;
    if (rawInput >= 1 && error < 0) return 0.2;

    // Fade into the dead zone
    if (rawInput > safeHigh && rawInput <= max) {
      return 1 - (rawInput - safeHigh) / (max - safeHigh);
    }

    if (rawInput < safeLow && rawInput >= min) {
      return (rawInput - min) / (safeLow - min);
    }

    return 0;
  }
}
