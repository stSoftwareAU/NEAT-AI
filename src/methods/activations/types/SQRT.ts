import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * SQRT Activation Function: f(x) = √x for x >= 0 (0 for x < 0).
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class SQRT implements ActivationInterface {
  public mutationProbability = 1;
  public static NAME = "SQRT";

  public readonly range = new ActivationRange(
    SQRT.NAME,
    0,
    Number.MAX_SAFE_INTEGER,
  );

  getName(): string {
    return SQRT.NAME;
  }
}
