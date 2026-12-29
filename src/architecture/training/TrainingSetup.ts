/**
 * TrainingSetup.ts — Pre-training setup phase.
 *
 * Issue #2399: Responsible for option resolution (Rust's `training.settings`)
 * and synthetic synapse injection — everything that must happen once before
 * the Rust trainer is called (Issue #4240: the TypeScript epoch loop and
 * its buffers are gone).
 */

import type { TrainOptions } from "@config/TrainOptions.ts";
import type { Creature } from "@creature";
import { createBackPropagationConfig } from "@propagate/BackPropagation.ts";
import { generateSyntheticSynapses } from "@propagate/SyntheticSynapses.ts";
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
  syntheticKeys: Set<string> | undefined;
}

/**
 * Runs the pre-training setup phase: resolves options and injects
 * synthetic synapses when enabled.
 *
 * After this returns, the caller is ready to call the Rust trainer.
 */
export function prepareTraining(
  creature: Creature,
  options: TrainOptions,
  shortId: string,
): TrainingSetupState {
  const backPropConfig = createBackPropagationConfig(options);
  const feedbackLoop = options.feedbackLoop ?? false;
  // Issue #4119: the one timeout for this run. Resolved here, once, and read
  // by every backend, so backend selection or fallback cannot restart it.
  const { iterations, targetError, trainingSampleRate, timeoutTS } =
    trainingSettings(Date.now(), options);

  // Issue #1923: Generate synthetic synapses before backpropagation.
  let syntheticKeys: Set<string> | undefined;
  if (options.syntheticSynapses) {
    const synResult = generateSyntheticSynapses(creature);
    syntheticKeys = synResult.syntheticKeys;
    // Invalidate WASM/state caches after structural change.
    creature.clearState();
    // Issue #3843: `generateSyntheticSynapses` ends in `connectBatch` —
    // potentially thousands of new synapses, every one a hash input. The
    // creature's uuid was already materialised by `Training.ts` before
    // `prepareTraining` ran, and neither `clearState()` nor `connectBatch`
    // touches identity, so shed it here rather than let the stale value live
    // for the whole run (it reaches disk as a trace filename).
    delete creature.uuid;
  }

  return {
    backPropConfig,
    feedbackLoop,
    targetError,
    iterations,
    trainingSampleRate,
    timeoutTS,
    ID: shortId,
    syntheticKeys,
  };
}
