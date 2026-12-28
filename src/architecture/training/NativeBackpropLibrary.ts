/**
 * Native `libneat_ai_backpropagation` for in-process `trainDir` (Issue #3765).
 *
 * The only `trainDir` backend since Issue #4241 (no CLI, no TypeScript
 * fallback; see `RustTrainDirBridge.ts`). The C ABI
 * is owned by NEAT-AI-Backpropagation (issue #84): JSON request bytes in, an
 * owned {@link NeatBackpropBuffer} out. Resolution mirrors Discovery / native
 * core:
 *
 * 0. `NEAT_AI_BACKPROP_LIB_PATH` (file or directory)
 * 1. `~/.cargo/lib/`
 * 2. `./target/release/` (cwd)
 * 3. sibling `../NEAT-AI-Backpropagation/target/release/`
 *
 * {@link checkNativeBackpropLoadable} is the start-up pre-flight (Issue #4262):
 * `evolveDir` runs it before the first generation when it will train, so a
 * missing library stops the run instead of failing every training task. It
 * opens and closes its own handle and leaves the state below untouched.
 *
 * The library is not opened at module load. Callers load it on first use, so
 * a worker that never trains never `dlopen`s it.
 *
 * Deadline capability (Issue #4119; NEAT-AI-Backpropagation issue #214, ABI
 * version stays 1): `neat_backprop_capabilities` advertises the per-task
 * deadline. A library without the symbol, or one advertising a version other
 * than 1, is legacy for this purpose and must never receive `deadlineEpochMs`,
 * because its request parser rejects unknown fields. A deadline-capable
 * library always returns the `timedOut` / `timeout` / `completedEpochs` /
 * `*Measure` fields, and a malformed response fails loudly rather than being
 * read as a legacy one.
 *
 * Nonblocking alias (Issue #4126): a worker parked in the synchronous
 * `neat_backprop_train` cannot be stopped by `Worker.terminate()`, so the
 * process never exits. `neat_backprop_train_nonblocking` declares the same C
 * symbol with `nonblocking: true`, giving an awaitable call that
 * {@link nativeBackpropTrainAsync} uses. The synchronous declaration stays for
 * the synchronous `trainDir` entry point.
 *
 * Variational capability v1 lists supported trainer modes. Explicit ordinary
 * requests require that list to include ordinary; omitted requests leave the
 * library's mode selection intact.
 *
 * Output-weights capability (ABI version stays 1): a library that advertises
 * `capabilities.outputWeights` at version 1 accepts the request's
 * `outputWeights` for the costs it lists and echoes it in the response. Any
 * other library is never sent `outputWeights`; the request is refused before
 * the native call instead.
 */

import { join } from "@std/path/join";
import { getLogger } from "@utils/Logger.ts";
import { pathFromModuleUrl } from "@utils/ModuleSiblingPath.ts";
import { retainNativeLibrary } from "./NativeLibraryLease.ts";
import {
  allocNativeCopy,
  allocNativeZeroed,
  freeNative,
} from "./NativeHeap.ts";

/** Matches `NEAT_BACKPROP_ABI_VERSION` / header revision 1. */
export const NEAT_BACKPROP_ABI_VERSION = 1;

/** Matches `NEAT_BACKPROP_OK`. */
export const NEAT_BACKPROP_OK = 0;
/** Matches `NEAT_BACKPROP_ERR_INVALID_ARGUMENT`. */
export const NEAT_BACKPROP_ERR_INVALID_ARGUMENT = 1;
/** Matches `NEAT_BACKPROP_ERR_TRAIN_FAILED`. */
export const NEAT_BACKPROP_ERR_TRAIN_FAILED = 2;
/** Matches `NEAT_BACKPROP_ERR_PANIC`. */
export const NEAT_BACKPROP_ERR_PANIC = 3;

/** `NeatBackpropBuffer` on 64-bit: data*, len, capacity. */
const BACKPROP_BUFFER_BYTES = 24;

/** Symbol table for `Deno.dlopen`. Keep in step with the header. */
export type NativeBackpropSymbols = {
  "neat_backprop_abi_version": {
    parameters: [];
    result: "u32";
    nonblocking: false;
  };
  "neat_backprop_version": {
    parameters: [];
    result: "pointer";
    nonblocking: false;
  };
  /** Optional: absent from libraries built before issue #214. */
  "neat_backprop_capabilities": {
    parameters: [];
    result: "pointer";
    nonblocking: false;
    optional: true;
  };
  "neat_backprop_train": {
    parameters: ["buffer", "usize", "buffer"];
    result: "i32";
    nonblocking: false;
  };
  /** Same C symbol as `neat_backprop_train`, awaitable (Issue #4126). */
  "neat_backprop_train_nonblocking": {
    name: "neat_backprop_train";
    parameters: ["pointer", "usize", "pointer"];
    result: "i32";
    nonblocking: true;
  };
  "neat_backprop_buffer_free": {
    parameters: ["buffer"];
    result: "void";
    nonblocking: false;
  };
};

/** The `Deno.dlopen` declaration of the native trainer symbols. */
const NATIVE_BACKPROP_SYMBOLS: NativeBackpropSymbols = {
  "neat_backprop_abi_version": {
    parameters: [],
    result: "u32",
    nonblocking: false,
  },
  "neat_backprop_version": {
    parameters: [],
    result: "pointer",
    nonblocking: false,
  },
  "neat_backprop_capabilities": {
    parameters: [],
    result: "pointer",
    nonblocking: false,
    optional: true,
  },
  "neat_backprop_train": {
    parameters: ["buffer", "usize", "buffer"],
    result: "i32",
    nonblocking: false,
  },
  "neat_backprop_train_nonblocking": {
    name: "neat_backprop_train",
    parameters: ["pointer", "usize", "pointer"],
    result: "i32",
    nonblocking: true,
  },
  "neat_backprop_buffer_free": {
    parameters: ["buffer"],
    result: "void",
    nonblocking: false,
  },
};

/** The subset of a loaded library this module uses; tests inject doubles. */
export type NativeBackpropHandle = Pick<
  Deno.DynamicLibrary<NativeBackpropSymbols>,
  "symbols" | "close"
>;

