import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";

/**
 * SOFTMAX activation function (Issue #2793).
 *
 * softmax(z)_i = exp(z_i) / Σ_j exp(z_j) is a vector operation, so the
 * per-neuron surrogate is the logistic value `1 / (1 + exp(-x))` (range
 * (0, 1)); `wasmAliasName()` returns "LOGISTIC". The standalone
 * {@link softmaxNormalise} helper normalises a full output vector into a
 * probability simplex.
 *
 * `mutationProbability` is intentionally `0`: SOFTMAX is only meaningful on an
 * output layer paired with a multi-class cost (CROSS_ENTROPY).
 *
 * The maths (squash, derivative, unSquash, calculateError) lives in neat-core
 * and is called through `@wasm/ActivationMethods.ts`.
 *
 * @see softmaxNormalise — vector-level normalisation helper.
 * @see {@link https://en.wikipedia.org/wiki/Softmax_function}
 */
export class SOFTMAX implements ActivationInterface {
  /**
   * SOFTMAX is selectable on output layers, but never picked at random for
   * hidden neurons — it only makes sense paired with a multi-class cost.
   */
  public mutationProbability = 0;

  public static readonly NAME = "SOFTMAX";

  public readonly range: ActivationRange = new ActivationRange(
    SOFTMAX.NAME,
    0,
    1,
  );

  getName(): string {
    return SOFTMAX.NAME;
  }

  /**
   * Hint to the WASM forward pass: treat SOFTMAX-tagged neurons as LOGISTIC
   * during per-neuron activation. True vector softmax normalisation happens
   * at the caller layer via {@link softmaxNormalise}.
   */
  wasmAliasName(): string {
    return "LOGISTIC";
  }

  /**
   * Treat the SOFTMAX surrogate as safe across the same logistic band as
   * LOGISTIC. Saturation tails get a gentle fade so the gradient still has
   * a chance to recover.
   */
  safeZoneAdjustment(rawInput: number, error: number): number {
    if (!Number.isFinite(rawInput)) return 0;
    const safeLow = -6;
    const safeHigh = 6;
    const min = -10;
    const max = 10;

    if (rawInput >= safeLow && rawInput <= safeHigh) return 1;
    if (rawInput < safeLow && error > 0) return 0.2;
    if (rawInput > safeHigh && error < 0) return 0.2;
    if (rawInput > safeHigh && rawInput <= max) {
      return 1 - (rawInput - safeHigh) / (max - safeHigh);
    }
    if (rawInput < safeLow && rawInput >= min) {
      return (rawInput - min) / (safeLow - min);
    }
    return 0;
  }
}

/**
 * Normalise a vector of logits into a probability simplex via softmax.
 *
 * Implements the standard numerically stable form:
 *
 *   1. Subtract `max(logits)` from each entry so the largest exponent is 0
 *      (preventing `exp` overflow for large logits).
 *   2. Take `exp` of the shifted logits.
 *   3. Divide by the sum.
 *
 * Returns a new `Float32Array` of the same length as the input. The input
 * array is not mutated.
 *
 * Edge cases:
 *  - Empty input returns a fresh empty array.
 *  - Single-element input returns `[1]` (degenerate one-class distribution).
 *  - Non-finite entries are treated as `-Infinity` (zero probability mass)
 *    so a NaN logit cannot poison the normalisation.
 */
export function softmaxNormalise(logits: Float32Array): Float32Array {
  const n = logits.length;
  const out = new Float32Array(n);
  if (n === 0) return out;
  if (n === 1) {
    out[0] = 1;
    return out;
  }

  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = logits[i];
    if (Number.isFinite(v) && v > max) max = v;
  }
  if (!Number.isFinite(max)) {
    // All inputs non-finite — return a uniform distribution as a graceful
    // fallback rather than producing NaNs.
    const u = 1 / n;
    for (let i = 0; i < n; i++) out[i] = u;
    return out;
  }

  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = logits[i];
    const e = Number.isFinite(v) ? Math.exp(v - max) : 0;
    out[i] = e;
    sum += e;
  }
  if (sum === 0) {
    const u = 1 / n;
    for (let i = 0; i < n; i++) out[i] = u;
    return out;
  }
  for (let i = 0; i < n; i++) out[i] /= sum;
  return out;
}
