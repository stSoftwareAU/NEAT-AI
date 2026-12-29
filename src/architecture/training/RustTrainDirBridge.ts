/**
 * Drive `trainDir` through `libneat_ai_backpropagation` over Deno FFI
 * (Issues #3741, #3765, #4119, #4241).
 *
 * Rust is the only trainer behind `trainDir` (Issue #4241). There is no
 * TypeScript / WASM training loop behind it, no CLI-spawn fallback and no
 * switch that turns Rust off. A request the Rust trainer cannot honour (see
 * {@link rustTrainDirUnsupportedReason}) throws a {@link RustTrainDirError}
 * that names the reason before any work starts, and a library that cannot be
 * resolved or opened throws one that names the fix.
 *
 * `trainingSampleRate` maps to `maxRecords` (seeded random sample unless
 * `disableRandomSamples`). `traceStore` is forwarded to the ABI.
 *
 * `trainer: "ordinary"` selects the ordinary trainer through variational v1.
 * An unsupported explicit request is refused before setup; unset omits the
 * wire field so the library retains mode selection.
 *
 * Output weights: `outputWeights` goes to the trainer as the request's
 * `outputWeights` only when the library advertises the output-weights
 * capability for the cost; otherwise the request is refused with reason
 * `OUTPUT_WEIGHTS` rather than trained unweighted. Unset, the field is omitted.
 *
 * Frozen (Issue #4240): a creature with a frozen neuron or synapse trains as
 * any other; the trainer leaves the frozen bias and weight bit-identical and
 * keeps the marks. A library older than {@link FROZEN_MIN_VERSION} would move
 * them, so with one loaded such a creature is refused with reason `FROZEN`.
 *
 * Deadline (Issue #4119): the run's one absolute timeout, `setup.timeoutTS`,
 * goes to the trainer as `deadlineEpochMs` only when the library advertises
 * the deadline capability. A capable trainer's response is the whole summary.
 * A timed-out run returns on the normal result path, without the unbounded
 * finalisation stages (Issue #4394). A legacy library never receives the
 * deadline, and a run with a deadline on one logs a warning once per library.
 *
 * Policy (Issue #4489): what is refused, the request's fields and how the
 * response is read are Rust's, through `RustTrainingPolicy.ts`. This module is
 * the transport: the library checks, the call and the work directory.
 *
 * Backend report (Issue #4146): each native train writes one
 * `[training-backend]` line before invoking native training (see
 * `TrainDirBackendReport.ts`). The once-per-library `[NEAT-AI] trainDir using
 * ...` line and the legacy-deadline warning go through the same reporter, so a
 * pooled worker relays them to the parent's logger.
 */

import { join, resolve } from "@std/path";
import { blue } from "@std/fmt/colors";
import type { CostInterface } from "@costs/CostInterface.ts";
import {
  assertOutputWeightsMatchOutputs,
  validateOutputWeights,
} from "@costs/OutputWeights.ts";
import type { Creature } from "@creature";
import { refuseRemovedOptions } from "@propagate/BackPropagation.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import type {
  CreatureExport,
  CreatureTrace,
} from "@architecture/CreatureInterfaces.ts";
import { getLogger } from "@utils/Logger.ts";
import { getTag } from "@stsoftware/tags/mod";
import {
  isPastTrainingDeadline,
  TRAINING_TASK_WATCHDOG_GRACE_MS,
} from "@neat/PerTaskTrainingTimeout.ts";
import {
  finaliseDeadlineStopped,
  finaliseTraining,
  returnInputCreature,
} from "@architecture/training/TrainingTeardown.ts";
import type { TrainingSetupState } from "@architecture/training/TrainingSetup.ts";
import type { TrainingLoopResult } from "@architecture/training/TrainingLoop.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import { msFromDeadline } from "@architecture/training/TrainDirBackendReport.ts";
import {
  trainingAlignTrace,
  trainingExpired,
  trainingOutcome,
  trainingRefusal,
  trainingRequest,
} from "@architecture/training/RustTrainingPolicy.ts";
import {
  RustTrainDirError,
  type RustTrainDirErrorReason,
} from "@errors/RustTrainDirError.ts";
import {
  closeNativeBackpropLibrary,
  findNativeBackpropLibrary,
  FROZEN_MIN_VERSION,
  isNativeBackpropAvailable,
  nativeBackpropCostCapability,
  nativeBackpropDeadlineCapability,
  nativeBackpropFrozenCapability,
  nativeBackpropOutputWeightsCapability,
  nativeBackpropTargetErrorCapability,
  nativeBackpropTrain,
  nativeBackpropTrainAsync,
  type NativeBackpropTrainRequest,
  type NativeBackpropTrainResponse,
  nativeBackpropVariationalCapability,
  unsupportedTrainCostMessage,
} from "@architecture/training/NativeBackpropLibrary.ts";
import {
  reportTrainDirBackend,
  reportTrainDirMessage,
  reportTrainDirPhase,
} from "@architecture/training/TrainDirBackendReport.ts";

