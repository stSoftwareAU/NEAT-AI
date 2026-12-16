import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * The IDENTITY activation function returns the input value. It is mainly used
 * in the output layer of regression problems.
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class IDENTITY implements ActivationInterface {
  public mutationProbability = 1;
  public static NAME = "IDENTITY";

  public readonly range = new ActivationRange(
    IDENTITY.NAME,
    Number.MIN_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER,
  );

  getName() {
    return IDENTITY.NAME;
  }

  /**
   * IDENTITY Safe Zone Adjustment Logic
   *
   * The identity function f(x) = x has a constant gradient and doesn't saturate.
   * However, extremely large raw values and extremely small weights may result in
   * numerically unstable or inefficient updates.
   *
   * Strategy:
   * - Prefer propagation unless raw input is extreme (>1e6) and weight is small (<1e-6)
   * - If raw input is extreme and weight is tiny, return 0 to nudge weight instead
   * - Otherwise, return full propagation signal
   *
   * @param rawInput Raw value before squashing (same as output)
   * @param _error Backpropagated error (ignored — always 1:1)
   * @param weight Synapse weight
   * @returns A number between 0 and 1
   */
  safeZoneAdjustment(rawInput: number, _error: number, weight: number): number {
    if (!Number.isFinite(rawInput)) return 0;

    const absRaw = Math.abs(rawInput);
    const absWeight = Math.abs(weight);

    const rawIsExtreme = absRaw > 1e6;
    const weightTooSmall = absWeight < 1e-6;

    if (rawIsExtreme && weightTooSmall) {
      return 0; // suggest adjusting the weight instead
    }

    return 1;
  }
}
