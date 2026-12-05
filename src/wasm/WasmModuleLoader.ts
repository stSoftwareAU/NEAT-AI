/**
 * WASM Module Loader
 *
 * Issue #1405 - Extracted from WasmActivation.ts as part of facade refactoring.
 *
 * Handles loading, initialisation, and access to the underlying WASM module.
 * Manages function pointer state and provides getters for all WASM-exported
 * functions. This module is an internal implementation detail; callers use
 * the higher-level wrappers in WasmStandaloneFunctions.ts and
 * WasmCreatureActivation.
 */

import { getLogger } from "@utils/Logger.ts";
import type { WasmCompiledNetworkConstructor } from "@wasm/WasmCompiledNetwork.ts";
import { loadWasmBundleBytesWithDiagnostics } from "@wasm/WasmBundleCache.ts";
import {
  recordWasmActivationInitDiagnostics,
  type WasmBundleLoadDiagnostics,
} from "@wasm/WasmInitDiagnostics.ts";
import { EXPECTED_WASM_MEMORY_MODEL } from "@wasm/WasmBundleSha256.ts";
import { assertWasmMemoryModel } from "@wasm/WasmMemoryModel.ts";

// deno-lint-ignore no-explicit-any
type WasmModule = any;

// ---------------------------------------------------------------------------
// Module-level state
// ---------------------------------------------------------------------------

let wasmModule: WasmModule | null = null;
let compiledNetworkClass: WasmCompiledNetworkConstructor | null = null;
let initPromise: Promise<boolean> | null = null;

/**
 * Issue #3230: The real, underlying reason the WASM bundle failed to load.
 *
 * Auto-init (`WasmAutoInit.ts`) and `initWasmActivation` deliberately swallow
 * the load failure and return `false` so a missing bundle does not crash at
 * import time. Without capturing *why* it failed, downstream consumers of
 * WASM-only operations (e.g. `WasmTopologyOps.validateTopology`) can only
 * report a generic "could not be loaded" message — useless to a JSR consumer
 * who cannot "run ./build.sh". We record the last load error here so those
 * consumers can fail loud with the actual cause (Issue #3234).
 */
let lastLoadError: Error | null = null;

/** Normalise an unknown thrown value into an `Error`. */
function toError(value: unknown): Error {
  if (value instanceof Error) {
    return value;
  }
  return new Error(String(value));
}

/**
 * Issue #3743: refuse to run a bundle whose linear memory is not the pinned
 * address size.
 *
 * NEAT-AI-core dual-ships a wasm32 and a wasm64 (Memory64) activation bundle;
 * they export the same surface and both pass every test, so a wasm32 copy
 * loaded under a wasm64 pin is invisible until the 4 GiB linear-memory wall.
 * Throwing here routes through the same failure path as a missing bundle: the
 * load error is recorded and every WASM-only operation fails loud, rather than
 * silently falling back to the capped module.
 *
 * @param bytes The instantiated bundle when the caller already has them (the
 *   remote/JSR path), or `null` on the local path where wasm-bindgen read the
 *   file itself and they must be read back to be inspected.
 */
async function assertBundleMemoryModel(
  wasmUrl: URL,
  bytes: Uint8Array | null,
): Promise<void> {
  const inspected = bytes ?? await Deno.readFile(wasmUrl);
  assertWasmMemoryModel(inspected, EXPECTED_WASM_MEMORY_MODEL, wasmUrl.href);
}

// Standalone function pointers
let squashFn: ((squashType: number, value: number) => number) | null = null;
let derivativeFn: ((squashType: number, value: number) => number) | null = null;
let unsquashFn:
  | ((squashType: number, activation: number, hint: number) => number)
  | null = null;
let safeZoneAdjustmentFn:
  | ((
    squashType: number,
    rawInput: number,
    error: number,
    weight: number,
  ) => number)
  | null = null;
let safeZoneAdjustmentBatchFn:
  | ((
    squashTypes: Uint8Array,
    rawInputs: Float32Array,
    error: number,
    weights: Float32Array,
  ) => Float32Array)
  | null = null;
let calculateErrorFn:
  | ((
    squashType: number,
    currentActivation: number,
    targetActivation: number,
    currentValue: number,
  ) => number)
  | null = null;
let mseSumBatchPackedFn:
  | ((
    network: unknown,
    records: Float32Array,
    inputSize: number,
    numOutputs: number,
    forwardOnly: boolean,
  ) => number)
  | null = null;