function readEnvString(key: string): string | undefined {
  try {
    const v = Deno.env.get(key);
    if (v === undefined || v.trim() === "") return undefined;
    return v;
  } catch {
    return undefined;
  }
}

let loggedTrainDirBackend: string | undefined;

/** A numeric environment override; unset or blank is absent. */
function readEnvNumber(key: string): number | undefined {
  const raw = readEnvString(key);
  return raw === undefined ? undefined : Number(raw);
}

/** Why the Rust trainer cannot take a request, with its typed reason. */
export interface RustTrainDirUnsupported {
  reason: RustTrainDirErrorReason;
  message: string;
}

/**
 * Why the Rust trainer cannot take this `trainDir` request, or `undefined`
 * when it can (Issue #4241). Each of these used to divert the request to the
 * TypeScript / WASM loop without a word; each is now an error.
 *
 * Reads the options themselves rather than the training setup, so it can run
 * before setup touches the creature (synthetic synapses) or exports it.
 */
export function rustTrainDirUnsupportedReason(
  creature: Creature,
  options: TrainOptions,
  cost: CostInterface,
): RustTrainDirUnsupported | undefined {
  // An expired `hardDeadlineTS` is not a reason: it reaches the trainer as
  // `deadlineEpochMs`, and a run already out of time returns on the normal
  // result path rather than as a worker error (Issue #4241).
  const costMessage = unsupportedTrainCostMessage(cost.getName());
  if (costMessage !== undefined) {
    return { reason: "COST", message: costMessage };
  }
  return trainingRefusal(creature.forwardOnly === true, options);
}

/**
 * Throws a `REMOVED_OPTION` `ConfigurationError` for an option NEAT-AI no
 * longer has, then a {@link RustTrainDirError} when the Rust trainer cannot run
 * this request: first an unsupported option, named; then a missing library, with
 * the fix. Call it before setting the run up, so a refused request leaves the
 * creature untouched.
 */
export function assertRustTrainDirReady(
  creature: Creature,
  options: TrainOptions,
  cost: CostInterface,
): void {
  refuseRemovedOptions(options);
  const unsupported = rustTrainDirUnsupportedReason(creature, options, cost);
  if (unsupported !== undefined) {
    throw new RustTrainDirError(
      `trainDir runs only on the Rust trainer (libneat_ai_backpropagation), ` +
        `which cannot take this request: ${unsupported.message}.`,
      unsupported.reason,
    );
  }
  const outputWeights = validateOutputWeights(
    options.outputWeights,
    cost.getName(),
  );
  assertOutputWeightsMatchOutputs(outputWeights, creature.output);
  assertNativeLibraryAvailable();
  assertLibraryKeepsFrozen(creature);
  assertLibraryTakesCost(cost);
  if (
    options.trainer !== undefined &&
    (options.trainer !== "ordinary" ||
      !nativeBackpropVariationalCapability().includes("ordinary"))
  ) {
    throw new RustTrainDirError(
      "trainDir trainer must be ordinary and requires the variational capability listing ordinary; update NEAT-AI-Backpropagation.",
      "VARIATIONAL",
    );
  }
  assertLibraryTakesOutputWeights(outputWeights, cost);
}

