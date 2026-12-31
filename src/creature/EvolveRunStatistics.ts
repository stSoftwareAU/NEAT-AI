/**
 * Run-level tuning statistics recorded on every `evolve*` result (Issue #3422).
 *
 * Production evolution runs on a range of hardware and configurations; Nigel
 * wants each run self-contained enough to compare configurations across
 * machines and judge which gives the best rate of score improvement. The
 * existing result already reports `error`, `score`, `generation`, `time`,
 * `phaseTimingTotals` and `scorerUtilisation`; this group adds the missing
 * tuning inputs — the population size, the caller-requested options, the
 * hardware it ran on, and a milestone summary of the score-improvement curve.
 *
 * Judging "optimal" (most variants checked per hour, best rate of score gain)
 * happens downstream from these fields; this module only records the data.
 */

import type { PhaseTimingTotals } from "@creature/PhaseTimingTotals.ts";
import type { ScorerUtilisationTotals } from "@creature/ScorerUtilisationTotals.ts";
import type { TrainingOutcomeTotals } from "@creature/TrainingOutcomeTotals.ts";
import type { HardwareDescriptors } from "@creature/EvolveHardwareDescriptors.ts";
import type { OptionsEcho } from "@creature/EvolveOptionsEcho.ts";
import type { ScoreImprovementMilestones } from "@creature/ScoreImprovementMilestones.ts";

export type { HardwareDescriptors } from "@creature/EvolveHardwareDescriptors.ts";
export type { OptionsEcho } from "@creature/EvolveOptionsEcho.ts";
export type { TrainingOutcomeTotals } from "@creature/TrainingOutcomeTotals.ts";
export type {
  ScoreImprovementMilestone,
  ScoreImprovementMilestones,
} from "@creature/ScoreImprovementMilestones.ts";

/**
 * Why an `evolve*` run stopped. Distinguishes graceful over-run
 * self-termination, the T+15 hard-deadline abandon path, and the loud
 * abandon of a first generation that never settled (Issue #4053).
 */
export type EvolveTerminationReason =
  | "overrun"
  | "hard-deadline"
  // Generation 1 outlived its own first-generation bound — Issue #4053.
  | "first-generation-wedged"
  | "iterations"
  | "target-error"
  | "interrupted";

/** The tuning-statistics group added to every `evolve*` result (Issue #3422). */
export interface EvolveRunStatistics {
  /**
   * Configured population size — always recorded explicitly even when it came
   * from a default, as it is the primary tuning variable.
   */
  readonly populationSize: number;
  /** Echo of the caller-requested options (changes from defaults). */
  readonly requestedOptions: OptionsEcho;
  /** Machine descriptors for cross-machine comparison. */
  readonly hardware: HardwareDescriptors;
  /** Milestone summary of the score-improvement curve. */
  readonly scoreImprovement: ScoreImprovementMilestones;
}

/**
 * The full run-level result returned by `evolveDir`/`evolveDataSet`/`evolveRL`
 * — the existing throughput/score fields plus the Issue #3422 tuning-statistics
 * group. `evolveRL` extends this with an optional `milestones` array.
 */
export interface EvolveResult extends EvolveRunStatistics {
  /** Best creature's error at run end. */
  readonly error: number;
  /** Best score reached during the run. */
  readonly score: number;
  /** Total run wall-clock time in ms. */
  readonly time: number;
  /** Generations completed during the run. */
  readonly generation: number;
  /** Whole-run per-phase timing totals (Issue #3210). */
  readonly phaseTimingTotals: PhaseTimingTotals;
  /** Whole-run per-backend scorer-utilisation totals (Issue #3234). */
  readonly scorerUtilisation: ScorerUtilisationTotals;
  /** Whole-run training-outcome totals, including skips (Issue #3779). */
  readonly trainingOutcomes: TrainingOutcomeTotals;
  /**
   * Why the run stopped (GRQ #4141). Present when the loop took an explicit
   * exit path — graceful over-run self-termination, the T+15 hard-deadline
   * abandon, or the abandon of a first generation that never settled
   * (`first-generation-wedged`, Issue #4053) — so tests can distinguish those
   * from iterations / target-error.
   */
  readonly terminationReason?: EvolveTerminationReason;
}
