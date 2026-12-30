/**
 * Drives `trainDir` through `libneat_ai` (Issues #3741, #4241, #4620).
 *
 * Rust is the only trainer behind `trainDir`, and it is in NEAT-AI's own
 * library. A request it cannot honour throws a {@link RustTrainDirError} that
 * names the reason before any work starts.
 *
 * Rust runs the training and finishes it (Issue #4502). What stays here are the
 * checks of removed options and output weights, the log lines, and giving the
 * live creature what it learnt.
 *
 * Each run writes the `[training-backend]` and `[training-phase]` lines that
 * `TrainDirBackendReport.ts` describes. A pooled worker relays them to the
 * parent's logger.
 */

import { resolve } from "@std/path";
import { blue } from "@std/fmt/colors";
import type { CostInterface } from "@costs/CostInterface.ts";
import {
  assertOutputWeightsMatchOutputs,
  validateOutputWeights,
} from "@costs/OutputWeights.ts";
import type { Creature } from "@creature";
import { refuseRemovedOptions } from "@propagate/BackPropagation.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { getLogger } from "@utils/Logger.ts";
import { getTag } from "@stsoftware/tags/mod";
import {
  overdueTraining,
  TRAINING_TASK_WATCHDOG_GRACE_MS,
} from "@neat/PerTaskTrainingTimeout.ts";
import type { TrainingSetupState } from "@architecture/training/TrainingSetup.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import {
  trainingCheck,
  type TrainingRun,
  trainingRun,
  trainingRunAsync,
  type TrainingRunInput,
} from "@architecture/training/RustTrainingPolicy.ts";
import { RustTrainDirError } from "@errors/RustTrainDirError.ts";
import type { Sender } from "@utils/NeatAiLibrary.ts";
import {
  msFromDeadline,
  reportTrainDirBackend,
  reportTrainDirPhase,
} from "@architecture/training/TrainDirBackendReport.ts";

/** A numeric environment override; unset, blank or not allowed is absent. */
function readEnvNumber(key: string): number | undefined {
  try {
    const raw = Deno.env.get(key);
    return raw === undefined || raw.trim() === "" ? undefined : Number(raw);
  } catch {
    return undefined;
  }
}

/**
 * Throws a `REMOVED_OPTION` `ConfigurationError` for an option NEAT-AI no
 * longer has, then a {@link RustTrainDirError} when the Rust trainer cannot run
 * this request. Call it before setting the run up, so a refused request leaves
 * the creature untouched.
 */
export function assertRustTrainDirReady(
  creature: Creature,
  options: TrainOptions,
  cost: CostInterface,
): void {
  refuseRemovedOptions(options);
  // An expired `hardDeadlineTS` is no reason to refuse: a run already out of time
  // returns on the normal result path (Issue #4241).
  const refusal = trainingCheck(
    cost.getName(),
    creature.forwardOnly === true,
    options,
  );
  if (refusal !== undefined) {
    throw new RustTrainDirError(
      `trainDir runs only on the Rust trainer, which cannot take this ` +
        `request: ${refusal.message}.`,
      refusal.reason,
    );
  }
  const outputWeights = validateOutputWeights(
    options.outputWeights,
    cost.getName(),
  );
  assertOutputWeightsMatchOutputs(outputWeights, creature.output);
}

function reportPhase(
  setup: TrainingSetupState,
  phase: "native-returned" | "finalised",
  at: number,
  timedOut: boolean,
): void {
  reportTrainDirPhase(setup.ID, {
    phase,
    timedOut,
    msFromDeadline: msFromDeadline(setup.timeoutTS, at),
  });
}

