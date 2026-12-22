/**
 * Issue #4363: whole-millisecond readings on the monotonic clock, for timing
 * durations.
 *
 * `Date.now()` follows the wall clock, which can step backwards (for example
 * an NTP correction), so the difference of two readings can be negative.
 * `performance.now()` never goes backwards; flooring it keeps that property
 * and keeps durations in whole milliseconds, as the `Date.now()` readings
 * they replace were.
 *
 * Use it only for durations. Deadlines and timestamps stay on the wall clock.
 */
export function monotonicMs(): number {
  return Math.floor(performance.now());
}
