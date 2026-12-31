/**
 * Configuration for parallel batch creature evaluation.
 *
 * Issue #1862: `topologyGrouping` had creatures of one shape scored after one
 * another, so that a Deno worker could use the WASM it had compiled for one of
 * them again. The library's threads score without WASM, so the option is still
 * accepted and changes nothing (Issue #4506).
 *
 * Issue #2245 removed `busyWorkerWaitMs`, and Issue #3566
 * `maxConcurrentEvaluations`: the workers that score never run discovery or
 * training. Size the pool for those with `heavyTaskWorkerCount`.
 */

/**
 * Configuration for parallel batch creature evaluation.
 *
 * All fields are optional; defaults are applied in `createNeatConfig()`.
 */
export interface ParallelEvaluationConfig {
  /**
   * Changes nothing since Issue #4506. It is still accepted.
   *
   * Defaults to true.
   */
  topologyGrouping?: boolean;
}

/**
 * Required version of ParallelEvaluationConfig with all fields populated.
 */
export type RequiredParallelEvaluationConfig = Required<
  ParallelEvaluationConfig
>;