/** Inputs for {@link findNativeBackpropLibraryFromOptions} (tests inject these). */
export interface NativeBackpropSearchOptions {
  overridePath?: string;
  homeDir?: string;
  cwd?: string;
  siblingDir?: string;
}

/** Deadline contract advertised by a library that supports `deadlineEpochMs`. */
export interface NativeBackpropDeadlineCapability {
  version: 1;
  requestField: string;
  cliFlag: string;
  unit: string;
  resultFile: string;
}

/**
 * Output-weights contract advertised by a library that takes a weighted MSE
 * (`outputWeights` in the request; NEAT-AI-Backpropagation PR #236).
 */
export interface NativeBackpropOutputWeightsCapability {
  version: 1;
  requestField: "outputWeights";
  cliFlag: "--output-weights";
  /** Costs the library weights per output (MSE and RMSE). */
  costs: readonly string[];
}

/**
 * Costs NEAT-AI asks the Rust trainer to measure its error with (Issue #4241),
 * named as NEAT-AI's built-in costs. A library may advertise more (it still
 * offers GRQ's `CostFX`); NEAT-AI never sends those.
 */
export const NATIVE_TRAIN_COSTS = ["MSE", "MAE", "RMSE"] as const;

/** One of {@link NATIVE_TRAIN_COSTS}. */
export type NativeTrainCost = typeof NATIVE_TRAIN_COSTS[number];

/** True when `name` is a cost the Rust trainer can measure with. */
export function isNativeTrainCost(name: string): name is NativeTrainCost {
  return (NATIVE_TRAIN_COSTS as readonly string[]).includes(name);
}

/**
 * Why the Rust trainer cannot measure with `costName`, or `undefined` when it
 * can. The one wording for that refusal, shared by the per-task check and the
 * run start-up check (Issue #4309).
 */
export function unsupportedTrainCostMessage(
  costName: string,
): string | undefined {
  if (isNativeTrainCost(costName)) return undefined;
  return `cost ${costName} is not supported (the Rust trainer takes ${
    NATIVE_TRAIN_COSTS.join(", ")
  })`;
}

/** Parsed `neat_backprop_capabilities` (or `capabilities` CLI) payload. */
export interface NativeBackpropCapabilities {
  abiVersion: number;
  version: string;
  /** `undefined` when the library advertises no deadline, or an unsupported version. */
  deadline: NativeBackpropDeadlineCapability | undefined;
  /**
   * Cost names the library accepts in the request's `cost` field. Empty when
   * the library advertises no cost capability (or an unsupported version):
   * it then measures MSE only and must not be sent `cost`.
   */
  costs: readonly string[];
  /**
   * `undefined` when the library advertises no output-weights capability, or
   * an unsupported version: it must then never be sent `outputWeights`.
   */
  outputWeights: NativeBackpropOutputWeightsCapability | undefined;
  /**
   * True when the library honours the request's `targetError` (Issue #4241):
   * it stops after the epoch whose best error meets it. A library without
   * this must not be sent `targetError`.
   */
  targetError: boolean;
  /** Modes advertised by variational v1; empty when absent or unsupported. */
  variational: readonly string[];
  /**
   * True when the library leaves a frozen neuron's bias and a frozen
   * synapse's weight bit-identical and keeps their marks (Issue #4240,
   * NEAT-AI-Backpropagation #241). See {@link FROZEN_MIN_VERSION}.
   */
  frozen: boolean;
}

/** JSON request for `neat_backprop_train` (camelCase wire, deny unknown). */
export interface NativeBackpropTrainRequest {
  creatureJson: string;
  trainingData: string;
  outputDir: string;
  epochs: number;
  maxRecords?: number | null;
  seed: number;
  disableRandomSamples: boolean;
  learningRate: number;
  learningRateStrategy: "fixed" | "decay" | "adaptive" | "warmRestart";
  learningRateDecay: number;
  normaliseGradients: boolean;
  maximumBiasAdjustmentScale: number;
  maximumWeightAdjustmentScale: number;
  stepScale: number;
  outputsOnly?: boolean;
  hiddenOnly?: boolean;
  acceptAlways?: boolean;
  maxBacktracks?: number;
  scorer?: string | null;
  traceStore?: string | null;
  /**
   * Absolute deadline: whole milliseconds since the Unix epoch, a non-negative
   * safe integer. It MUST be omitted (not `null`) unless the loaded library
   * advertises the deadline capability; {@link nativeBackpropTrain} refuses it
   * otherwise.
   */
  deadlineEpochMs?: number;
  /**
   * The cost the trainer measures its error with (Issue #4241). Omitted means
   * MSE. It MUST be omitted unless the loaded library advertises this cost in
   * its cost capability; {@link nativeBackpropTrain} refuses it otherwise.
   */
  cost?: NativeTrainCost;
  /**
   * Per-output weights for a weighted MSE / RMSE, one per creature output. It
   * MUST be omitted unless the loaded library advertises the output-weights
   * capability for the request's cost; {@link nativeBackpropTrain} refuses it
   * otherwise.
   */
  outputWeights?: number[];
  /**
   * Stop after the epoch whose best error, measured with `cost`, is at or
   * below this (Issue #4241). A finite number at or above 0. It MUST be
   * omitted unless the loaded library advertises the `targetError`
   * capability; {@link nativeBackpropTrain} refuses it otherwise.
   */
  targetError?: number;
  /** Explicit ordinary trainer; omit to retain native mode selection. */
  variational?: { mode: "ordinary" };
}

/** A measure of MSE over the selection (`baselineMeasure` / `bestMeasure`). */
export type NativeBackpropMeasure =
  | { kind: "full"; mse: number; records: number }
  | { kind: "partial"; mse: number; records: number }
  | { kind: "unmeasured" };

/** Set only when the run timed out (`timeout` in the response). */
export interface NativeBackpropTimeout {
  phase: string;
  completedEpochs: number;
  weightsChanged: boolean;
  deadlineEpochMs: number;
}

/**
 * Successful JSON response from `neat_backprop_train`. The deadline fields are
 * optional here because a legacy engine omits them; the parser guarantees them
 * for a deadline-capable library. `baselineMse` / `bestMse` are a number only
 * when their measure is `full`, and `null` otherwise.
 */
