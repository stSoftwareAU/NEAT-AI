/**
 * TrainingSetup.ts — Pre-training setup phase.
 *
 * Issue #2399: Responsible for dataset discovery, option resolution and
 * synthetic synapse injection — everything that must happen once before
 * the Rust trainer is called (Issue #4240: the TypeScript epoch loop and
 * its buffers are gone).
 */

import { yellow } from "@std/fmt/colors";
import { readDatasetDirEntriesSync } from "@architecture/DatasetIO.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import type { Creature } from "@creature";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import {
  type BackPropagationArguments,
  createBackPropagationConfig,
} from "@propagate/BackPropagation.ts";
import { generateSyntheticSynapses } from "@propagate/SyntheticSynapses.ts";
import { computeTimeoutTS } from "@architecture/training/TrainingTimeout.ts";

/**
 * Formats a fractional percentage value with colour highlighting.
 *
 * Exposed so the loop module can emit consistent progress messages.
 */
export function fp(percentage: number): string {
  if (Math.abs(1 - percentage) < Number.EPSILON) {
    return yellow("100%");
  }

  return yellow((percentage * 100).toFixed(1) + "%");
}

/**
 * Scans a data directory for binary training files.
 *
 * This function reads a directory and returns information about available
 * binary training files. It can optionally shuffle the file order for
 * randomised training or sort them for deterministic training.
 *
 * @param dataDir - Path to the directory containing training data
 * @param options - Training options including randomisation settings
 * @returns Object containing array of binary file paths
 */
export function dataFiles(
  dataDir: string,
  options: TrainOptions = {},
): { files: string[] } {
  const binaryFiles: string[] = [];

  // Issue #3412: a vanished dataset directory fails loud as a DatasetError
  // naming the path rather than a bare Deno.errors.NotFound.
  for (const dirEntry of readDatasetDirEntriesSync(dataDir)) {
    if (dirEntry.isFile) {
      const fn = dirEntry.name;
      if (fn.endsWith(".bin")) {
        binaryFiles.push(`${dataDir}/${fn}`);
      }
    }
  }

  const files = binaryFiles;

  if (!options.disableRandomSamples) {
    const rng = getRandomNumberGenerator();
    for (let i = files.length; i--;) {
      const j = Math.round(rng.random() * i);
      [files[i], files[j]] = [files[j], files[i]];
    }
  } else {
    files.sort();
  }

  return {
    files: binaryFiles,
  };
}

/**
 * Resolves the per-iteration target error, clamping to a tiny positive
 * floor so downstream comparisons behave sensibly.
 */
export function resolveTargetError(options: TrainOptions): number {
  return options.targetError !== undefined &&
      Number.isFinite(options.targetError)
    ? Math.max(options.targetError, 0.000_000_1)
    : 0.05;
}

/**
 * Resolves the total iteration count, guaranteeing at least one pass.
 */
export function resolveIterations(options: TrainOptions): number {
  return Math.max(options.iterations ? options.iterations : 2, 1);
}

/**
 * Resolves the training sample rate, clamping into a safe (0, 1] range.
 */
export function resolveTrainingSampleRate(options: TrainOptions): number {
  return Math.min(1, Math.max(0.0001, options.trainingSampleRate ?? 1));
}

/**
 * Fully resolved state produced by the setup phase. The Rust trainDir
 * bridge consumes this and never touches the raw options again for these
 * fields.
 */
export interface TrainingSetupState {
  backPropConfig: ReturnType<typeof createBackPropagationConfig>;
  iterationConfig: BackPropagationArguments;
  feedbackLoop: boolean;
  targetError: number;
  iterations: number;
  trainingSampleRate: number;
  trainingTimeOutMinutes: number;
  /**
   * Absolute hard deadline (epoch ms) to clamp the relative timeout against.
   * Issue #2899: undefined/0 leaves the relative budget unchanged.
   */
  hardDeadlineTS: number | undefined;
  /**
   * The run's single absolute timeout (epoch ms; 0 = none), computed once by
   * {@link prepareTraining} as `computeTimeoutTS(now, trainingTimeOutMinutes,
   * hardDeadlineTS)` (Issue #4119). The Rust trainDir bridge reads this
   * value, so nothing can restart the budget.
   */
  timeoutTS: number;
  ID: string;
  BYTES_PER_RECORD: number;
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
  const targetError = resolveTargetError(options);
  const iterations = resolveIterations(options);
  const trainingSampleRate = resolveTrainingSampleRate(options);
  const trainingTimeOutMinutes = options.trainingTimeOutMinutes ?? 0;
  // Issue #2899: carry the absolute hard deadline through to epoch state.
  const hardDeadlineTS = options.hardDeadlineTS;
  // Issue #4119: the one timeout for this run. Computed here, once, and read
  // by every backend, so backend selection or fallback cannot restart it.
  const timeoutTS = computeTimeoutTS(
    Date.now(),
    trainingTimeOutMinutes,
    hardDeadlineTS,
  );

  const valuesCount = creature.input + creature.output;
  const BYTES_PER_RECORD = valuesCount * 4; // Each float is 4 bytes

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

  // Issue #1540: Pre-allocate a mutable iteration config and update in
  // place each iteration, avoiding a frozen copy per iteration.
  const iterationConfig: BackPropagationArguments = { ...backPropConfig };

  // shortId is derived from the creature UUID by the orchestrator; we
  // expose it via setup state to keep the loop and teardown self-contained.
  void shortId;

  return {
    backPropConfig,
    iterationConfig,
    feedbackLoop,
    targetError,
    iterations,
    trainingSampleRate,
    trainingTimeOutMinutes,
    hardDeadlineTS,
    timeoutTS,
    ID: shortId,
    BYTES_PER_RECORD,
    syntheticKeys,
  };
}
