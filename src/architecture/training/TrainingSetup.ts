/**
 * TrainingSetup.ts — The options of a training, resolved once before the Rust
 * trainer is called (Issues #2399, #4240).
 */

import type { TrainOptions } from "@config/TrainOptions.ts";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import { trainingSettings } from "@architecture/training/RustTrainingPolicy.ts";

/**
 * Fully resolved state produced by the setup phase. The Rust trainDir
 * bridge consumes this and never touches the raw options again for these
 * fields.
 */
export interface TrainingSetupState {
  backPropConfig: ReturnType<typeof createBackPropagationConfig>;
  feedbackLoop: boolean;
  targetError: number;
  iterations: number;
  trainingSampleRate: number;
  /**
   * The run's single absolute timeout (epoch ms; 0 = none), resolved once by
   * {@link prepareTraining} (Issue #4119). The Rust trainDir bridge reads this
   * value, so nothing can restart the budget.
   */
  timeoutTS: number;
  ID: string;
  /** Whether to try connections that the creature lacks (Issue #1923). */
  syntheticSynapses: boolean;
}

/** Resolves the options of the training called `shortId`. */
export function prepareTraining(
  options: TrainOptions,
  shortId: string,
): TrainingSetupState {
  return {
    backPropConfig: createBackPropagationConfig(options),
    // Issue #4119: the one timeout for this run. Resolved here, once, and read
    // by the native adapter, so transport cannot restart it.
    ...trainingSettings(Date.now(), options),
    ID: shortId,
  };
}