export interface NativeBackpropTrainResponse {
  abiVersion: number;
  version: string;
  bestCreatureJson: string;
  baselineMse: number | null;
  bestMse: number | null;
  acceptedEpochs: number;
  epochs: number;
  bestPath: string;
  journalPath: string;
  bestTracePath?: string | null;
  failedTraceDir?: string | null;
  baselineScore?: unknown;
  bestScore?: unknown;
  timedOut?: boolean;
  timeout?: NativeBackpropTimeout | null;
  completedEpochs?: number;
  baselineMeasure?: NativeBackpropMeasure;
  bestMeasure?: NativeBackpropMeasure;
  /** The cost the trainer measured with; echoed by a cost-capable library. */
  cost?: string;
  /**
   * The output weights the trainer applied; echoed by an output-weights
   * capable library when the request set them.
   */
  outputWeights?: number[];
}

let nativeLib: NativeBackpropHandle | null = null;
let nativeLibPath: string | undefined;
const pendingCalls = new Map<NativeBackpropHandle, number>();
const deferredClose = new Set<NativeBackpropHandle>();
let loadAttempted = false;
let loggedAvailability = false;

/** Capabilities of the currently loaded handle; `null` until first probed. */
let capabilitiesCache: ProbedCapabilities | null = null;

/** What {@link probeCapabilities} keeps per loaded handle. */
type ProbedCapabilities = Omit<
  NativeBackpropCapabilities,
  "abiVersion" | "version"
>;

const MISSING_LIBRARY_MESSAGE =
  "libneat_ai_backpropagation was not found or failed to load";

/** Phases `timeout.phase` may report (contract of issue #214). */
const TIMEOUT_PHASES: readonly string[] = [
  "start",
  "baselineEvaluation",
  "epochStart",
  "accumulation",
  "candidateEvaluation",
  "backtracking",
  "scoring",
];

/** The version-1 deadline contract; any other value is refused. */
const DEADLINE_CONTRACT_V1 = {
  requestField: "deadlineEpochMs",
  cliFlag: "--deadline-epoch-ms",
  unit: "epochMilliseconds",
  resultFile: "result.json",
} as const;

/** The version-1 cost contract (Issue #4241); any other value is refused. */
const COST_CONTRACT_V1 = {
  requestField: "cost",
  cliFlag: "--cost",
} as const;

/** The version-1 output-weights contract; any other value is refused. */
const OUTPUT_WEIGHTS_CONTRACT_V1 = {
  requestField: "outputWeights",
  cliFlag: "--output-weights",
} as const;

/** The version-1 targetError contract (Issue #4241); any other value is refused. */
const TARGET_ERROR_CONTRACT_V1 = {
  requestField: "targetError",
  cliFlag: "--target-error",
} as const;

const CAPABILITIES_SCOPE = "libneat_ai_backpropagation capabilities";
const RESPONSE_SCOPE = "libneat_ai_backpropagation train response";

function readEnvString(key: string): string | undefined {
  try {
    const v = Deno.env.get(key);
    if (v === undefined || v.trim() === "") return undefined;
    return v;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function fieldError(scope: string, field: string, reason: string): Error {
  return new Error(`${scope}: field "${field}" ${reason}`);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Strict parse of the capability JSON (FFI symbol or CLI `capabilities`
 * stdout).
 *
 * @throws when the JSON is malformed or a field has the wrong shape. A
 *         `deadline` entry at version 1 must carry the exact version-1
 *         contract. A `deadline` entry at any other version yields
 *         `deadline: undefined`.
 */
export function parseNativeBackpropCapabilities(
  raw: string,
): NativeBackpropCapabilities {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `${CAPABILITIES_SCOPE}: not valid JSON (${errorText(error)})`,
    );
  }
  if (!isRecord(parsed)) {
    throw new Error(`${CAPABILITIES_SCOPE}: expected a JSON object`);
  }
  const abiVersion = parsed.abiVersion;
  if (!isNonNegativeSafeInteger(abiVersion)) {
    throw fieldError(CAPABILITIES_SCOPE, "abiVersion", "must be an integer");
  }
  const version = parsed.version;
  if (typeof version !== "string") {
    throw fieldError(CAPABILITIES_SCOPE, "version", "must be a string");
  }
  const capabilities = parsed.capabilities;
  if (!isRecord(capabilities)) {
    throw fieldError(CAPABILITIES_SCOPE, "capabilities", "must be an object");
  }
  return {
    abiVersion,
    version,
    deadline: parseDeadlineCapability(capabilities.deadline),
    costs: parseCostCapability(capabilities.cost),
    outputWeights: parseOutputWeightsCapability(capabilities.outputWeights),
    targetError: parseTargetErrorCapability(capabilities.targetError),
    frozen: keepsFrozenValues(version),
    variational: parseVariationalCapability(capabilities.variational),
  };
}

/**
 * First NEAT-AI-Backpropagation crate version that is known to leave frozen
 * values in place (#241). The library advertises no `frozen` capability, so
 * its version decides. Builds just before #241 also report 0.1.62, so 0.1.62
 * is not enough: the first release after it is.
 */
export const FROZEN_MIN_VERSION = "0.1.63";

/**
 * True when `version` (`major.minor.patch`) is at least
 * {@link FROZEN_MIN_VERSION}; false for anything that does not parse.
 */
function keepsFrozenValues(version: string): boolean {
  const parts = (v: string) => v.split(".").map((n) => Number(n));
  const have = parts(version);
  const need = parts(FROZEN_MIN_VERSION);
  if (have.length !== 3 || !have.every(Number.isSafeInteger)) return false;
  for (let i = 0; i < 3; i++) {
    if (have[i] !== need[i]) return have[i] > need[i];
  }
  return true;
}

/**
 * `capabilities.targetError` (Issue #4241): true for the version-1 contract,
 * false when the entry is absent or at another version.
 */
function parseTargetErrorCapability(raw: unknown): boolean {
  if (raw === undefined) return false;
  if (!isRecord(raw)) {
    throw fieldError(
      CAPABILITIES_SCOPE,
      "capabilities.targetError",
      "must be an object when present",
    );
  }
  if (typeof raw.version !== "number") {
    throw fieldError(
      CAPABILITIES_SCOPE,
      "capabilities.targetError.version",
      "must be a number",
    );
  }
  if (raw.version !== 1) return false;
  for (const [field, expected] of Object.entries(TARGET_ERROR_CONTRACT_V1)) {
    if (raw[field] !== expected) {
      throw fieldError(
        CAPABILITIES_SCOPE,
        `capabilities.targetError.${field}`,
        `must be ${JSON.stringify(expected)} for targetError version 1 (got ${
          JSON.stringify(raw[field])
        })`,
      );
    }
  }
  return true;
}

/** `capabilities.deadline`: the version-1 contract, or `undefined`. */
function parseDeadlineCapability(
  deadlineRaw: unknown,
): NativeBackpropDeadlineCapability | undefined {
  if (deadlineRaw === undefined) return undefined;
  if (!isRecord(deadlineRaw)) {
    throw fieldError(
      CAPABILITIES_SCOPE,
      "capabilities.deadline",
      "must be an object when present",
    );
  }
  const contractVersion = deadlineRaw.version;
  if (typeof contractVersion !== "number") {
    throw fieldError(
      CAPABILITIES_SCOPE,
      "capabilities.deadline.version",
      "must be a number",
    );
  }
  if (contractVersion !== 1) return undefined;
  for (const [field, expected] of Object.entries(DEADLINE_CONTRACT_V1)) {
    const actual = deadlineRaw[field];
    if (actual !== expected) {
      throw fieldError(
        CAPABILITIES_SCOPE,
        `capabilities.deadline.${field}`,
        `must be ${JSON.stringify(expected)} for deadline version 1 (got ${
          JSON.stringify(actual)
        })`,
      );
    }
  }
  return { version: 1, ...DEADLINE_CONTRACT_V1 };
}

/**
 * Reads a versioned capability entry `capabilities.<name>`: the entry when it
 * is at version 1 and carries `contract` exactly, `undefined` when it is
 * absent or at another version.
 *
 * @throws when the entry is malformed or its version-1 contract differs.
 */
function readVersionOneEntry(
  raw: unknown,
  name: string,
  contract: Readonly<Record<string, string>>,
): Record<string, unknown> | undefined {
  const scope = `capabilities.${name}`;
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    throw fieldError(
      CAPABILITIES_SCOPE,
      scope,
      "must be an object when present",
    );
  }
  if (typeof raw.version !== "number") {
    throw fieldError(
      CAPABILITIES_SCOPE,
      `${scope}.version`,
      "must be a number",
    );
  }
  if (raw.version !== 1) return undefined;
  for (const [field, expected] of Object.entries(contract)) {
    if (raw[field] !== expected) {
      throw fieldError(
        CAPABILITIES_SCOPE,
        `${scope}.${field}`,
        `must be ${JSON.stringify(expected)} for ${name} version 1 (got ${
          JSON.stringify(raw[field])
        })`,
      );
    }
  }
  return raw;
}

