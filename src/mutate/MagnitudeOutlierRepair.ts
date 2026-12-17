/**
 * Graduated repair of weights and biases that sit beyond their regularisation
 * limit (Issue #4306).
 *
 * A single weight near 9e15 in a large creature is almost free under the
 * magnitude penalty, which is a mean over every value, and the regularised
 * mutation path only snaps a value to the limit in one jump. This module gives
 * ModWeight and ModBias a gentle way to walk such a value back into range, and
 * {@link pickOutlier} chooses which out-of-range value each repair step takes,
 * weighted by the decades it still sits above the limit.
 */

/**
 * Share of ModWeight / ModBias calls spent repairing an out-of-range value when
 * the candidate set holds one. The other half still mutate normally, so an
 * outlier selection that keeps being rejected cannot starve ordinary mutation.
 */
export const OUTLIER_REPAIR_SHARE = 0.5;

/**
 * One repair step for a value beyond `limit`: drops it one decade, never below
 * `limit`, and keeps its sign.
 *
 * A decade rather than a snap to the limit is deliberate. When the target
 * squash saturates, a neuron fed by a ~1e15 weight is pinned, so dropping one
 * decade is expected to leave its output unchanged; selection then keeps the
 * step, because the magnitude penalty strictly falls. A snap straight to
 * ±`limit` is far more likely to change the output and be rejected. About 14
 * steps walk 9e15 down to 100.
 *
 * Not every target saturates. In the ARGENTINA champion both ~9e15 weights
 * feed SINE neurons, which are periodic, so a step there can change the
 * output; it is still kept only if the score holds.
 *
 * @param value - The out-of-range weight or bias.
 * @param limit - The regularisation limit (`maxAbsoluteWeight` or
 *   `maxAbsoluteBias`).
 * @returns The value one decade closer to the limit, or `limit` if that would
 *   overshoot it.
 */
export function shrinkOutlier(value: number, limit: number): number {
  return Math.sign(value) * Math.max(limit, Math.abs(value) / 10);
}

/**
 * Picks which out-of-range value a repair step should take, with probability
 * proportional to `log10(|value| / limit)`, the number of decade steps the
 * value still needs.
 *
 * Each decade step saves the same magnitude penalty, so spending steps in
 * proportion to the steps remaining is the fair allocation. A uniform pick
 * almost never reaches a lone 9e15 among thousands of values just above the
 * limit (0.08% on the ARGENTINA champion, against 1.3% when weighted).
 *
 * @param values - Out-of-range values; every element has `|value| > limit`.
 * @param limit - The regularisation limit.
 * @param draw - A random number in [0, 1).
 * @returns An index into `values`.
 */
export function pickOutlier(
  values: readonly number[],
  limit: number,
  draw: number,
): number {
  const decades = values.map((v) => Math.log10(Math.abs(v) / limit));
  let total = 0;
  for (const d of decades) total += d;

  const target = draw * total;
  let cumulative = 0;
  for (let i = 0; i < decades.length; i++) {
    cumulative += decades[i];
    if (target < cumulative) return i;
  }
  // Floating-point rounding can run past the end.
  return decades.length - 1;
}
