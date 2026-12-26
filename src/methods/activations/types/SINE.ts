import type { SimplifyBiasInterface } from "@optimize/SimplifyBiasInterface.ts";
import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * SINE Activation Function: f(x) = sin(x), range [-1, 1].
 *
 * Reference:
 * https://en.wikipedia.org/wiki/Sine
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class SINE implements ActivationInterface, SimplifyBiasInterface {
  public mutationProbability = 16;
  simplifyBias(bias: number): number {
    return bias % (2 * Math.PI);
  }

  public static NAME = "SINE";

  public readonly range: ActivationRange = new ActivationRange(
    SINE.NAME,
    -1,
    1,
  );

  getName() {
    return SINE.NAME;
  }
}