/** `entry[field]` as an array of cost names; throws naming the field. */
function readCostNames(
  entry: Record<string, unknown>,
  name: string,
  field: string,
): readonly string[] {
  const values = entry[field];
  if (
    !Array.isArray(values) || !values.every((v) => typeof v === "string")
  ) {
    throw fieldError(
      CAPABILITIES_SCOPE,
      `capabilities.${name}.${field}`,
      "must be an array of cost names",
    );
  }
  return values;
}

/**
 * `capabilities.cost` (Issue #4241): the cost names a version-1 contract
 * lists, or none when the entry is absent or at another version.
 */
function parseCostCapability(costRaw: unknown): readonly string[] {
  const entry = readVersionOneEntry(costRaw, "cost", COST_CONTRACT_V1);
  return entry === undefined ? [] : readCostNames(entry, "cost", "values");
}

/**
 * `capabilities.outputWeights`: the version-1 contract with the costs it may
 * be combined with, or `undefined` when the entry is absent or at another
 * version.
 */
function parseOutputWeightsCapability(
  raw: unknown,
): NativeBackpropOutputWeightsCapability | undefined {
  const entry = readVersionOneEntry(
    raw,
    "outputWeights",
    OUTPUT_WEIGHTS_CONTRACT_V1,
  );
  if (entry === undefined) return undefined;
  return {
    version: 1,
    ...OUTPUT_WEIGHTS_CONTRACT_V1,
    costs: readCostNames(entry, "outputWeights", "costs"),
  };
}

/** Modes offered by the version-1 variational contract. */
function parseVariationalCapability(raw: unknown): readonly string[] {
  const entry = readVersionOneEntry(raw, "variational", {
    requestField: "variational",
    cliFlag: "--variational-mode",
    resultFile: "variational-run.json",
  });
  if (entry === undefined) return [];
  if (
    !Array.isArray(entry.modes) ||
    !entry.modes.every((mode) => typeof mode === "string")
  ) {
    throw fieldError(
      CAPABILITIES_SCOPE,
      "capabilities.variational.modes",
      "must be an array of mode names",
    );
  }
  return entry.modes;
}

/** Modes supported by the loaded library's variational v1 capability. */
export function nativeBackpropVariationalCapability(): readonly string[] {
  return probeCapabilities().variational;
}

function parseMeasure(
  value: unknown,
  field: string,
): NativeBackpropMeasure {
  if (!isRecord(value)) {
    throw fieldError(RESPONSE_SCOPE, field, "must be an object");
  }
  const kind = value.kind;
  if (kind === "unmeasured") return { kind: "unmeasured" };
  if (kind !== "full" && kind !== "partial") {
    throw fieldError(
      RESPONSE_SCOPE,
      `${field}.kind`,
      `must be "full", "partial" or "unmeasured" (got ${JSON.stringify(kind)})`,
    );
  }
  const mse = value.mse;
  if (typeof mse !== "number" || !Number.isFinite(mse)) {
    throw fieldError(RESPONSE_SCOPE, `${field}.mse`, "must be a finite number");
  }
  const records = value.records;
  if (!isNonNegativeSafeInteger(records)) {
    throw fieldError(
      RESPONSE_SCOPE,
      `${field}.records`,
      "must be a non-negative integer",
    );
  }
  return { kind, mse, records };
}

/**
 * `baselineMse` / `bestMse` is a number only when its measure is `full` (and
 * equal to that measure's `mse`), and `null` for `partial` or `unmeasured`.
 */
