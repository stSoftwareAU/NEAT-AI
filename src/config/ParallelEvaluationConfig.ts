/**
 * Configuration for parallel batch creature evaluation.
 *
 * Issue #1862: Controls the order in which the creatures of a population are
 * scored. When `topologyGrouping` is enabled, creatures of one shape follow one
 * another. That let a Deno worker use the WASM it had compiled for one of them
 * again. Scoring runs on the library's threads since Issue #4502 and needs none,
 * so the option changes no more than the order.
 *
 * Issue #2245: The `busyWorkerWaitMs` option was removed because fitness
 * evaluation now receives only fast-pool workers that are dedicated to
 * evaluation and never run discovery or training. The reactive
 * `isRunningLongTask()` filtering is no longer needed.
 *
 * Issue #3566: `maxConcurrentEvaluations` was removed for the same reason —
 * it defaulted to 0 (use every worker), so its branch never fired, and the
 * fast/heavy pool split already reserves capacity for training and discovery.
 * Size the heavy pool with `heavyTaskWorkerCount` instead.
 */

/**
 * Configuration for parallel batch creature evaluation.
 *
 * All fields are optional; defaults are applied in `createNeatConfig()`.
 */
export interface ParallelEvaluationConfig {
  /**
   * Whether to group creatures by topology hash before evaluation.
   *
   * When enabled, creatures with identical network topology are
   * adjacent in the evaluation queue.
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
