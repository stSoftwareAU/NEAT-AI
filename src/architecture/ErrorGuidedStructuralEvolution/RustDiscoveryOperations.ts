/**
 * Rust discovery FFI operations: recording, analysis, reading, and merging.
 *
 * These functions call the Rust library via FFI to perform discovery
 * data operations.
 */

import { assert } from "@std/assert";
import type {
  RustMergeParquetInput,
  RustMergeParquetResult,
  RustParallelAnalysisInput,
  RustParallelAnalysisResult,
  RustRankFocusInput,
  RustRankFocusResult,
  RustReadInput,
  RustReadResult,
  RustRecordErrorDetails,
  RustRecordFailureStage,
  RustRecordInput,
  RustRecordResult,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryTypes.ts";
import { computeRustRecordStats } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryInput.ts";
import { discoveryGpuRefusalReason } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryGpuPolicy.ts";
import {
  discoveryNativeLifecycleId,
  enterDiscoveryNativeCall,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import {
  discoveryLibraryLifetime,
  getRustLibSymbols,
  isRustGpuAvailable,
  isRustLibraryAvailable,
  openWorkerDiscoveryGpuLifecycle,
  readCString,
  type WorkerDiscoveryGpuLifecycle,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";

/**
 * Reads discovery records from a Parquet file for a specific neuron.
 *
 * @param input - Input containing parquet file path and neuron UUID
 * @returns The read records or null if Rust library is not available
 */
export function readDiscoveryRecords(
  input: RustReadInput,
): RustReadResult | null {
  if (!isRustLibraryAvailable()) {
    return null;
  }

  const symbols = getRustLibSymbols();

  try {
    // Serialize input to JSON
    const inputJson = JSON.stringify(input);
    const inputBytes = new TextEncoder().encode(inputJson);

    // Allocate memory for input string (C string - null terminated)
    const inputBuffer = new Uint8Array(inputBytes.length + 1);
    inputBuffer.set(inputBytes);
    inputBuffer[inputBytes.length] = 0; // Null terminator

    const inputPtr = Deno.UnsafePointer.of(inputBuffer);

    // Call Rust function
    const resultPtr = symbols["read_discovery_records_ffi"](inputPtr);

    if (resultPtr === null) {
      return {
        success: false,
        error: "Rust function returned null pointer",
      };
    }

    // Read the result string from the pointer
    const resultJson = readCString(resultPtr);

    // Free the memory allocated by Rust
    symbols["free_discovery_result"](resultPtr);

    // Parse the JSON result
    const result = JSON.parse(resultJson) as RustReadResult;

    return result;
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function rankFocusNeurons(
  input: RustRankFocusInput,
): RustRankFocusResult | null {
  if (!isRustLibraryAvailable()) {
    return null;
  }

  const symbols = getRustLibSymbols();

  try {
    const inputJson = JSON.stringify(input);
    const inputBytes = new TextEncoder().encode(inputJson);
    const inputBuffer = new Uint8Array(inputBytes.length + 1);
    inputBuffer.set(inputBytes);
    inputBuffer[inputBytes.length] = 0;

    const inputPtr = Deno.UnsafePointer.of(inputBuffer);
    const resultPtr = symbols["rank_focus_neurons"](inputPtr);

    if (resultPtr === null) {
      return {
        success: false,
        error: "Rust function returned null pointer",
      };
    }

    const resultJson = readCString(resultPtr);
    symbols["free_discovery_result"](resultPtr);

    const result = JSON.parse(resultJson) as RustRankFocusResult;
    return result;
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function mergeDiscoveryParquet(
  input: RustMergeParquetInput,
): RustMergeParquetResult | null {
  if (!isRustLibraryAvailable()) {
    return null;
  }

  const symbols = getRustLibSymbols();

  try {
    const inputJson = JSON.stringify(input);
    const inputBytes = new TextEncoder().encode(inputJson);
    const inputBuffer = new Uint8Array(inputBytes.length + 1);
    inputBuffer.set(inputBytes);
    inputBuffer[inputBytes.length] = 0;

    const inputPtr = Deno.UnsafePointer.of(inputBuffer);
    const resultPtr = symbols["merge_discovery_parquet"](inputPtr);

    if (resultPtr === null) {
      return {
        success: false,
        error: "Rust function returned null pointer",
      };
    }

    const resultJson = readCString(resultPtr);
    symbols["free_discovery_result"](resultPtr);

    const result = JSON.parse(resultJson) as RustMergeParquetResult;
    return result;
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Records discovery data using the Rust module.
 *
 * @param input - The discovery input data.
 * @returns The recording result, or null if the Rust library is unavailable.
 */
export function recordDiscovery(
  input: RustRecordInput,
): RustRecordResult | null {
  if (!isRustLibraryAvailable()) {
    return null;
  }

  const symbols = getRustLibSymbols();
  assert(symbols !== null, "Rust library should be loaded");

  const stats = computeRustRecordStats(input);

  let inputJson: string | undefined;
  let inputBytes: Uint8Array | undefined;

  const buildFailure = (
    stage: RustRecordFailureStage,
    message: string,
    overrides: Partial<RustRecordErrorDetails> = {},
  ): RustRecordResult => {
    const details: RustRecordErrorDetails = {
      stage,
      stats,
      ...(overrides.stats ? { stats: overrides.stats } : {}),
      ...overrides,
    };

    if (
      details.inputJsonLength === undefined && typeof inputJson === "string"
    ) {
      details.inputJsonLength = inputJson.length;
    }

    if (
      details.inputBytesLength === undefined && inputBytes !== undefined
    ) {
      details.inputBytesLength = inputBytes.length;
    }

    return {
      success: false,
      error: message,
      errorDetails: details,
    };
  };

  try {
    inputJson = JSON.stringify(input);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return buildFailure("stringify", message);
  }

  try {
    inputBytes = new TextEncoder().encode(inputJson);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return buildFailure("encode", message, {
      inputJsonLength: inputJson.length,
    });
  }

  // Allocate memory for input string (C string - null terminated)
  const inputBuffer = new Uint8Array(inputBytes.length + 1);
  inputBuffer.set(inputBytes);
  inputBuffer[inputBytes.length] = 0; // Null terminator

  const inputPtr = Deno.UnsafePointer.of(inputBuffer);

  let resultPtr: Deno.PointerValue | null = null;
  let currentStage: RustRecordFailureStage = "ffi";

  try {
    resultPtr = symbols["record_discovery"](inputPtr);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return buildFailure(currentStage, message);
  }

  if (resultPtr === null) {
    return buildFailure("ffi", "Rust function returned null pointer");
  }

  try {
    const resultJson = readCString(resultPtr);
    currentStage = "parse";
    const parsed = JSON.parse(resultJson) as RustRecordResult;

    if (
      !parsed.success &&
      parsed.error?.includes("Invalid string length") &&
      !parsed.errorDetails
    ) {
      return {
        ...parsed,
        errorDetails: {
          stage: "rust",
          inputJsonLength: inputJson.length,
          inputBytesLength: inputBytes.length,
          stats,
        },
      };
    }

    return parsed;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return buildFailure(currentStage, message);
  } finally {
    symbols["free_discovery_result"](resultPtr);
  }
}

/**
 * Runs one GPU-backed analysis pass through the `analyze_parallel` FFI symbol.
 *
 * The symbol is non-blocking (Issue #4126), so the native work runs on its own
 * thread and this resolves when it returns. JS cannot cancel that work; the
 * Rust-side deadline and memory budget are the only bounds on it.
 *
 * When `NEAT_AI_DISCOVERY_GPU` disables the GPU, the pass is refused before the
 * FFI call even when `requireGpu` is `false` (Issue #4200): the native pass
 * would create a wgpu instance, which loads the GPU driver in-process. The pass
 * is refused the same way once this worker's teardown has begun.
 *
 * @returns The Discovery result, a structured failure when the GPU guard or
 *          the call refuses the pass, or `null` when the library is unavailable.
 */
export async function analyzeParallel(
  input: RustParallelAnalysisInput,
): Promise<RustParallelAnalysisResult | null> {
  if (!isRustLibraryAvailable()) {
    return null;
  }

  // Issue #4200: the GPU is disabled by policy, or this worker's teardown has
  // begun, so never call the native pass.
  const disabledReason = discoveryGpuRefusalReason();
  if (disabledReason !== undefined) {
    return {
      success: false,
      error: `Rust synapse/neuron analysis unavailable (${disabledReason})`,
    };
  }

  // Guard: when GPU is unavailable and the caller has not opted into CPU-only
  // analysis (requireGpu !== false), bail out gracefully instead of letting
  // the Rust assert! panic the thread (Issue #2115).
  if (input.requireGpu !== false && !(await isRustGpuAvailable())) {
    return {
      success: false,
      error:
        "Rust synapse/neuron analysis unavailable (GPU adapter not available)",
    };
  }

  let inputBuffer: Uint8Array | undefined;
  let directLease: WorkerDiscoveryGpuLifecycle | undefined;
  try {
    const workerId = discoveryNativeLifecycleId();
    if (workerId === undefined) {
      directLease = openWorkerDiscoveryGpuLifecycle();
      if (directLease === undefined) {
        return {
          success: false,
          error: "Discovery GPU process unavailable; rebuild NEAT-AI-Discovery",
        };
      }
    }
    const gpuLifecycleId = workerId ?? directLease?.id;
    if (gpuLifecycleId === undefined || gpuLifecycleId <= 0) {
      return {
        success: false,
        error: "Discovery GPU process lifecycle unavailable",
      };
    }
    const inputJson = JSON.stringify({ ...input, gpuLifecycleId });
    const inputBytes = new TextEncoder().encode(inputJson);
    inputBuffer = new Uint8Array(inputBytes.length + 1);
    inputBuffer.set(inputBytes);
    inputBuffer[inputBytes.length] = 0;
    const inputPtr = Deno.UnsafePointer.of(inputBuffer);
    return await discoveryLibraryLifetime.run(async () => {
      // Issue #4200: register the call before re-checking teardown, so the
      // parent's bounded wait at teardown either sees this call in flight or
      // this call sees teardown and is refused.
      const releaseNativeCall = enterDiscoveryNativeCall();
      if (releaseNativeCall === undefined) {
        return {
          success: false,
          error: `Rust synapse/neuron analysis unavailable (${
            discoveryGpuRefusalReason() ?? "worker teardown has begun"
          })`,
        };
      }
      try {
        const resultPtr = await getRustLibSymbols()["analyze_parallel"](
          inputPtr,
        );

        if (resultPtr === null) {
          return {
            success: false,
            error: "Rust function returned null pointer",
          };
        }

        let resultJson: string;
        try {
          resultJson = readCString(resultPtr);
        } finally {
          getRustLibSymbols()["free_discovery_result"](resultPtr);
        }
        const result = JSON.parse(resultJson) as RustParallelAnalysisResult;
        return result;
      } finally {
        releaseNativeCall();
      }
    });
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    // Keep the input buffer reachable until the non-blocking call has returned,
    // so the GC cannot free the memory the native thread is still reading.
    void inputBuffer?.byteLength;
    if (directLease !== undefined) {
      const drained = await directLease.closeAdmission(0);
      directLease.release(drained);
    }
  }
}
