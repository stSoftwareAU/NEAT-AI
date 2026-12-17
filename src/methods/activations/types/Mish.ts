import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";
import { safeZoneAdjustment } from "@methods/activations/SafeZoneAdjustment.ts";

/**
 * Mish Activation Function.
 *
 * f(x) = x * tanh(ln(1 + exp(x)))
 *
 * Reference:
 * https://arxiv.org/abs/1908.08681
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class Mish implements ActivationInterface {
  complexityPenalty?: number | undefined;
  public mutationProbability = 31;

  public static readonly NAME = "Mish";

  public static readonly rangeStatic = new ActivationRange(
    Mish.NAME,
    Number.MIN_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER,
  );
  public readonly range = Mish.rangeStatic;

  getName(): string {
    return Mish.NAME;
  }

  safeZoneAdjustment(rawInput: number, error: number, weight: number): number {
    return safeZoneAdjustment(rawInput, error, weight, -10, 10);
  }
}
