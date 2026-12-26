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
}
