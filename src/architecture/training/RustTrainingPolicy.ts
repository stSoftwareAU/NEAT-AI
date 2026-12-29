/**
 * RustTrainingPolicy.ts — The `training.*` calls into `libneat_ai` (Issue
 * #4489).
 *
 * Rust owns the training policy (`neat-ai/src`). This module is the wire shape
 * of each call and nothing else. There is no TypeScript fallback.
 *
 * JSON has no `undefined`, `NaN` or `Infinity`: an undefined field is dropped,
 * and a non-finite number arrives as `null`, which Rust reads as absent.
 * `trainingSettings` is the one call that refuses an infinite `iterations`
 * (`NOT_FINITE`) rather than send it.
 */

import type { TrainOptions } from "@config/TrainOptions.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { DatasetError } from "@errors/DatasetError.ts";
import type { RustTrainDirErrorReason } from "@errors/RustTrainDirError.ts";
import type { BackPropagationArguments } from "@propagate/BackPropagation.ts";
import type {
  CreatureExport,
  CreatureTrace,
} from "@architecture/CreatureInterfaces.ts";
import type {
  NativeBackpropMeasure,
  NativeBackpropTrainRequest,
  NativeBackpropTrainResponse,
} from "@architecture/training/NativeBackpropLibrary.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/** `training.dataset`: what a data directory holds, or that it is not there. */
export function trainingDataset(
  dataDir: string,
  recordBytes: number,
): { files: number; records: number } | { missing: true } {
  return callNeatAi(
    "training.dataset",
    { dataDir, recordBytes },
    (message, path) =>
      new DatasetError(
        `training data could not be read: ${message}`,
        "UNREADABLE",
        path,
      ),
  );
}

/** `training.refusal`: the first option the Rust trainer cannot honour. */
export function trainingRefusal(
  forwardOnly: boolean,
  options: TrainOptions,
): { reason: RustTrainDirErrorReason; message: string } | undefined {
  const {
    dropoutRate,
    gradientOrthogonalisation,
    feedbackLoop,
    sparseRatio,
  } = options;
  const { refusal } = callNeatAi<
    { refusal: { reason: RustTrainDirErrorReason; message: string } | null }
  >("training.refusal", {
    forwardOnly,
    options: {
      dropoutRate,
      gradientOrthogonalisation,
      feedbackLoop,
      sparseRatio,
    },
  });
  return refusal ?? undefined;
}

/** `training.timeout`: the absolute timeout of a run (epoch ms; 0 = none). */
export function trainingTimeout(
  now: number,
  trainingTimeOutMinutes: number,
  hardDeadlineTS: number | undefined,
): number {
  return callNeatAi<{ timeoutTS: number }>("training.timeout", {
    now,
    trainingTimeOutMinutes,
    hardDeadlineTS,
  }).timeoutTS;
}

/** `training.expired`: whether a run is out of time at `now`. */
export function trainingExpired(now: number, timeoutTS: number): boolean {
  return callNeatAi<{ expired: boolean }>("training.expired", {
    now,
    timeoutTS,
  }).expired;
}

/** The resolved settings of a run. */
export interface TrainingSettings {
  iterations: number;
  targetError: number;
  trainingSampleRate: number;
  timeoutTS: number;
}

/**
 * `training.settings`: the options with their defaults and limits applied.
 *
 * @throws {ConfigurationError} `NOT_FINITE` when `iterations` is infinite.
 */
export function trainingSettings(
  now: number,
  options: TrainOptions,
): TrainingSettings {
  const {
    iterations,
    targetError,
    trainingSampleRate,
    trainingTimeOutMinutes,
    hardDeadlineTS,
  } = options;
  // JSON would send Infinity as absent, which means the default.
  if (iterations !== undefined && Math.abs(iterations) === Infinity) {
    throw new ConfigurationError(
      `iterations must be a finite number, not ${iterations}`,
      "NOT_FINITE",
    );
  }
  return callNeatAi<TrainingSettings>("training.settings", {
    now,
    options: {
      iterations,
      targetError,
      trainingSampleRate,
      trainingTimeOutMinutes,
      hardDeadlineTS,
    },
  });
}

/** What `training.request` builds the engine's request from. */
export interface TrainingRequestInput {
  records: number;
  settings: TrainingSettings;
  config: Pick<
    BackPropagationArguments,
    | "disableRandomSamples"
    | "learningRate"
    | "learningRateStrategy"
    | "learningRateDecay"
    | "normaliseGradients"
    | "maximumBiasAdjustmentScale"
    | "maximumWeightAdjustmentScale"
  >;
  trainingData: string;
  outputDir: string;
  traceStore?: string;
  cost: string;
  trainer?: string;
  outputWeights?: readonly number[];
  drawnSeed: number;
  seedOverride?: number;
  stepScaleOverride?: number;
  library: { deadline: boolean; targetError: boolean };
}

/** `training.request`: the engine's request, less `creatureJson`. */
export function trainingRequest(
  input: TrainingRequestInput,
): Omit<NativeBackpropTrainRequest, "creatureJson"> {
  return callNeatAi<
    { request: Omit<NativeBackpropTrainRequest, "creatureJson"> }
  >("training.request", { ...input }).request;
}

/** What `training.outcome` reads. */
export interface TrainingOutcomeInput {
  errorTag?: string;
  untrainedErrorTag?: string;
  now: number;
  timeoutTS: number;
  deadlineCapable: boolean;
  response: Omit<NativeBackpropTrainResponse, "bestCreatureJson">;
}

/** How a returned run is to be reported and finalised. */
export interface TrainingOutcome {
  iteration: number;
  /** `null` when no error is known; JSON has no `NaN`. */
  error: number | null;
  timedOut: boolean;
  bestMeasure?: NativeBackpropMeasure["kind"];
  finalisation: "input" | "stopped" | "full";
  note?: string;
}

/** `training.outcome`: reads the engine's response. */
export function trainingOutcome(input: TrainingOutcomeInput): TrainingOutcome {
  return callNeatAi<TrainingOutcome>("training.outcome", { ...input });
}

/**
 * `training.alignTrace`: which rows of `trace` the creature still has, and the
 * creature row each one matches. Only the names of the rows cross the boundary.
 */
export function trainingAlignTrace(
  creature: CreatureExport,
  trace: CreatureExport | CreatureTrace,
): {
  neurons: { row: number; creatureRow: number }[];
  synapses: { row: number; creatureRow: number; untyped: boolean }[];
} {
  const rows = ({ neurons, synapses }: CreatureExport | CreatureTrace) => ({
    neurons: neurons.map((n) => n.uuid ?? null),
    synapses: synapses.map(({ fromUUID, toUUID, type }) => ({
      fromUUID,
      toUUID,
      type,
    })),
  });
  return callNeatAi("training.alignTrace", {
    creature: rows(creature),
    trace: rows(trace),
  });
}
