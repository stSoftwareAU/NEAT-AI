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

  /**
   * Safe Zone Adjustment for ABSOLUTE activation
   *
   * The ABSOLUTE function loses sign information and has a sharp transition at 0.
   * This logic determines when to favour adjusting weights over raw input.
   *
   * Strategy:
   * - If raw input is very large (|rawInput| > 1000) and weight is tiny (|weight| < 1e-3), prefer weight adjustment
   * - Else: default to adjusting raw input
   *
   * @param rawInput Raw value before applying abs()
   * @param _error    Backpropagated error
   * @param weight   Associated synapse weight
   * @returns        Value in [0,1] indicating confidence in adjusting the raw input
   */
  safeZoneAdjustment(rawInput: number, _error: number, weight: number): number {
    if (!Number.isFinite(rawInput)) return 0;

    const absInput = Math.abs(rawInput);
    const absWeight = Math.abs(weight);

    const veryLargeInput = absInput > 1000;
    const tinyWeight = absWeight < 1e-3;

    if (veryLargeInput && tinyWeight) return 0; // raw input extreme, but weight could move

    return 1;
  }
}
