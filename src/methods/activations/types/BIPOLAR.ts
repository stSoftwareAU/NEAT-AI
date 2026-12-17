import { assert } from "@std/assert";
import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";
class BipolarRange extends ActivationRange {
  constructor() {
    super("BIPOLAR", -1, 1);
  }

  override limit(value: number): number {
    assert(Number.isFinite(value));
    return value > 0 ? 1 : -1;
  }
}

/**
 * Bipolar Activation Function
 * Used in binary classification problems and outputs either -1 or 1.
 * The function is non-differentiable at zero.
 * Formula: f(x) = x > 0 ? 1 : -1
 *
 * Reference:
 * https://en.wikipedia.org/wiki/Activation_function#Binary_step_function
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class BIPOLAR implements ActivationInterface {
  public static NAME = "BIPOLAR";
  public mutationProbability = 1;
  public readonly range: ActivationRange = new BipolarRange();

  getName() {
    return BIPOLAR.NAME;
  }
}