/**
 * Output weights need a library that advertises them for the cost; any other
 * library would train unweighted, so the request is refused instead.
 */
function assertLibraryTakesOutputWeights(
  outputWeights: readonly number[] | undefined,
  cost: CostInterface,
): void {
  if (outputWeights === undefined) return;
  const name = cost.getName();
  const capability = nativeBackpropOutputWeightsCapability();
  if (capability?.costs.includes(name)) return;
  const advertised = capability === undefined
    ? "it advertises no outputWeights capability"
    : `it weights only ${capability.costs.join(", ") || "no cost"}`;
  throw new RustTrainDirError(
    `trainDir runs only on the Rust trainer (libneat_ai_backpropagation), ` +
      `and the loaded library cannot apply outputWeights with cost ${name} ` +
      `(${advertised}). Update NEAT-AI-Backpropagation to a release with the ` +
      "outputWeights capability.",
    "OUTPUT_WEIGHTS",
  );
}

/**
 * A creature with a frozen neuron or synapse needs a library that leaves the
 * frozen values in place (Issue #4240); an older library would move them.
 */
function assertLibraryKeepsFrozen(creature: Creature): void {
  const part = creature.neurons.some((neuron) => neuron.frozen)
    ? "neuron"
    : creature.synapses.some((synapse) => synapse.frozen)
    ? "synapse"
    : undefined;
  if (part === undefined || nativeBackpropFrozenCapability()) return;
  throw new RustTrainDirError(
    `trainDir runs only on the Rust trainer (libneat_ai_backpropagation), ` +
      `and the loaded library would move the values of a frozen ${part}. ` +
      `Update NEAT-AI-Backpropagation to ${FROZEN_MIN_VERSION} or later.`,
    "FROZEN",
  );
}

/**
 * A cost other than MSE needs a library that advertises it (Issue #4241); an
 * older library measures MSE only and must not be sent `cost`.
 */
function assertLibraryTakesCost(cost: CostInterface): void {
  const name = cost.getName();
  if (name === "MSE") return;
  const advertised = nativeBackpropCostCapability();
  if (advertised.includes(name)) return;
  throw new RustTrainDirError(
    `trainDir runs only on the Rust trainer (libneat_ai_backpropagation), ` +
      `and the loaded library cannot measure cost ${name} (it advertises ${
        advertised.length === 0 ? "no cost capability" : advertised.join(", ")
      }). Update NEAT-AI-Backpropagation to a release with the cost capability.`,
    "COST",
  );
}

/**
 * Throws a {@link RustTrainDirError} naming the fix when
 * `libneat_ai_backpropagation` cannot be resolved or opened.
 */
function assertNativeLibraryAvailable(): void {
  if (isNativeBackpropAvailable()) return;
  throw new RustTrainDirError(
    "trainDir requires libneat_ai_backpropagation, which was not found or " +
      "failed to load. Build it with `cargo build --release -p " +
      "neat_ai_backpropagation` in NEAT-AI-Backpropagation and point " +
      "NEAT_AI_BACKPROP_LIB_PATH at the library (or its directory), or put " +
      "it in ~/.cargo/lib/ or a sibling ../NEAT-AI-Backpropagation/target/release/. " +
      "The process also needs --allow-ffi.",
    "LIBRARY_MISSING",
  );
}

// Isolated clock seam for deterministic finalisation-window tests.
let finalisationNow: () => number = Date.now;
export function __setFinalisationNowForTests(now?: () => number): void {
  finalisationNow = now ?? Date.now;
}

/**
 * Whole ms from the task deadline to now, for the `[training-phase]` lines
 * (Issue #4146). `undefined` when the task has no deadline.
 */
function msFromDeadlineNow(setup: TrainingSetupState): number | undefined {
  return msFromDeadline(setup.timeoutTS, finalisationNow());
}

/**
 * The engine leaves synapse tags out of its best creature and trace, and
 * `src/reconstruct/CRISPR.ts` reads them to know a creature was already
 * processed: put the input's tags on the matching synapses of `trained`. Tags
 * the engine did return are kept.
 */
