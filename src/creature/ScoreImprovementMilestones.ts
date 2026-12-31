/**
 * Milestone summary of the score-improvement curve recorded on the run-level
 * evolve result (Issue #3422).
 *
 * Final score alone is a poor tuning signal because runs plateau (diminishing
 * returns), so a configuration that reaches most of its improvement quickly is
 * more valuable than one that limps to a marginally higher score. To judge that
 * downstream without persisting a large per-generation series, the run records
 * *when* it reached 25/50/75/90% of its total score improvement: the time,
 * generation and cumulative scored-count at each threshold.
 *
 * The summary is computed at run end from a compact in-memory trajectory that
 * only records a point when the best score improves — nothing per-generation is
 * kept or persisted.
 */

/** One entry of the finalised improvement-curve summary. */
export interface ScoreImprovementMilestone {
  /** Fraction of total improvement this milestone marks (e.g. `0.25`). */
  readonly fraction: number;
  /** First generation whose best score reached the milestone. */
  readonly generation: number;
  /** Elapsed run time in ms when the milestone was reached. */
  readonly timeMs: number;
  /** Cumulative creatures scored when the milestone was reached. */
  readonly scoredCount: number;
  /** Best score at the milestone (>= the milestone target). */
  readonly score: number;
}

/** Finalised score-improvement summary surfaced on the evolve result. */
export interface ScoreImprovementMilestones {
  /** Best score at the first recorded improvement (the run baseline). */
  readonly initialScore: number;
  /** Best score at run end. */
  readonly finalScore: number;
  /** `finalScore - initialScore`; `0` when the run never improved. */
  readonly totalImprovement: number;
  /**
   * Per-fraction milestones. Empty when there was no positive improvement
   * (e.g. a zero- or one-generation run, or one that never beat its baseline).
   */
  readonly milestones: ScoreImprovementMilestone[];
}