let maeSumBatchPackedFn:
  | ((
    network: unknown,
    records: Float32Array,
    inputSize: number,
    numOutputs: number,
    forwardOnly: boolean,
  ) => number)
  | null = null;
let crossEntropySumBatchPackedFn:
  | ((
    network: unknown,
    records: Float32Array,
    inputSize: number,
    numOutputs: number,
    forwardOnly: boolean,
  ) => number)
  | null = null;
let mapeSumBatchPackedFn:
  | ((
    network: unknown,
    records: Float32Array,
    inputSize: number,
    numOutputs: number,
    forwardOnly: boolean,
  ) => number)
  | null = null;
let msleSumBatchPackedFn:
  | ((
    network: unknown,
    records: Float32Array,
    inputSize: number,
    numOutputs: number,
    forwardOnly: boolean,
  ) => number)
  | null = null;
let hingeSumBatchPackedFn:
  | ((
    network: unknown,
    records: Float32Array,
    inputSize: number,
    numOutputs: number,
    forwardOnly: boolean,
  ) => number)
  | null = null;
let fusedErrorDistributionFn:
  | ((
    neuronSquashType: number,
    neuronActivation: number,
    neuronTargetActivation: number,
    neuronHintValue: number,
    upstreamSquashTypes: Uint8Array,
    upstreamHintValues: Float32Array,
    upstreamActivations: Float32Array,
    synapseWeights: Float32Array,
  ) => Float32Array)
  | null = null;
let getRangeFn: ((squashType: number) => Float32Array) | null = null;
let validateRangeFn:
  | ((squashType: number, activation: number) => boolean)
  | null = null;
let limitRangeFn: ((squashType: number, value: number) => number) | null = null;
let versionFn: (() => string) | null = null;

// Issue #1954 - Topological backpropagation loop
let propagateTopologicalFn:
  | ((data: Uint8Array) => Float64Array)
  | null = null;

// Issue #1959 - Selective WASM residency for read-heavy topology operations
let validateTopologyFn:
  | ((fromIndices: Uint32Array, toIndices: Uint32Array) => Int32Array)
  | null = null;
let validateTopologyTypedFn:
  | ((
    fromIndices: Uint32Array,
    toIndices: Uint32Array,
    synapseTypes: Uint8Array,
  ) => Int32Array)
  | null = null;
let scanAvailableConnectionsFn:
  | ((
    fromIndices: Uint32Array,
    toIndices: Uint32Array,
    isConstant: Uint8Array,
    numNeurons: number,
    numInputs: number,
  ) => Uint32Array)
  | null = null;
let computeReverseTopologicalOrderFn:
  | ((
    fromIndices: Uint32Array,
    toIndices: Uint32Array,
    numNeurons: number,
    numInputs: number,
  ) => Uint32Array)
  | null = null;

// Issue #1961 - Structural integrity validation and cycle detection
let validateStructuralIntegrityFn:
  | ((
    fromIndices: Uint32Array,
    toIndices: Uint32Array,
    isConstant: Uint8Array,
    squashTypes: Uint8Array,
    biases: Float64Array,
    numInputs: number,
    numOutputs: number,
    synapseTypes: Uint8Array,
  ) => Int32Array)
  | null = null;
let detectCyclesFn:
  | ((
    fromIndices: Uint32Array,
    toIndices: Uint32Array,
    numNeurons: number,
    numInputs: number,
  ) => number)
  | null = null;

// Issue #3803 - whole-creature validation (JSON request in, JSON response out)
let creatureValidateFn: ((request: string) => string) | null = null;

// Issue #3832 - the same validation over the packed buffer, for the hot path.
// The JSON shape stays: it is how a failure comes back (see
// `WasmCreatureValidate.coreValidateCreaturePacked`).
let creatureValidatePackedFn:
  | ((request: Uint8Array, memetic: string) => string)
  | null = null;

// Issue #3975 - hidden-neuron pruning (JSON request in, JSON response out).
// The one implementation of "remove this neuron and give me back something I
// can score" lives in core; this pointer is how TypeScript reaches it.
let pruneNeuronFn: ((request: string) => string) | null = null;

// Issue #3976 - typed synapse pruning (JSON request in, JSON response out).
// The synapse half of the same rewrite: core cuts the named
// `(from, to, role)` triple, compensates the target, rewrites whatever `IF`
// structure that made statically decidable, and validates what is left.
let pruneSynapseFn: ((request: string) => string) | null = null;