function checkMse(
  parsed: Record<string, unknown>,
  field: "baselineMse" | "bestMse",
  measureField: "baselineMeasure" | "bestMeasure",
  measure: NativeBackpropMeasure,
): void {
  const value = parsed[field];
  if (measure.kind === "full") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw fieldError(
        RESPONSE_SCOPE,
        field,
        `must be a finite number when ${measureField} is full`,
      );
    }
    if (value !== measure.mse) {
      throw fieldError(
        RESPONSE_SCOPE,
        field,
        `must equal ${measureField}.mse (${measure.mse})`,
      );
    }
    return;
  }
  if (value !== null) {
    throw fieldError(
      RESPONSE_SCOPE,
      field,
      `must be null unless ${measureField} is full (its kind is ${measure.kind})`,
    );
  }
}

/**
 * Parse a `neat_backprop_train` response.
 *
 * With `deadlineCapable` the deadline fields are required and validated. The
 * legacy shape is then rejected at its first missing field. Without it, only
 * the legacy numeric `baselineMse` / `bestMse` are required.
 *
 * @throws when a required field is missing or has the wrong shape. The message
 *         names the offending field.
 */
export function parseNativeBackpropTrainResponse(
  payload: string,
  deadlineCapable: boolean,
): NativeBackpropTrainResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch (error) {
    throw new Error(`${RESPONSE_SCOPE}: not valid JSON (${errorText(error)})`);
  }
  if (!isRecord(parsed)) {
    throw new Error(`${RESPONSE_SCOPE}: expected a JSON object`);
  }
  if (typeof parsed.bestCreatureJson !== "string") {
    throw fieldError(RESPONSE_SCOPE, "bestCreatureJson", "must be a string");
  }

  if (!deadlineCapable) {
    for (const field of ["baselineMse", "bestMse"] as const) {
      if (typeof parsed[field] !== "number") {
        throw fieldError(
          RESPONSE_SCOPE,
          field,
          "must be a number from a legacy engine",
        );
      }
    }
    return parsed as unknown as NativeBackpropTrainResponse;
  }

  if (typeof parsed.timedOut !== "boolean") {
    throw fieldError(RESPONSE_SCOPE, "timedOut", "must be a boolean");
  }
  const timeout = parsed.timeout;
  if (parsed.timedOut) {
    if (!isRecord(timeout)) {
      throw fieldError(
        RESPONSE_SCOPE,
        "timeout",
        "must be an object when timedOut is true",
      );
    }
    const phase = timeout.phase;
    if (typeof phase !== "string" || !TIMEOUT_PHASES.includes(phase)) {
      throw fieldError(
        RESPONSE_SCOPE,
        "timeout.phase",
        `must be one of ${TIMEOUT_PHASES.join(", ")}`,
      );
    }
    if (!isNonNegativeSafeInteger(timeout.completedEpochs)) {
      throw fieldError(
        RESPONSE_SCOPE,
        "timeout.completedEpochs",
        "must be a non-negative integer",
      );
    }
    if (typeof timeout.weightsChanged !== "boolean") {
      throw fieldError(
        RESPONSE_SCOPE,
        "timeout.weightsChanged",
        "must be a boolean",
      );
    }
    if (!isNonNegativeSafeInteger(timeout.deadlineEpochMs)) {
      throw fieldError(
        RESPONSE_SCOPE,
        "timeout.deadlineEpochMs",
        "must be a non-negative integer",
      );
    }
  } else if (timeout !== null) {
    throw fieldError(
      RESPONSE_SCOPE,
      "timeout",
      "must be null when timedOut is false",
    );
  }

  if (!isNonNegativeSafeInteger(parsed.completedEpochs)) {
    throw fieldError(
      RESPONSE_SCOPE,
      "completedEpochs",
      "must be a non-negative integer",
    );
  }
  const baselineMeasure = parseMeasure(
    parsed.baselineMeasure,
    "baselineMeasure",
  );
  const bestMeasure = parseMeasure(parsed.bestMeasure, "bestMeasure");
  checkMse(parsed, "baselineMse", "baselineMeasure", baselineMeasure);
  checkMse(parsed, "bestMse", "bestMeasure", bestMeasure);

  return parsed as unknown as NativeBackpropTrainResponse;
}

/**
 * Platform-specific `libneat_ai_backpropagation` file name.
 */
export function nativeBackpropLibFileName(): string {
  switch (Deno.build.os) {
    case "windows":
      return "neat_ai_backpropagation.dll";
    case "darwin":
      return "libneat_ai_backpropagation.dylib";
    default:
      return "libneat_ai_backpropagation.so";
  }
}

function resolveLibraryCandidate(
  candidate: string,
  libName: string,
): string | null {
  try {
    const stat = Deno.statSync(candidate);
    if (stat.isFile) return candidate;
    if (stat.isDirectory) {
      const nestedPath = join(candidate, libName);
      if (Deno.statSync(nestedPath).isFile) return nestedPath;
    }
  } catch {
    // Candidate path is not viable.
  }
  return null;
}

/** Sibling-crate release dir beside a local checkout; null under JSR HTTPS. */
function siblingReleaseDir(): string | null {
  return pathFromModuleUrl(
    "../../../../NEAT-AI-Backpropagation/target/release",
  );
}

/**
 * The locations {@link findNativeBackpropLibraryFromOptions} searches, in
 * order (Issue #4262). The one owner of the search order, so an error naming
 * "where we looked" cannot drift from where the search looked.
 */
export function nativeBackpropSearchPaths(
  options: NativeBackpropSearchOptions,
): string[] {
  const paths: string[] = [];
  const overridePath = options.overridePath?.trim();
  if (overridePath) paths.push(overridePath);
  if (options.homeDir) paths.push(join(options.homeDir, ".cargo", "lib"));
  const cwd = options.cwd ?? Deno.cwd();
  paths.push(join(cwd, "target", "release"));
  const sibling = options.siblingDir ?? siblingReleaseDir();
  if (sibling) paths.push(sibling);
  paths.push(join(cwd, "..", "NEAT-AI-Backpropagation", "target", "release"));
  return paths;
}

