import { assert } from "@std/assert";
import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";
class StepRange extends ActivationRange {
  constructor() {
    super(STEP.NAME, 0, 1);
  }

  override limit(value: number): number {
    assert(Number.isFinite(value));
    return value > 0 ? 1 : 0;
  }
}

/**
 * STEP Activation Function
 *
 * f(x) = x > 0 ? 1 : 0
 * f⁻¹(y) ≈ any x > 0 for y=1, x ≤ 0 for y=0
 *
 * Reference:
 * https://en.wikipedia.org/wiki/Step_function
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class STEP implements ActivationInterface {
  public mutationProbability = 2;
  public static readonly NAME = "STEP";

  public readonly range: ActivationRange = new StepRange();

  getName(): string {
    return STEP.NAME;
  }
}