// Issue #4196 - whole-creature compaction (JSON request in, JSON response out).
// Core's `compact_creature` is the one implementation of the compaction passes
// once they are switched over. `null` until a bundle that exports it loads.
let compactCreatureFn: ((request: string) => string) | null = null;
export type DuplicateSynapsesIndexedFn = (
  from: Uint32Array,
  to: Uint32Array,
  roles: Uint8Array,
  ifTargets: Uint32Array,
) => boolean;
let duplicateSynapsesIndexedFn: DuplicateSynapsesIndexedFn | null = null;
export type TracedConstantsIndexedFn = (
  input: number,
  output: number,
  biases: Float64Array,
  squashes: Uint8Array,
  from: Uint32Array,
  to: Uint32Array,
  weights: Float64Array,
  indices: Uint32Array,
  values: Float64Array,
) => Float64Array;
let tracedConstantsIndexedFn: TracedConstantsIndexedFn | null = null;

// Issue #1519 - Standalone elastic error distribution
let distributeElasticErrorFn:
  | ((
    error: number,
    activations: Float32Array,
    safeZoneFactors: Float32Array,
    weights: Float32Array,
    plankConstant: number,
  ) => Float32Array)
  | null = null;

// Issue #1518 - Accumulation function pointers
let accumulateWeightBatch4WayFn:
  | ((
    currentWeights: Float64Array,
    targetValues: Float64Array,
    activations: Float64Array,
    plankConstant: number,
    learningRate: number,
    maxWeightAdjScale: number,
    limitWeightScale: number,
  ) => Float64Array)
  | null = null;
let accumulateWeightBatch8WayFn:
  | ((
    currentWeights: Float64Array,
    targetValues: Float64Array,
    activations: Float64Array,
    plankConstant: number,
    learningRate: number,
    maxWeightAdjScale: number,
    limitWeightScale: number,
  ) => Float64Array)
  | null = null;
let accumulateBiasBatch4WayFn:
  | ((
    targetPreActivations: Float64Array,
    preActivations: Float64Array,
    currentBiases: Float64Array,
    plankConstant: number,
    learningRate: number,
    maxBiasAdjScale: number,
    limitBiasScale: number,
  ) => Float64Array)
  | null = null;
let accumulateBiasBatch8WayFn:
  | ((
    targetPreActivations: Float64Array,
    preActivations: Float64Array,
    currentBiases: Float64Array,
    plankConstant: number,
    learningRate: number,
    maxBiasAdjScale: number,
    limitBiasScale: number,
  ) => Float64Array)
  | null = null;
let calculateWeightWasmFn:
  | ((
    count: number,
    totalPositiveActivation: number,
    totalNegativeActivation: number,
    countPositive: number,
    countNegative: number,
    totalPositiveAdjustedValue: number,
    totalNegativeAdjustedValue: number,
    currentWeight: number,
    generations: number,
    plankConstant: number,
    learningRate: number,
    maxWeightAdjScale: number,
    limitWeightScale: number,
    l1WeightDecay: number,
    l2WeightDecay: number,
  ) => number)
  | null = null;
let calculateBiasWasmFn:
  | ((
    count: number,
    totalAdjustedBias: number,
    currentBias: number,
    noChange: boolean,
    generations: number,
    plankConstant: number,
    learningRate: number,
    maxBiasAdjScale: number,
    limitBiasScale: number,
    l1BiasDecay: number,
    l2BiasDecay: number,
  ) => number)
  | null = null;

// Issue #1522 - Persistent training state function pointers
let initTrainingStateFn:
  | ((numSynapses: number, numNeurons: number) => void)
  | null = null;
let resetTrainingStateFn: (() => void) | null = null;
let freeTrainingStateFn: (() => void) | null = null;
let readSynapseStateFn:
  | ((index: number) => Float64Array)
  | null = null;
let readNeuronStateFn:
  | ((index: number) => Float64Array)
  | null = null;
let readAllSynapseStateFn: (() => Float64Array) | null = null;
let readAllNeuronStateFn: (() => Float64Array) | null = null;
let accumulateWeightPersistent4WayFn:
  | ((
    startIndex: number,
    currentWeights: Float64Array,
    targetValues: Float64Array,
    activations: Float64Array,
    plankConstant: number,
    learningRate: number,
    maxWeightAdjScale: number,
    limitWeightScale: number,
  ) => void)
  | null = null;
