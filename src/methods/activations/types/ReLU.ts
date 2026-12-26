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
}
