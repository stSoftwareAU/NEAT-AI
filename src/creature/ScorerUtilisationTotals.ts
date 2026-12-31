/**
 * Whole-run, summed per-backend scorer-utilisation counts returned alongside
 * `phaseTimingTotals` from the `evolve*` functions (Issue #3234).
 *
 * They say how many creatures the `rust_scorer` program scored and how many
 * NEAT-AI's own library scored, so that a host where the program is not used
 * does not look like one where it is.
 *
 * All values are raw counts summed across every generation of the run.
 *
 * Issue #3866 turned that telemetry into a run-level **verdict** for the window
 * in which a native failure could still degrade to WASM. Issue #3871 deleted
 * the fallback: a `rust_scorer` that is present and fails now aborts the run,
 * so there is no degraded-but-green outcome left to report and the verdict
 * fields are gone with it. What remains is the split.
 */

/**
 * Whole-run scorer-utilisation totals surfaced on the `evolve*` result beside
 * `phaseTimingTotals`.
 */
export interface ScorerUtilisationTotals {
  /** Number of generations whose scorer counts were aggregated. */
  readonly generations: number;
  /** Total `rust_scorer` processes spawned across the run. */
  readonly batchScorerInvocations: number;
  /** Total creatures scored via the native batch path across the run. */
  readonly creaturesBatchScored: number;
  /** Total creatures scored via the per-creature worker path across the run. */
  readonly creaturesPerCreatureScored: number;
}