function carrySynapseTags(
  input: CreatureExport,
  trained: CreatureExport | CreatureTrace,
): void {
  for (
    const { row, creatureRow } of trainingAlignTrace(input, trained).synapses
  ) {
    const { tags } = input.synapses[creatureRow];
    if (tags) trained.synapses[row].tags ??= tags.slice();
  }
}

/**
 * Load the trainer's best creature and finalise it as Rust's
 * `training.outcome` says.
 */
function packageTrainingResult(
  creature: Creature,
  setup: TrainingSetupState,
  response: NativeBackpropTrainResponse,
  deadlineCapable: boolean,
): TrainingResult {
  const { bestCreatureJson, ...rest } = response;
  const bestJson = JSON.parse(bestCreatureJson) as CreatureExport;
  const nativeTrace = readNativeBestTrace(response.bestTracePath);
  if (creature.synapses.some((synapse) => synapse.tags?.length)) {
    const input = creature.exportJSON();
    carrySynapseTags(input, bestJson);
    if (nativeTrace) carrySynapseTags(input, nativeTrace);
  }
  // The tags are read before `loadFrom`, while the creature still carries its
  // pre-training ones.
  const outcome = trainingOutcome({
    errorTag: getTag(creature, "error") ?? undefined,
    untrainedErrorTag: getTag(creature, "untrained-error") ?? undefined,
    now: finalisationNow(),
    timeoutTS: setup.timeoutTS,
    deadlineCapable,
    response: rest,
  });
  // An untrained run's live creature already is the input.
  if (outcome.finalisation !== "input") {
    creature.loadFrom(bestJson, false, "training:rustTrainDir");
  }
  if (outcome.note !== undefined) {
    getLogger().info(`Training ${blue(setup.ID)} ${outcome.note}`);
  }

  const { iteration } = outcome;
  const bestError = outcome.error ?? Number.NaN;
  const finalise = (): TrainingResult => {
    if (outcome.finalisation === "input") {
      return returnInputCreature(creature, setup.syntheticKeys, {
        ID: setup.ID,
        iteration,
        error: bestError,
      });
    }
    const loop: TrainingLoopResult = {
      iteration,
      bestError,
      // The Rust trainer accumulates the trace; the TypeScript state stays empty.
      bestTraceJSON: nativeTrace ?? creature.traceJSON(),
    };
    // Issue #4394: a run already past its deadline runs none of the unbounded
    // synchronous finalisation stages.
    return outcome.finalisation === "stopped"
      ? finaliseDeadlineStopped(
        creature,
        loop,
        setup.backPropConfig.plankConstant,
        setup.syntheticKeys,
        setup.ID,
      )
      : finaliseTraining(
        creature,
        loop,
        setup.backPropConfig,
        setup.feedbackLoop,
        setup.syntheticKeys,
        setup.ID,
        // Issue #4489: the deadline itself, without the watchdog grace.
        () => trainingExpired(finalisationNow(), setup.timeoutTS),
      );
  };
  const finalised = finalise();

  if (
    outcome.timedOut &&
    isPastTrainingDeadline(setup.timeoutTS, finalisationNow())
  ) {
    getLogger().warn(
      `Training ${
        blue(setup.ID)
      } native adapter finalisation settled after the watchdog window (deadline + ${
        TRAINING_TASK_WATCHDOG_GRACE_MS / 1000
      } s); diagnostic only, the result is unchanged.`,
    );
  }

  reportTrainDirPhase(setup.ID, {
    phase: "finalised",
    timedOut: outcome.timedOut,
    msFromDeadline: msFromDeadlineNow(setup),
  });
  // Legacy trainers report no outcome beyond the MSE, so their result keeps
  // the old shape.
  if (!deadlineCapable) return finalised;

  return {
    ...finalised,
    timedOut: outcome.timedOut,
    bestMeasure: outcome.bestMeasure,
  };
}

/** Backends already warned about the missing deadline capability (Issue #4119). */
const legacyDeadlineWarnedBackends = new Set<string>();