/** Gives `creature` what it learnt, and says how the run went. */
export function packageTrainingResult(
  creature: Creature,
  setup: TrainingSetupState,
  { outcome, creature: best, trace, compact }: TrainingRun,
): TrainingResult {
  const { iteration, error, timedOut, bestMeasure } = outcome;
  reportPhase(setup, "native-returned", outcome.trainedAt, timedOut);
  // Without one, the live creature already is the one to keep.
  if (best) creature.loadFrom(best, false, "training:rustTrainDir");

  const task = `Training ${blue(setup.ID)}`;
  const logger = getLogger();
  if (outcome.note !== undefined) logger.info(`${task} ${outcome.note}`);
  if (outcome.late && outcome.finalisation === "full") {
    logger.info(
      `${task} deadline passed during finalisation; returning the trained weights without a compacted copy`,
    );
  }
  if (outcome.refused !== undefined) {
    logger.warn(
      `[training-compaction] task=${setup.ID} request refused; retaining trained result without compacted copy: ${outcome.refused}`,
    );
  }

  const now = Date.now();
  if (timedOut && overdueTraining([setup.timeoutTS], now)[0]) {
    logger.warn(
      `${task} native adapter finalisation settled after the watchdog window (deadline + ${
        TRAINING_TASK_WATCHDOG_GRACE_MS / 1000
      } s); diagnostic only, the result is unchanged.`,
    );
  }
  reportPhase(setup, "finalised", now, timedOut);
  return {
    ID: setup.ID,
    iteration,
    error: error ?? Number.NaN,
    trace: trace ?? creature.traceJSON(),
    compact,
    timedOut,
    bestMeasure,
  };
}

/** What to train and how; it also writes the backend line. */
function planTraining(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  records: number,
): [CreatureExport, TrainingRunInput] {
  const config = setup.backPropConfig;
  const input: TrainingRunInput = {
    records,
    settings: {
      iterations: setup.iterations,
      targetError: setup.targetError,
      trainingSampleRate: setup.trainingSampleRate,
      timeoutTS: setup.timeoutTS,
    },
    config: {
      disableRandomSamples: config.disableRandomSamples,
      learningRate: config.learningRate,
      learningRateStrategy: config.learningRateStrategy,
      learningRateDecay: config.learningRateDecay,
      normaliseGradients: config.normaliseGradients,
      maximumBiasAdjustmentScale: config.maximumBiasAdjustmentScale,
      maximumWeightAdjustmentScale: config.maximumWeightAdjustmentScale,
    },
    finish: {
      syntheticSynapses: setup.syntheticSynapses,
      plankConstant: config.plankConstant,
      feedbackLoop: setup.feedbackLoop,
    },
    trainingData: resolve(Deno.cwd(), dataDir),
    traceStore: options.traceStore,
    cost: cost.getName(),
    trainer: options.trainer,
    outputWeights: options.outputWeights,
    drawnSeed: crypto.getRandomValues(new Uint32Array(1))[0],
    seedOverride: readEnvNumber("NEAT_AI_BACKPROP_SEED"),
    stepScaleOverride: readEnvNumber("NEAT_AI_BACKPROP_STEP_SCALE"),
    errorTag: getTag(creature, "error") ?? undefined,
    untrainedErrorTag: getTag(creature, "untrained-error") ?? undefined,
  };
  reportTrainDirBackend(setup.ID, setup.timeoutTS > 0);
  return [creature.exportJSON(), input];
}

/**
 * Run the Rust trainer and package a TypeScript {@link TrainingResult}.
 * The caller checks the request first with {@link assertRustTrainDirReady}.
 */
export function runRustTrainDir(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  records: number,
): TrainingResult {
  const run = trainingRun(
    ...planTraining(creature, dataDir, options, setup, cost, records),
  );
  return packageTrainingResult(creature, setup, run);
}

/**
 * The same as {@link runRustTrainDir}, while this thread goes on. `sendBy` makes
 * the call of the library.
 */
export async function runRustTrainDirAsync(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  records: number,
  sendBy?: Sender,
): Promise<TrainingResult> {
  const run = await trainingRunAsync(
    ...planTraining(creature, dataDir, options, setup, cost, records),
    sendBy,
  );
  return packageTrainingResult(creature, setup, run);
}
