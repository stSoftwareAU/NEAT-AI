/**
 * How long a whole run took, phase by phase, in ms (Issue #3210). The phases
 * and `otherMs` add up to `totalMs`, unless the phases alone are more than that.
 */
export interface PhaseTimingTotals {
  /** Number of generations whose phase timings were aggregated. */
  readonly generations: number;
  /** Total run time in ms — equal to the returned `time`. */
  readonly totalMs: number;
  /** Summed fitness/scoring time across all generations in ms. */
  readonly fitnessMs: number;
  /** Summed breeding time across all generations in ms. */
  readonly breedingMs: number;
  /** Summed mutation time across all generations in ms. */
  readonly mutationMs: number;
  /** Summed de-duplication time across all generations in ms. */
  readonly deduplicationMs: number;
  /** Summed speciation time across all generations in ms. */
  readonly speciationMs: number;
  /** Summed sort time across all generations in ms. */
  readonly sortMs: number;
  /** Summed score-file write time across all generations in ms. */
  readonly writeScoresMs: number;
  /** Summed checkpoint-write time across all generations in ms. */
  readonly checkpointWriteMs: number;
  /**
   * Wall-clock not attributed to a named phase in ms — worker start-up,
   * population seeding, finish-up waits, the final checkpoint write and any
   * phase overlap. Clamped at 0: when pipelined phases overlap, the summed
   * named phases can exceed wall-clock, in which case this reads 0.
   */
  readonly otherMs: number;
}
