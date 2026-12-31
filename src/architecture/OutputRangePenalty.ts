/**
 * What `Creature.evaluateDir` adds to the error of outputs outside the ranges
 * that its caller gives (Issue #1620). A run has no option for them any more.
 */

/** What one output may be. */
export interface OutputRange {
  /** Minimum expected output value (inclusive). */
  min: number;
  /** Maximum expected output value (inclusive). */
  max: number;
  /** Penalty multiplier for out-of-range outputs (default: 1.0). */
  penaltyWeight?: number;
}

/** An output range with every field given. */
export type RequiredOutputRange = Required<OutputRange>;

/**
 * Calculates the output range penalty for a single activation record.
 *
 * For each output that falls outside its configured range, the penalty is:
 *   penaltyWeight * (excess / rangeSpan)^2
 *
 * The quadratic form penalises large violations more heavily while being
 * lenient for near-boundary outputs. Normalising by the range span ensures
 * narrow and wide ranges produce comparable penalty magnitudes.
 *
 * @param outputs - The creature's actual output values for one record
 * @param ranges - The configured output range constraints
 * @returns The total penalty for this record (0 when all outputs are in range)
 */
export function calculateOutputRangePenalty(
  outputs: Float32Array | number[],
  ranges: ReadonlyArray<RequiredOutputRange>,
): number {
  let penalty = 0;
  const len = Math.min(outputs.length, ranges.length);

  for (let i = 0; i < len; i++) {
    const value = outputs[i];
    const range = ranges[i];
    const { min, max, penaltyWeight } = range;

    if (value < min) {
      const rangeSpan = max - min;
      const excess = min - value;
      const normalised = rangeSpan > 0 ? excess / rangeSpan : excess;
      penalty += penaltyWeight * normalised * normalised;
    } else if (value > max) {
      const rangeSpan = max - min;
      const excess = value - max;
      const normalised = rangeSpan > 0 ? excess / rangeSpan : excess;
      penalty += penaltyWeight * normalised * normalised;
    }
  }

  return penalty;
}