/**
 * Resolve `libneat_ai_backpropagation` from explicit search inputs.
 */
export function findNativeBackpropLibraryFromOptions(
  options: NativeBackpropSearchOptions,
): string | null {
  const libName = nativeBackpropLibFileName();
  for (const candidate of nativeBackpropSearchPaths(options)) {
    const resolved = resolveLibraryCandidate(candidate, libName);
    if (resolved) return resolved;
  }
  return null;
}

/** The search inputs production uses: environment plus well-known locations. */
export function defaultNativeBackpropSearchOptions(): NativeBackpropSearchOptions {
  let homeDir: string | undefined;
  try {
    homeDir = Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE") ?? undefined;
  } catch {
    homeDir = undefined;
  }
  return {
    overridePath: readEnvString("NEAT_AI_BACKPROP_LIB_PATH"),
    homeDir,
  };
}

/**
 * Resolve `libneat_ai_backpropagation` from the environment and well-known
 * locations.
 */
export function findNativeBackpropLibrary(): string | null {
  return findNativeBackpropLibraryFromOptions(
    defaultNativeBackpropSearchOptions(),
  );
}

/** Outcome of {@link checkNativeBackpropLoadable}. */
export type NativeBackpropLoadCheck =
  | { loadable: true; path: string }
  | {
    loadable: false;
    searched: readonly string[];
    /** Set when a file was found but could not be used. */
    path?: string;
    cause: string;
  };

/**
 * Pre-flight check (Issue #4262): can the library be found, opened and does it
 * report the ABI this module speaks? Uses a local handle that is always
 * closed, and never touches the module's loaded-library state.
 */
export function checkNativeBackpropLoadable(
  options: NativeBackpropSearchOptions = defaultNativeBackpropSearchOptions(),
): NativeBackpropLoadCheck {
  const searched = nativeBackpropSearchPaths(options);
  const path = findNativeBackpropLibraryFromOptions(options);
  if (path === null) return { loadable: false, searched, cause: "not found" };

  let lib: Deno.DynamicLibrary<NativeBackpropSymbols>;
  try {
    lib = Deno.dlopen(path, NATIVE_BACKPROP_SYMBOLS);
  } catch (error) {
    return { loadable: false, path, searched, cause: errorText(error) };
  }
  try {
    const abi = lib.symbols["neat_backprop_abi_version"]();
    if (abi !== NEAT_BACKPROP_ABI_VERSION) {
      return {
        loadable: false,
        path,
        searched,
        cause: `reports ABI ${abi}; expected ${NEAT_BACKPROP_ABI_VERSION}`,
      };
    }
    return { loadable: true, path };
  } catch (error) {
    return { loadable: false, path, searched, cause: errorText(error) };
  } finally {
    lib.close();
  }
}

function loadNativeBackpropLibrary(): boolean {
  if (nativeLib !== null) return true;
  if (loadAttempted) return false;
  loadAttempted = true;

  const libPath = findNativeBackpropLibrary();
  if (!libPath) return false;

  try {
    nativeLib = Deno.dlopen(libPath, NATIVE_BACKPROP_SYMBOLS);
    nativeLibPath = libPath;
    const abi = nativeLib.symbols["neat_backprop_abi_version"]();
    if (abi !== NEAT_BACKPROP_ABI_VERSION) {
      nativeLib.close();
      nativeLib = null;
      getLogger().warn(
        `[NEAT-AI] libneat_ai_backpropagation at ${libPath} reports ABI ` +
          `${abi}; expected ${NEAT_BACKPROP_ABI_VERSION}.`,
      );
      return false;
    }
    if (!loggedAvailability) {
      loggedAvailability = true;
      getLogger().info(
        `[NEAT-AI] trainDir FFI libneat_ai_backpropagation loaded from ${libPath}`,
      );
    }
    return true;
  } catch (error) {
    nativeLib = null;
    getLogger().warn(
      `[NEAT-AI] Failed to load libneat_ai_backpropagation at ${libPath}.`,
      error,
    );
    return false;
  }
}

/**
 * Stop using this handle for new calls; pending asynchronous calls close it
 * after their response buffers have been released. Tests should call this in
 * `finally` so `--trace-leaks` stays happy.
 */
export function closeNativeBackpropLibrary(): void {
  if (nativeLib !== null) {
    if (pendingCalls.has(nativeLib)) deferredClose.add(nativeLib);
    else nativeLib.close();
    nativeLib = null;
  }
  nativeLibPath = undefined;
  loadAttempted = false;
  loggedAvailability = false;
  capabilitiesCache = null;
}

/**
 * Test seam: adopt a double as the loaded library, through the same ABI check
 * as a real `dlopen`. Closes any library already loaded. Undo with
 * {@link closeNativeBackpropLibrary}.
 *
 * @returns `false` when the double reports an ABI other than
 *          {@link NEAT_BACKPROP_ABI_VERSION}; the double is then closed.
 */
export function __installNativeBackpropLibraryForTests(
  lib: NativeBackpropHandle,
): boolean {
  closeNativeBackpropLibrary();
  loadAttempted = true;
  const abi = lib.symbols["neat_backprop_abi_version"]();
  if (abi !== NEAT_BACKPROP_ABI_VERSION) {
    lib.close();
    return false;
  }
  nativeLib = lib;
  return true;
}

/**
 * True when the native library is loaded (or can be loaded) in this isolate.
 */
export function isNativeBackpropAvailable(): boolean {
  return loadNativeBackpropLibrary();
}

/**
 * Deadline capability of the loaded library.
 *
 * @returns `undefined` for a legacy library (no `neat_backprop_capabilities`
 *          symbol) or one advertising an unsupported version.
 * @throws when the symbol exists but returns malformed JSON, or when no
 *         library can be loaded. Cached per loaded handle.
 */
export function nativeBackpropDeadlineCapability():
  | NativeBackpropDeadlineCapability
  | undefined {
  return probeCapabilities().deadline;
}

/**
 * Cost names the loaded library accepts in the request's `cost` field
 * (Issue #4241). Empty for a library that advertises no cost capability.
 *
 * @throws as {@link nativeBackpropDeadlineCapability}.
 */
export function nativeBackpropCostCapability(): readonly string[] {
  return probeCapabilities().costs;
}