let accumulateWeightPersistent8WayFn:
  | ((
    startIndex: number,
    currentWeights: Float64Array,
    targetValues: Float64Array,
    activations: Float64Array,
    plankConstant: number,
    learningRate: number,
    maxWeightAdjScale: number,
    limitWeightScale: number,
  ) => void)
  | null = null;
let accumulateBiasPersistent4WayFn:
  | ((
    startIndex: number,
    targetPreActivations: Float64Array,
    preActivations: Float64Array,
    currentBiases: Float64Array,
    plankConstant: number,
    learningRate: number,
    maxBiasAdjScale: number,
    limitBiasScale: number,
  ) => void)
  | null = null;
let accumulateBiasPersistent8WayFn:
  | ((
    startIndex: number,
    targetPreActivations: Float64Array,
    preActivations: Float64Array,
    currentBiases: Float64Array,
    plankConstant: number,
    learningRate: number,
    maxBiasAdjScale: number,
    limitBiasScale: number,
  ) => void)
  | null = null;

// Issue #1960 - Batch calculate weight/bias function pointers
let calculateWeightBatch4WayFn:
  | ((
    packedState: Float64Array,
    generations: number,
    plankConstant: number,
    learningRate: number,
    maxWeightAdjScale: number,
    limitWeightScale: number,
    l1WeightDecay: number,
    l2WeightDecay: number,
  ) => Float64Array)
  | null = null;
let calculateBiasBatch4WayFn:
  | ((
    packedState: Float64Array,
    noChangeFlags: Uint8Array,
    generations: number,
    plankConstant: number,
    learningRate: number,
    maxBiasAdjScale: number,
    limitBiasScale: number,
    l1BiasDecay: number,
    l2BiasDecay: number,
  ) => Float64Array)
  | null = null;

// Issue #1960 - Batch topology validation function pointer
let validateTopologyBatchFn:
  | ((
    allFromIndices: Uint32Array,
    allToIndices: Uint32Array,
    lengths: Uint32Array,
  ) => Int32Array)
  | null = null;

// Issue #1521 - Score scan function pointers
let computeScoreComponentsFn:
  | ((weights: Float64Array, biases: Float64Array) => Float64Array)
  | null = null;
let scanMaxWeightFn:
  | ((
    weights: Float64Array,
    biases: Float64Array,
    excludeIdx: number,
    newWeight: number,
  ) => Float64Array)
  | null = null;
let scanMaxBiasFn:
  | ((
    weights: Float64Array,
    biases: Float64Array,
    excludeIdx: number,
    newBias: number,
  ) => Float64Array)
  | null = null;

// ---------------------------------------------------------------------------
// Helpers to populate function pointers from a module
// ---------------------------------------------------------------------------

