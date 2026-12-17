import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";
import { safeZoneAdjustment } from "@methods/activations/SafeZoneAdjustment.ts";

/**
 * LogSigmoid Activation Function
 *
 * f(x) = log(1 / (1 + exp(-x))) = -log(1 + exp(-x))
 * f⁻¹(y) = log(exp(y) / (1 - exp(y))) = y - log(1 - exp(y))
 *
 * Reference:
 * https://en.wikipedia.org/wiki/Logistic_function
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
export class LogSigmoid implements ActivationInterface {
  public mutationProbability = 11;
  public static readonly NAME = "LogSigmoid";

  public static readonly rangeStatic: ActivationRange = new ActivationRange(
    LogSigmoid.NAME,
    Number.MIN_SAFE_INTEGER,
    0,
  );

  public readonly range = LogSigmoid.rangeStatic;

  getName(): string {
    return LogSigmoid.NAME;
  }

  safeZoneAdjustment(rawInput: number, error: number, weight: number): number {
    return safeZoneAdjustment(rawInput, error, weight, -20, 20);
  }
}