/**
 * The output-weights contract the loaded library advertises, or `undefined`
 * when it has none (it must then never be sent `outputWeights`).
 *
 * @throws as {@link nativeBackpropDeadlineCapability}.
 */
export function nativeBackpropOutputWeightsCapability():
  | NativeBackpropOutputWeightsCapability
  | undefined {
  return probeCapabilities().outputWeights;
}

/**
 * True when the loaded library honours `targetError` (Issue #4241).
 *
 * @throws as {@link nativeBackpropDeadlineCapability}.
 */
export function nativeBackpropTargetErrorCapability(): boolean {
  return probeCapabilities().targetError;
}

/**
 * True when the loaded library keeps frozen biases and weights in place
 * (Issue #4240). A library without it must not train a frozen creature.
 *
 * @throws as {@link nativeBackpropDeadlineCapability}.
 */
export function nativeBackpropFrozenCapability(): boolean {
  return probeCapabilities().frozen;
}

/** Probe `neat_backprop_capabilities` once per loaded handle. */
function probeCapabilities(): ProbedCapabilities {
  if (!loadNativeBackpropLibrary() || nativeLib === null) {
    throw new Error(MISSING_LIBRARY_MESSAGE);
  }
  if (capabilitiesCache !== null) return capabilitiesCache;
  const probe = nativeLib.symbols["neat_backprop_capabilities"];
  let parsed: ProbedCapabilities = {
    deadline: undefined,
    costs: [],
    outputWeights: undefined,
    targetError: false,
    variational: [],
    frozen: false,
  };
  if (probe !== null) {
    const ptr = probe();
    if (ptr === null) {
      throw new Error(
        "libneat_ai_backpropagation: neat_backprop_capabilities returned a NULL pointer",
      );
    }
    const raw = new Deno.UnsafePointerView(ptr).getCString();
    const { deadline, costs, outputWeights, targetError, frozen, variational } =
      parseNativeBackpropCapabilities(raw);
    parsed = {
      deadline,
      costs,
      outputWeights,
      targetError,
      frozen,
      variational,
    };
  }
  capabilitiesCache = parsed;
  return parsed;
}

/**
 * Crate version from `neat_backprop_version`, or `undefined` when unavailable.
 */
export function getNativeBackpropVersion(): string | undefined {
  if (!loadNativeBackpropLibrary() || nativeLib === null) return undefined;
  try {
    const ptr = nativeLib.symbols["neat_backprop_version"]();
    if (ptr === null) return undefined;
    return new Deno.UnsafePointerView(ptr).getCString();
  } catch (error) {
    getLogger().warn("[NEAT-AI] neat_backprop_version probe failed:", error);
    return undefined;
  }
}

function readOwnedUtf8(structBytes: Uint8Array): string {
  const view = new DataView(
    structBytes.buffer,
    structBytes.byteOffset,
    structBytes.byteLength,
  );
  const dataAddr = view.getBigUint64(0, true);
  const len = Number(view.getBigUint64(8, true));
  if (dataAddr === 0n || len <= 0) return "";
  const ptr = Deno.UnsafePointer.create(dataAddr);
  if (ptr === null) return "";
  const out = new Uint8Array(len);
  new Deno.UnsafePointerView(ptr).copyInto(out);
  return new TextDecoder().decode(out);
}

/**
 * Shared pre-call checks: library loaded and `deadlineEpochMs` acceptable.
 * Returns the handle and whether it is deadline-capable.
 */
function prepareTrain(
  request: NativeBackpropTrainRequest,
): {
  lib: NativeBackpropHandle;
  deadlineCapable: boolean;
  libraryPath?: string;
} {
  if (!loadNativeBackpropLibrary() || nativeLib === null) {
    throw new Error(MISSING_LIBRARY_MESSAGE);
  }
  const lib = nativeLib;
  const deadlineCapable = nativeBackpropDeadlineCapability() !== undefined;

  if (request.deadlineEpochMs !== undefined) {
    if (!isNonNegativeSafeInteger(request.deadlineEpochMs)) {
      throw new Error(
        `deadlineEpochMs must be a non-negative safe integer (whole ms since the Unix epoch); got ${
          String(request.deadlineEpochMs)
        }`,
      );
    }
    if (!deadlineCapable) {
      throw new Error(
        "request sets deadlineEpochMs but the loaded libneat_ai_backpropagation has no deadline capability " +
          "(neat_backprop_capabilities is absent or advertises an unsupported version); " +
          "the per-task deadline is not enforced natively and deadlineEpochMs must not be sent to a legacy library",
      );
    }
  }
  if (
    request.cost !== undefined &&
    !nativeBackpropCostCapability().includes(request.cost)
  ) {
    throw new Error(
      `request sets cost ${request.cost} but the loaded libneat_ai_backpropagation does not advertise it ` +
        `(advertised costs: ${
          JSON.stringify(nativeBackpropCostCapability())
        }); update NEAT-AI-Backpropagation to a release with the cost capability (NEAT-AI #4241)`,
    );
  }
  if (request.outputWeights !== undefined) {
    const capability = nativeBackpropOutputWeightsCapability();
    const cost = request.cost ?? "MSE";
    if (capability === undefined || !capability.costs.includes(cost)) {
      const advertised = JSON.stringify(capability?.costs ?? []);
      throw new Error(
        `request sets outputWeights with cost ${cost} but the loaded libneat_ai_backpropagation does not advertise ` +
          `output weights for that cost (advertised: ${advertised}); ` +
          "update NEAT-AI-Backpropagation to a release with the outputWeights capability",
      );
    }
  }
  if (request.variational !== undefined) {
    if (
      !isRecord(request.variational) ||
      request.variational.mode !== "ordinary" ||
      Object.keys(request.variational).some((key) => key !== "mode")
    ) {
      throw new Error('variational must be { mode: "ordinary" }');
    }
    if (!nativeBackpropVariationalCapability().includes("ordinary")) {
      throw new Error(
        "ordinary trainer requires the variational capability; update NEAT-AI-Backpropagation",
      );
    }
  }
  assertTargetErrorAcceptable(request.targetError);
  return { lib, deadlineCapable, libraryPath: nativeLibPath };
}

/**
 * `targetError` goes only to a library that advertises it, and only as a
 * finite number at or above 0 (Issue #4241).
 */