function assignFunctionPointers(module: WasmModule): void {
  wasmModule = module;
  compiledNetworkClass = module.CompiledNetwork;
  squashFn = module.squash;
  derivativeFn = module.derivative;
  unsquashFn = module.unsquash;
  safeZoneAdjustmentFn = module.safe_zone_adjustment;
  safeZoneAdjustmentBatchFn = module.safe_zone_adjustment_batch;
  calculateErrorFn = module.calculate_error;
  fusedErrorDistributionFn = module.fused_error_distribution;
  mseSumBatchPackedFn = module.mse_sum_batch_packed;
  maeSumBatchPackedFn = module.mae_sum_batch_packed;
  crossEntropySumBatchPackedFn = module.cross_entropy_sum_batch_packed;
  mapeSumBatchPackedFn = module.mape_sum_batch_packed;
  msleSumBatchPackedFn = module.msle_sum_batch_packed;
  hingeSumBatchPackedFn = module.hinge_sum_batch_packed;
  getRangeFn = module.get_range;
  validateRangeFn = module.validate_range;
  limitRangeFn = module.limit_range;
  versionFn = module.version;
  // Issue #1954 - Topological backpropagation loop
  propagateTopologicalFn = module.propagate_topological;
  // Issue #1959 - Selective WASM residency for read-heavy topology operations
  validateTopologyFn = module.validate_topology;
  validateTopologyTypedFn = module.validate_topology_typed;
  scanAvailableConnectionsFn = module.scan_available_connections;
  computeReverseTopologicalOrderFn = module.compute_reverse_topological_order;
  // Issue #1961 - Structural integrity validation and cycle detection
  validateStructuralIntegrityFn = module.validate_structural_integrity;
  detectCyclesFn = module.detect_cycles;
  // Issue #3803 - whole-creature validation
  creatureValidateFn = module.creature_validate;
  // Issue #3832 - the packed request shape for the same validation
  creatureValidatePackedFn = module.creature_validate_packed;
  // Issue #3975 - hidden-neuron pruning
  pruneNeuronFn = module.prune_neuron;
  // Issue #3976 - typed synapse pruning
  pruneSynapseFn = module.prune_synapse;
  // Issue #4196 - whole-creature compaction. Read defensively: the pinned
  // bundle may predate the export, and an absent export must leave the pointer
  // null rather than bound to `undefined`.
  const compactCandidate =
    (module as unknown as Record<string, unknown>).compact_creature;
  compactCreatureFn = typeof compactCandidate === "function"
    ? compactCandidate as (request: string) => string
    : null;
  const duplicatePreflight = (module as unknown as Record<string, unknown>)
    .has_duplicate_synapses_indexed;
  duplicateSynapsesIndexedFn = typeof duplicatePreflight === "function"
    ? duplicatePreflight as DuplicateSynapsesIndexedFn
    : null;
  const indexedFold = (module as unknown as Record<string, unknown>)
    .fold_traced_constants_indexed;
  tracedConstantsIndexedFn = typeof indexedFold === "function"
    ? indexedFold as TracedConstantsIndexedFn
    : null;
  // Issue #1519 - Standalone elastic error distribution
  distributeElasticErrorFn = module.distribute_elastic_error;
  // Issue #1518 - Accumulation functions
  accumulateWeightBatch4WayFn = module.accumulate_weight_batch_4way;
  accumulateWeightBatch8WayFn = module.accumulate_weight_batch_8way;
  accumulateBiasBatch4WayFn = module.accumulate_bias_batch_4way;
  accumulateBiasBatch8WayFn = module.accumulate_bias_batch_8way;
  calculateWeightWasmFn = module.calculate_weight;
  calculateBiasWasmFn = module.calculate_bias;
  // Issue #1522 - Persistent training state functions
  initTrainingStateFn = module.init_training_state;
  resetTrainingStateFn = module.reset_training_state;
  freeTrainingStateFn = module.free_training_state;
  readSynapseStateFn = module.read_synapse_state;
  readNeuronStateFn = module.read_neuron_state;
  readAllSynapseStateFn = module.read_all_synapse_state;
  readAllNeuronStateFn = module.read_all_neuron_state;
  accumulateWeightPersistent4WayFn = module.accumulate_weight_persistent_4way;
  accumulateWeightPersistent8WayFn = module.accumulate_weight_persistent_8way;
  accumulateBiasPersistent4WayFn = module.accumulate_bias_persistent_4way;
  accumulateBiasPersistent8WayFn = module.accumulate_bias_persistent_8way;
  // Issue #1960 - Batch calculate weight/bias and topology validation
  calculateWeightBatch4WayFn = module.calculate_weight_batch_4way;
  calculateBiasBatch4WayFn = module.calculate_bias_batch_4way;
  validateTopologyBatchFn = module.validate_topology_batch;
  // Issue #1521 - Score scan functions
  computeScoreComponentsFn = module.compute_score_components;
  scanMaxWeightFn = module.scan_max_weight;
  scanMaxBiasFn = module.scan_max_bias;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Load and initialise the WASM module. Internal implementation detail (Issue #1256).
 * Callers do not call this; the library initialises the backend automatically.
 */
export async function initWasmActivation(): Promise<boolean> {
  if (wasmModule !== null) {
    return true;
  }

  if (initPromise) {
    return await initPromise;
  }

  initPromise = (async () => {
    try {
      // Issue #3494: measure the init phases so a downstream worker-init
      // timeout is diagnosable. `performance.now()` is the right tool here —
      // these are elapsed-time deltas, not wall-clock instants.
      const initStart = performance.now();
      const modulePath =
        new URL("../../wasm_activation/pkg/wasm_activation.js", import.meta.url)
          .href;
      const glueStart = performance.now();
      const module = await import(modulePath);
      const glueImportMs = performance.now() - glueStart;
      const wasmUrl = new URL(
        "../../wasm_activation/pkg/wasm_activation_bg.wasm",
        import.meta.url,
      );
      let bundle: WasmBundleLoadDiagnostics;
      let instantiateMs: number;
      let bundleBytes: Uint8Array | null = null;
      if (wasmUrl.protocol === "file:") {
        // Local build: the vendored bundle is on disk beside the JS glue.
        // wasm-bindgen's default init reads it directly (no network) and names
        // the WASM module after the file for readable trap stacks — so the
        // bundle byte length is not observed on this path (sentinel -1).
        const instantiateStart = performance.now();
        await module.default();
        instantiateMs = performance.now() - instantiateStart;
        bundle = {
          outcome: "local",
          cacheDir: null,
          byteLength: -1,
          elapsedMs: 0,
        };
      } else {
        // Issue #3419: cache-first bundle loading for remote (JSR) installs.
        // Read the immutable, version-keyed bundle from the local cache (no
        // network) when present, otherwise fetch-with-backoff and persist it.
        // Passing the bytes to the init avoids wasm-bindgen's default
        // fetch-at-startup from jsr.io, which crashed breeding on a transient
        // DNS failure (recurrence of #3230).
        const { bytes: wasmBytes, diagnostics } =
          await loadWasmBundleBytesWithDiagnostics(wasmUrl);
        bundle = diagnostics;
        bundleBytes = wasmBytes;
        const instantiateStart = performance.now();
        await module.default({ module_or_path: wasmBytes });
        instantiateMs = performance.now() - instantiateStart;
      }
      // Issue #3743: gate the address size before any function pointer is
      // published, so a wasm32 bundle under a wasm64 pin never becomes usable.
      await assertBundleMemoryModel(wasmUrl, bundleBytes);
      assignFunctionPointers(module);
      lastLoadError = null;
      // Issue #3494: stash the phase timings for the worker init sequence to
      // fold into its per-init info line and any timeout breakdown.
      recordWasmActivationInitDiagnostics({
        bundle,
        glueImportMs,
        instantiateMs,
        totalMs: performance.now() - initStart,
      });
      return true;
    } catch (error) {
      lastLoadError = toError(error);
      const code = (error as { code?: string })?.code;
      const msg = (error as Error)?.message ?? String(error);
      const isNotFound = code === "ERR_MODULE_NOT_FOUND" ||
        /module not found/i.test(msg);
      if (isNotFound) {
        getLogger().warn(
          "WASM activation: pkg not found at the canonical package location.",
        );
      } else {
        getLogger().error(
          "Failed to initialise WASM activation module:",
          error,
        );
      }
      return false;
    } finally {
      initPromise = null;
    }
  })();

  return await initPromise;
}

/**
 * Load and initialise the WASM module synchronously from binary data.
 * Internal implementation detail (Issue #1256).
 *
 * @param jsBindings - The JS bindings module
 * @param wasmBinary - The WASM binary data
 */
export function initWasmActivationSync(
  jsBindings: WasmModule,
  wasmBinary: Uint8Array,
): boolean {
  if (wasmModule !== null) {
    return true;
  }

  if (initPromise) {
    getLogger().error(
      "Failed to initialise WASM activation module sync: async init in progress",
    );
    return false;
  }

  try {
    // Issue #3743: workers receive the bundle bytes over the handshake, so the
    // address-size gate applies here too — a nested isolate must not be the
    // one place a wasm32 copy slips through.
    assertWasmMemoryModel(
      wasmBinary,
      EXPECTED_WASM_MEMORY_MODEL,
      "worker WASM handshake payload",
    );
    try {
      jsBindings.initSync({ module: wasmBinary });
    } catch {
      jsBindings.initSync(wasmBinary);
    }
    assignFunctionPointers(jsBindings);
    lastLoadError = null;
    return true;
  } catch (error) {
    lastLoadError = toError(error);
    getLogger().error(
      "Failed to initialise WASM activation module sync:",
      error,
    );
    return false;
  }
}

/**
 * Check if WASM activation is available.
 */
export function isWasmActivationAvailable(): boolean {
  return wasmModule !== null && compiledNetworkClass !== null;
}

/**
 * Issue #3230: The underlying error from the most recent failed attempt to load
 * the WASM bundle, or `null` if the bundle loaded successfully or was never
 * initialised. Used by WASM-only operations to surface *why* the bundle could
 * not be loaded (e.g. a `PermissionDenied` net/read error for a JSR consumer),
 * instead of a generic "could not be loaded" message.
 */
export function getWasmLoadError(): Error | null {
  return lastLoadError;
}

// ---------------------------------------------------------------------------
// Function pointer getters (used by WasmStandaloneFunctions and WasmCreatureActivation)
// ---------------------------------------------------------------------------

export function getCompiledNetworkClass():
  | WasmCompiledNetworkConstructor
  | null {
  return compiledNetworkClass;
}

export function getSquashFn(): typeof squashFn {
  return squashFn;
}

export function getDerivativeFn(): typeof derivativeFn {
  return derivativeFn;
}

export function getUnsquashFn(): typeof unsquashFn {
  return unsquashFn;
}

export function getSafeZoneAdjustmentFn(): typeof safeZoneAdjustmentFn {
  return safeZoneAdjustmentFn;
}

export function getSafeZoneAdjustmentBatchFn(): typeof safeZoneAdjustmentBatchFn {
  return safeZoneAdjustmentBatchFn;
}

export function getCalculateErrorFn(): typeof calculateErrorFn {
  return calculateErrorFn;
}

export function getMseSumBatchPackedFn(): typeof mseSumBatchPackedFn {
  return mseSumBatchPackedFn;
}

export function getMaeSumBatchPackedFn(): typeof maeSumBatchPackedFn {
  return maeSumBatchPackedFn;
}

export function getCrossEntropySumBatchPackedFn(): typeof crossEntropySumBatchPackedFn {
  return crossEntropySumBatchPackedFn;
}

export function getMapeSumBatchPackedFn(): typeof mapeSumBatchPackedFn {
  return mapeSumBatchPackedFn;
}

export function getMsleSumBatchPackedFn(): typeof msleSumBatchPackedFn {
  return msleSumBatchPackedFn;
}

export function getHingeSumBatchPackedFn(): typeof hingeSumBatchPackedFn {
  return hingeSumBatchPackedFn;
}

export function getFusedErrorDistributionFn(): typeof fusedErrorDistributionFn {
  return fusedErrorDistributionFn;
}

export function getGetRangeFn(): typeof getRangeFn {
  return getRangeFn;
}

export function getValidateRangeFn(): typeof validateRangeFn {
  return validateRangeFn;
}

export function getLimitRangeFn(): typeof limitRangeFn {
  return limitRangeFn;
}

export function getVersionFn(): typeof versionFn {
  return versionFn;
}

// Issue #1519 - Elastic error distribution getter
export function getDistributeElasticErrorFn(): typeof distributeElasticErrorFn {
  return distributeElasticErrorFn;
}

// Issue #1518 - Accumulation function pointer getters
export function getAccumulateWeightBatch4WayFn(): typeof accumulateWeightBatch4WayFn {
  return accumulateWeightBatch4WayFn;
}

export function getAccumulateWeightBatch8WayFn(): typeof accumulateWeightBatch8WayFn {
  return accumulateWeightBatch8WayFn;
}

export function getAccumulateBiasBatch4WayFn(): typeof accumulateBiasBatch4WayFn {
  return accumulateBiasBatch4WayFn;
}

export function getAccumulateBiasBatch8WayFn(): typeof accumulateBiasBatch8WayFn {
  return accumulateBiasBatch8WayFn;
}

export function getCalculateWeightWasmFn(): typeof calculateWeightWasmFn {
  return calculateWeightWasmFn;
}

export function getCalculateBiasWasmFn(): typeof calculateBiasWasmFn {
  return calculateBiasWasmFn;
}

// Issue #1522 - Persistent training state function pointer getters
export function getInitTrainingStateFn(): typeof initTrainingStateFn {
  return initTrainingStateFn;
}

export function getResetTrainingStateFn(): typeof resetTrainingStateFn {
  return resetTrainingStateFn;
}

export function getFreeTrainingStateFn(): typeof freeTrainingStateFn {
  return freeTrainingStateFn;
}

export function getReadSynapseStateFn(): typeof readSynapseStateFn {
  return readSynapseStateFn;
}

export function getReadNeuronStateFn(): typeof readNeuronStateFn {
  return readNeuronStateFn;
}

export function getReadAllSynapseStateFn(): typeof readAllSynapseStateFn {
  return readAllSynapseStateFn;
}

export function getReadAllNeuronStateFn(): typeof readAllNeuronStateFn {
  return readAllNeuronStateFn;
}

export function getAccumulateWeightPersistent4WayFn(): typeof accumulateWeightPersistent4WayFn {
  return accumulateWeightPersistent4WayFn;
}

export function getAccumulateWeightPersistent8WayFn(): typeof accumulateWeightPersistent8WayFn {
  return accumulateWeightPersistent8WayFn;
}

export function getAccumulateBiasPersistent4WayFn(): typeof accumulateBiasPersistent4WayFn {
  return accumulateBiasPersistent4WayFn;
}

export function getAccumulateBiasPersistent8WayFn(): typeof accumulateBiasPersistent8WayFn {
  return accumulateBiasPersistent8WayFn;
}

// Issue #1521 - Score scan function pointer getters
export function getComputeScoreComponentsFn(): typeof computeScoreComponentsFn {
  return computeScoreComponentsFn;
}

export function getScanMaxWeightFn(): typeof scanMaxWeightFn {
  return scanMaxWeightFn;
}

export function getScanMaxBiasFn(): typeof scanMaxBiasFn {
  return scanMaxBiasFn;
}

// Issue #1954 - Topological backpropagation getter
export function getPropagateTopologicalFn(): typeof propagateTopologicalFn {
  return propagateTopologicalFn;
}

// Issue #1959 - Topology operation getters
export function getValidateTopologyFn(): typeof validateTopologyFn {
  return validateTopologyFn;
}

export function getValidateTopologyTypedFn(): typeof validateTopologyTypedFn {
  return validateTopologyTypedFn;
}

export function getScanAvailableConnectionsFn(): typeof scanAvailableConnectionsFn {
  return scanAvailableConnectionsFn;
}

export function getComputeReverseTopologicalOrderFn(): typeof computeReverseTopologicalOrderFn {
  return computeReverseTopologicalOrderFn;
}

// Issue #1961 - Structural integrity and cycle detection getters
export function getValidateStructuralIntegrityFn(): typeof validateStructuralIntegrityFn {
  return validateStructuralIntegrityFn;
}

export function getDetectCyclesFn(): typeof detectCyclesFn {
  return detectCyclesFn;
}

/**
 * Issue #3803 - the whole-creature validator, the shared source of truth for
 * `creatureValidate`. `null` until the bundle loads, which is what lets the
 * bridge fail loud rather than skip validation.
 */
export function getCreatureValidateFn(): typeof creatureValidateFn {
  return creatureValidateFn;
}

/**
 * Issue #3832 - the packed-buffer half of the same validator.
 *
 * `null` until the bundle loads, and also `null` on a bundle built before the
 * packed export existed — which is why the bridge treats an absent pointer as
 * "use the JSON shape" rather than as a failure.
 */
export function getCreatureValidatePackedFn(): typeof creatureValidatePackedFn {
  return creatureValidatePackedFn;
}

/**
 * Issue #3975 - core's `prune_neuron`, the shared hidden-neuron removal
 * rewrite. `null` until the bundle loads, which is what lets the bridge fail
 * loud rather than quietly fall back to a superseded TypeScript rewrite.
 */
export function getPruneNeuronFn(): typeof pruneNeuronFn {
  return pruneNeuronFn;
}

/**
 * Issue #3976 - core's `prune_synapse`, the shared typed synapse removal
 * rewrite. `null` until the bundle loads, which is what lets the bridge fail
 * loud rather than quietly fall back to a superseded TypeScript rewrite.
 */
export function getPruneSynapseFn(): typeof pruneSynapseFn {
  return pruneSynapseFn;
}

/**
 * Issue #4196 - core's `compact_creature`, the whole-creature compaction
 * rewrite. `null` until a bundle that exports it loads, which is what lets the
 * adapter fail loud rather than quietly run a superseded TypeScript pass.
 */
export function getDuplicateSynapsesIndexedFn():
  | DuplicateSynapsesIndexedFn
  | null {
  return duplicateSynapsesIndexedFn;
}

export function getTracedConstantsIndexedFn(): TracedConstantsIndexedFn | null {
  return tracedConstantsIndexedFn;
}

export function getCompactCreatureFn(): typeof compactCreatureFn {
  return compactCreatureFn;
}

// Issue #1960 - Batch operation function pointer getters
export function getCalculateWeightBatch4WayFn(): typeof calculateWeightBatch4WayFn {
  return calculateWeightBatch4WayFn;
}

export function getCalculateBiasBatch4WayFn(): typeof calculateBiasBatch4WayFn {
  return calculateBiasBatch4WayFn;
}

export function getValidateTopologyBatchFn(): typeof validateTopologyBatchFn {
  return validateTopologyBatchFn;
}
