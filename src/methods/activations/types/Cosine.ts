/**
 * Cosine activation function
 * Squash function: f(x) = cos(x)
 * Range: [-1, 1]
 * Source: Custom (Cosine is a standard mathematical function)
 *
 * Reference:
 * https://en.wikipedia.org/wiki/Trigonometric_functions#Cosine
 * https://en.wikipedia.org/wiki/Inverse_trigonometric_functions#Arccosine
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core and
 * is called through `@wasm/ActivationMethods.ts`.
 */
import type { SimplifyBiasInterface } from "@optimize/SimplifyBiasInterface.ts";
import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

export class Cosine implements ActivationInterface, SimplifyBiasInterface {
  public mutationProbability = 15;
  public static NAME = "Cosine";
  public readonly range: ActivationRange = new ActivationRange(
    Cosine.NAME,
    -1,
    1,
  );

  getName() {
    return Cosine.NAME;
  }

  simplifyBias(bias: number): number {
    const tmp = bias % (2 * Math.PI);
    return tmp;
  }
}