function assertTargetErrorAcceptable(targetError: number | undefined): void {
  if (targetError === undefined) return;
  if (!Number.isFinite(targetError) || targetError < 0) {
    throw new Error(
      `targetError must be a finite number at or above 0; got ${
        String(targetError)
      }`,
    );
  }
  if (!nativeBackpropTargetErrorCapability()) {
    throw new Error(
      "request sets targetError but the loaded libneat_ai_backpropagation has no targetError capability; " +
        "it rejects unknown request fields, so targetError must not be sent to it (NEAT-AI #4241)",
    );
  }
}

/**
 * A library sent a `cost` or `outputWeights` must echo each in the response;
 * anything else means it measured another way, which the result would then
 * misreport.
 */
function assertRequestEchoed(
  request: NativeBackpropTrainRequest,
  response: NativeBackpropTrainResponse,
): NativeBackpropTrainResponse {
  if (request.cost !== undefined && response.cost !== request.cost) {
    throw new Error(
      `${RESPONSE_SCOPE}: "cost" must echo the requested ${request.cost} (got ${
        JSON.stringify(response.cost)
      })`,
    );
  }
  const weights = request.outputWeights;
  if (weights !== undefined && !sameNumbers(weights, response.outputWeights)) {
    const requested = JSON.stringify(weights);
    const echoed = JSON.stringify(response.outputWeights);
    throw new Error(
      `${RESPONSE_SCOPE}: "outputWeights" must echo the requested ${requested} (got ${echoed})`,
    );
  }
  return response;
}

/** Whether `actual` is an array holding exactly `expected`, in order. */
function sameNumbers(expected: readonly number[], actual: unknown): boolean {
  return Array.isArray(actual) && actual.length === expected.length &&
    expected.every((value, index) => actual[index] === value);
}

/** Shared response handling: read the owned payload, check status, parse. */
function readTrainResponse(
  status: number,
  outStruct: Uint8Array,
  deadlineCapable: boolean,
): NativeBackpropTrainResponse {
  const payload = readOwnedUtf8(outStruct);
  if (status !== NEAT_BACKPROP_OK) {
    throw new Error(
      `neat_backprop_train failed (status ${status}): ${payload || "(empty)"}`,
    );
  }
  return parseNativeBackpropTrainResponse(payload, deadlineCapable);
}

function freeOwnedBuffer(lib: NativeBackpropHandle, outStruct: Uint8Array) {
  try {
    lib.symbols["neat_backprop_buffer_free"](outStruct);
  } catch (error) {
    getLogger().error(
      "Failed to release native training response buffer",
      error,
    );
  }
}

/**
 * Run one `trainDir` via the C ABI.
 *
 * `request.deadlineEpochMs` is forwarded only to a deadline-capable library.
 * For any other library it is refused before the native call.
 *
 * @throws when the library is missing, the request is invalid, the library
 *         lacks the deadline capability but a deadline was set, the ABI rejects
 *         the request, the trainer fails, or the response is malformed for the
 *         library's contract. Callers must not fall back to WASM for a claimed
 *         native request.
 */
export function nativeBackpropTrain(
  request: NativeBackpropTrainRequest,
): NativeBackpropTrainResponse {
  const { lib, deadlineCapable } = prepareTrain(request);

  const requestBytes = new TextEncoder().encode(JSON.stringify(request));
  const outStruct = new Uint8Array(BACKPROP_BUFFER_BYTES);
  try {
    const status = lib.symbols["neat_backprop_train"](
      requestBytes,
      BigInt(requestBytes.byteLength),
      outStruct,
    );
    return assertRequestEchoed(
      request,
      readTrainResponse(status, outStruct, deadlineCapable),
    );
  } finally {
    freeOwnedBuffer(lib, outStruct);
  }
}

/**
 * Awaitable variant of {@link nativeBackpropTrain} (Issue #4126).
 *
 * The native call runs on its own thread, so a worker awaiting it can be
 * terminated and the process can exit. Validation, errors and response
 * handling are identical to the synchronous function.
 *
 * C-heap buffers and an OS loader reference outlive worker termination. On
 * normal completion they are released; termination abandons them until process
 * exit because JavaScript cleanup cannot run in the terminated isolate.
 *
 * @throws as {@link nativeBackpropTrain}, or if native resources cannot be retained.
 */
export async function nativeBackpropTrainAsync(
  request: NativeBackpropTrainRequest,
): Promise<NativeBackpropTrainResponse> {
  const { lib, deadlineCapable, libraryPath } = prepareTrain(request);
  const trainAsync = lib.symbols["neat_backprop_train_nonblocking"];

  const requestBytes = new TextEncoder().encode(JSON.stringify(request));
  // Test doubles have no loaded code to retain. Real handles carry their path.
  const releaseLibrary = libraryPath === undefined
    ? undefined
    : retainNativeLibrary(libraryPath);
  let reqPtr: Deno.PointerObject | undefined;
  let outPtr: Deno.PointerObject | undefined;
  pendingCalls.set(lib, (pendingCalls.get(lib) ?? 0) + 1);
  try {
    reqPtr = allocNativeCopy(requestBytes);
    outPtr = allocNativeZeroed(BACKPROP_BUFFER_BYTES);
    const status = await trainAsync(
      reqPtr,
      BigInt(requestBytes.byteLength),
      outPtr,
    );
    const local = new Uint8Array(BACKPROP_BUFFER_BYTES);
    new Deno.UnsafePointerView(outPtr).copyInto(local);
    try {
      return assertRequestEchoed(
        request,
        readTrainResponse(status, local, deadlineCapable),
      );
    } finally {
      freeOwnedBuffer(lib, local);
    }
  } finally {
    if (reqPtr !== undefined) freeNative(reqPtr);
    if (outPtr !== undefined) freeNative(outPtr);
    const remaining = (pendingCalls.get(lib) ?? 1) - 1;
    if (remaining > 0) pendingCalls.set(lib, remaining);
    else {
      pendingCalls.delete(lib);
      if (deferredClose.delete(lib)) lib.close();
    }
    releaseLibrary?.();
  }
}

globalThis.addEventListener("unload", () => {
  closeNativeBackpropLibrary();
});
