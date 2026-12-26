import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * SQUARE Activation Function: f(x) = x², non-negative, clamped to the output
 * range. A structural component rather than a typical final activation.
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class SQUARE implements ActivationInterface {
  public static NAME = "SQUARE";
  public mutationProbability = 1;

  /** Output clamp to prevent numerical overflow (#2151). */
  private static readonly OUTPUT_CLAMP = 1e6;

  /**
   * The output range is from 0 to OUTPUT_CLAMP.
   */
  public readonly range = new ActivationRange(
    SQUARE.NAME,
    0,
    SQUARE.OUTPUT_CLAMP,
  );

  getName(): string {
    return SQUARE.NAME;
  }
}