/**
 * Warn once per backend that a run with a deadline reaches a trainer that
 * cannot enforce it (Issue #4119). The run itself is unchanged. The warning
 * goes through the training reporter, so a worker relays it to the parent
 * (Issue #4146).
 */
function warnLegacyDeadlineOnce(backendKey: string, backend: string): void {
  if (legacyDeadlineWarnedBackends.has(backendKey)) return;
  legacyDeadlineWarnedBackends.add(backendKey);
  reportTrainDirMessage(
    "warn",
    `[NEAT-AI] trainDir backend ${backend} does not advertise the native deadline capability, ` +
      `so the per-task deadline is NOT enforced natively. The stuck-task watchdog ` +
      `(deadline + ${
        TRAINING_TASK_WATCHDOG_GRACE_MS / 1000
      } s) is the only stop for this run; ` +
      `upgrade NEAT-AI-Backpropagation (issue #214) to enforce the deadline.`,
  );
}

/** Test seam: forget which backends have already been warned about. */
export function __resetNativeDeadlineDiagnosticsForTests(): void {
  legacyDeadlineWarnedBackends.clear();
  targetErrorWarnedBackends.clear();
}

/** Backends already warned about the missing targetError capability (Issue #4241). */
const targetErrorWarnedBackends = new Set<string>();

/**
 * Warn once per backend that the trainer cannot stop at `targetError`
 * (Issue #4241). The run trains every epoch; nothing else changes.
 */
function warnTargetErrorNotHonouredOnce(
  backendKey: string,
  backend: string,
): void {
  if (targetErrorWarnedBackends.has(backendKey)) return;
  targetErrorWarnedBackends.add(backendKey);
  reportTrainDirMessage(
    "warn",
    `[NEAT-AI] trainDir backend ${backend} does not advertise the targetError capability, ` +
      `so targetError is NOT honoured and every epoch runs; ` +
      `upgrade NEAT-AI-Backpropagation to a release with the targetError capability.`,
  );
}

interface FfiTrainPlan {
  request: NativeBackpropTrainRequest;
  deadlineCapable: boolean;
}

/** Build the request and write the backend report; shared by the sync and async paths. */
function prepareFfiTrain(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  workDir: string,
  records: number,
): FfiTrainPlan {
  const outputDir = join(workDir, "out");
  Deno.mkdirSync(outputDir);
  const deadlineCapability = nativeBackpropDeadlineCapability();
  const deadlineCapable = deadlineCapability !== undefined;
  const targetErrorCapable = nativeBackpropTargetErrorCapability();
  const libraryPath = findNativeBackpropLibrary() ?? "loaded";
  const config = setup.backPropConfig;
  const request: NativeBackpropTrainRequest = {
    creatureJson: JSON.stringify(creature.exportJSON()),
    ...trainingRequest({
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
      trainingData: resolve(Deno.cwd(), dataDir),
      outputDir: resolve(Deno.cwd(), outputDir),
      traceStore: options.traceStore,
      cost: cost.getName(),
      trainer: options.trainer,
      outputWeights: options.outputWeights,
      drawnSeed: crypto.getRandomValues(new Uint32Array(1))[0],
      seedOverride: readEnvNumber("NEAT_AI_BACKPROP_SEED"),
      stepScaleOverride: readEnvNumber("NEAT_AI_BACKPROP_STEP_SCALE"),
      library: {
        deadline: deadlineCapable,
        targetError: targetErrorCapable,
      },
    }),
  };

  const backendKey = `ffi:${libraryPath}`;
  if (loggedTrainDirBackend !== backendKey) {
    loggedTrainDirBackend = backendKey;
    reportTrainDirMessage(
      "info",
      `[NEAT-AI] trainDir using FFI libneat_ai_backpropagation`,
    );
  }
  if (!deadlineCapable && setup.timeoutTS > 0) {
    warnLegacyDeadlineOnce(
      backendKey,
      `libneat_ai_backpropagation at ${libraryPath}`,
    );
  }

  if (!targetErrorCapable) {
    warnTargetErrorNotHonouredOnce(
      backendKey,
      `libneat_ai_backpropagation at ${libraryPath}`,
    );
  }

  reportTrainDirBackend(setup.ID, {
    backend: "ffi",
    deadlineSent: request.deadlineEpochMs !== undefined,
    capability: deadlineCapability === undefined
      ? "none"
      : String(deadlineCapability.version),
  });
  return { request, deadlineCapable };
}

/** Package a native response; shared by the sync and async paths. */
function finishFfiTrain(
  creature: Creature,
  setup: TrainingSetupState,
  response: NativeBackpropTrainResponse,
  deadlineCapable: boolean,
): TrainingResult {
  reportTrainDirPhase(setup.ID, {
    phase: "native-returned",
    timedOut: response.timedOut,
    msFromDeadline: msFromDeadlineNow(setup),
  });
  return packageTrainingResult(creature, setup, response, deadlineCapable);
}

/**
 * The best epoch's trace the Rust trainer wrote beside `best.json` when the
 * request named a `traceStore` (NEAT-AI-Backpropagation#78), read before the
 * work directory is removed. `undefined` when the response names none.
 */
function readNativeBestTrace(
  path: string | null | undefined,
): CreatureTrace | undefined {
  if (!path) return undefined;
  return JSON.parse(Deno.readTextFileSync(path)) as CreatureTrace;
}

function ffiTrainDir(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  workDir: string,
  records: number,
): TrainingResult {
  const plan = prepareFfiTrain(
    creature,
    dataDir,
    options,
    setup,
    cost,
    workDir,
    records,
  );
  const response = nativeBackpropTrain(plan.request);
  return finishFfiTrain(creature, setup, response, plan.deadlineCapable);
}

async function ffiTrainDirAsync(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  workDir: string,
  records: number,
): Promise<TrainingResult> {
  const plan = prepareFfiTrain(
    creature,
    dataDir,
    options,
    setup,
    cost,
    workDir,
    records,
  );
  const response = await nativeBackpropTrainAsync(plan.request);
  return finishFfiTrain(creature, setup, response, plan.deadlineCapable);
}

/**
 * Run the Rust trainer and package a TypeScript {@link TrainingResult}.
 * The caller checks the request first with {@link assertRustTrainDirReady}.
 * There is no fallback: a native failure throws.
 */
export function runRustTrainDir(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  records: number,
): TrainingResult {
  const workDir = Deno.makeTempDirSync({ prefix: "neat-ai-backprop-" });
  try {
    return ffiTrainDir(
      creature,
      dataDir,
      options,
      setup,
      cost,
      workDir,
      records,
    );
  } finally {
    removeWorkDir(workDir);
  }
}

/**
 * Async twin of {@link runRustTrainDir} for the worker path (Issue #4126): the
 * native trainer is awaited, so the thread is not blocked inside it.
 */
export async function runRustTrainDirAsync(
  creature: Creature,
  dataDir: string,
  options: TrainOptions,
  setup: TrainingSetupState,
  cost: CostInterface,
  records: number,
): Promise<TrainingResult> {
  const workDir = await Deno.makeTempDir({ prefix: "neat-ai-backprop-" });
  try {
    return await ffiTrainDirAsync(
      creature,
      dataDir,
      options,
      setup,
      cost,
      workDir,
      records,
    );
  } finally {
    await removeWorkDirAsync(workDir);
  }
}

async function removeWorkDirAsync(workDir: string): Promise<void> {
  try {
    await Deno.remove(workDir, { recursive: true });
  } catch (error) {
    getLogger().warn(
      `Failed to remove native training work directory ${workDir}`,
      error,
    );
  }
}

function removeWorkDir(workDir: string): void {
  try {
    Deno.removeSync(workDir, { recursive: true });
  } catch (error) {
    getLogger().warn(
      `Failed to remove native training work directory ${workDir}`,
      error,
    );
  }
}

/** Test helper: unload the FFI library between suites. */
export function __closeNativeBackpropLibraryForTests(): void {
  closeNativeBackpropLibrary();
}
