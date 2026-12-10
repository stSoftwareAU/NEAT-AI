/**
 * Rust combined analysis caching for DiscoverStructure.
 *
 * Issue #1472: Extract DiscoverStructure.ts into focused modules.
 *
 * Manages the cache for combined Rust parallel analysis results,
 * handling cache key generation, cache lookup, and cache population.
 */
import type { Creature } from "@creature";
import type {
  RustAnalyzeAllResult,
  RustAnalyzeNeuronsResult,
  RustAnalyzeSynapsesResult,
  RustCandidateMetadata,
  RustParallelAnalysisInput,
  RustParallelAnalysisResult,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import { creatureToRustFormat } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import type { DiscoverStructureDeps } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { TaskDescriptor } from "@costs/CostTaskDescriptor.ts";
import type { RequiredMemoryConfig } from "@config/MemoryConfig.ts";
import {
  type AnalysisMemoryGuardOptions,
  runAnalysisUnderMemoryGuard,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryAnalysisMemory.ts";
import { taskDescriptorToRustWire } from "@costs/TaskDescriptorRustWire.ts";
import {
  buildRuntimeIdToWireMap,
  resolveRuntimeIdToWireUuid,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryWireIdentity.ts";

/**
 * Cached combined analysis result.
 */
export interface CombinedAnalysisCache {
  key: string;
  includeSynapse: boolean;
  includeNeuron: boolean;
  result: RustAnalyzeAllResult;
}

/**
 * Builds a cache key from parquet path and focus list.
 */
export function buildCombinedAnalysisKey(
  parquetFilePath: string | null,
  focusList: readonly number[],
): string {
  const pathKey = parquetFilePath ?? "none";
  return `${pathKey}|${JSON.stringify(focusList)}`;
}

/**
 * Reads from the combined analysis cache, returns undefined on miss.
 */
export function readRustCombinedAnalysis(
  cache: CombinedAnalysisCache | undefined,
  parquetFilePath: string | null,
  focusList: number[],
  needsSynapse: boolean,
  needsNeuron: boolean,
): RustAnalyzeAllResult | undefined {
  if (!cache) {
    return undefined;
  }
  if (cache.key !== buildCombinedAnalysisKey(parquetFilePath, focusList)) {
    return undefined;
  }
  if (needsSynapse && !cache.includeSynapse) {
    return undefined;
  }
  if (needsNeuron && !cache.includeNeuron) {
    return undefined;
  }
  return cache.result;
}

/**
 * Calls Rust `analyzeParallel` if cache miss, returns the result and new cache entry.
 */
export async function ensureRustCombinedAnalysis(
  creature: Creature,
  parquetFilePath: string | null,
  deps: DiscoverStructureDeps,
  cache: CombinedAnalysisCache | undefined,
  analysisDeadlineMs: number | undefined,
  focusList: number[],
  includeSynapse: boolean,
  includeNeuron: boolean,
  logRustAnalysisUnavailableFn: (
    scope: "synapse" | "neuron",
    focusList: number[],
    reason: string,
  ) => void,
  /**
   * Optional tighter per-chunk deadline (Issue #2501). When set, the smaller
   * of `chunkDeadlineMs` and `analysisDeadlineMs` is forwarded to Rust so a
   * single chunk cannot burn more than its allotted budget plus grace, even
   * when the overall analysis deadline is far in the future.
   */
  chunkDeadlineMs?: number,
  /**
   * Structural descriptor of the configured cost (Issue #2785). Forwarded to
   * Rust on `analyzeParallel`; defaults to the neutral `OTHER` descriptor when
   * omitted so a custom cost's real name never leaks.
   */
  taskDescriptor?: TaskDescriptor,
  /**
   * Analysis-phase memory budget in megabytes (Issue #3432). Forwarded to Rust
   * as `maxAnalysisMemoryMb` so Discovery stops issuing work once its own
   * allocator nears the budget. Omitted when `undefined` or `<= 0` — Discovery
   * reads an absent field as "no budget", so sending `0` would be wrong.
   */
  maxAnalysisMemoryMb?: number,
  /**
   * Memory configuration for the live guard. While the pass runs, host RSS
   * plus isolated GPU child RSS is sampled and a breach cancels the pass; a
   * cancelled pass contributes no candidates. Omitted ⇒ unguarded. The
   * sampling seams default to the real Discovery FFI.
   */
  memoryGuard?:
    & { memoryConfig: RequiredMemoryConfig }
    & AnalysisMemoryGuardOptions,
): Promise<{
  result: RustAnalyzeAllResult | undefined;
  cache: CombinedAnalysisCache | undefined;
}> {
  if (!parquetFilePath || !deps.isRustDiscoveryEnabled()) {
    return { result: undefined, cache };
  }

  if (!includeSynapse && !includeNeuron) {
    return { result: undefined, cache };
  }

  const cacheKey = buildCombinedAnalysisKey(parquetFilePath, focusList);
  if (
    cache &&
    cache.key === cacheKey &&
    (!includeSynapse || cache.includeSynapse) &&
    (!includeNeuron || cache.includeNeuron)
  ) {
    return { result: cache.result, cache };
  }

  const rustCreature = creatureToRustFormat(creature.exportJSON());
  const idToWire = buildRuntimeIdToWireMap(creature);
  const focusWireUuids: string[] = [];
  for (const id of focusList) {
    const wireUuid = resolveRuntimeIdToWireUuid(idToWire, id);
    if (!wireUuid) {
      const reason =
        `focus neuron ${id} is missing a stable wire uuid for Rust analysis`;
      if (includeSynapse) {
        logRustAnalysisUnavailableFn("synapse", focusList, reason);
      }
      if (includeNeuron) {
        logRustAnalysisUnavailableFn("neuron", focusList, reason);
      }
      return { result: undefined, cache };
    }
    focusWireUuids.push(wireUuid);
  }

  // Issue #2501: when a per-chunk deadline is supplied, give Rust the tighter
  // of the two so the FFI call self-aborts close to the per-chunk budget
  // instead of running for the full analysis window. JS cannot cancel the
  // native work itself, so the Rust-side deadline is the only path to bound
  // a single chunk's wall-clock.
  const effectiveDeadlineMs = chunkDeadlineMs !== undefined &&
      Number.isFinite(chunkDeadlineMs)
    ? (analysisDeadlineMs !== undefined && Number.isFinite(analysisDeadlineMs)
      ? Math.min(analysisDeadlineMs, chunkDeadlineMs)
      : chunkDeadlineMs)
    : analysisDeadlineMs;

  const parallelInput: RustParallelAnalysisInput = {
    parquetFile: parquetFilePath,
    creature: rustCreature,
    focusNeurons: focusWireUuids,
    maxSynapseCandidates: includeSynapse
      ? Math.max(50, focusList.length * 10)
      : undefined,
    maxNeuronCandidates: includeNeuron
      ? Math.max(25, focusList.length * 5)
      : undefined,
    analysisDeadlineMs: effectiveDeadlineMs,
    // Issue #3432: hand Rust an explicit analysis memory budget. Without it
    // Discovery runs with no budget at all and the resident set can grow until
    // the host OOMs; JS cannot police this because it cannot cancel the native
    // `analyze_parallel` work once it is running.
    ...(maxAnalysisMemoryMb !== undefined && maxAnalysisMemoryMb > 0
      ? { maxAnalysisMemoryMb: Math.floor(maxAnalysisMemoryMb) }
      : {}),
    // Map the internal snake_case descriptor to the PascalCase FFI wire shape
    // NEAT-AI-Discovery deserialises (Issue #3012). Stays absent when no
    // descriptor is configured (backward compatible).
    ...(taskDescriptor
      ? {
        taskDescriptor: taskDescriptorToRustWire(
          taskDescriptor,
          creature.output,
        ),
      }
      : {}),
  };

  let parallelResult: RustParallelAnalysisResult | null;
  if (memoryGuard === undefined) {
    parallelResult = await deps.analyzeParallel(parallelInput);
  } else {
    const { memoryConfig, ...guardOptions } = memoryGuard;
    const guarded = await runAnalysisUnderMemoryGuard(
      memoryConfig,
      () => deps.analyzeParallel(parallelInput),
      guardOptions,
    );
    parallelResult = guarded.cancelled
      ? {
        success: false,
        error: "analysis cancelled by memory pressure; no candidates returned",
      }
      : guarded.value;
  }
  if (!parallelResult || !parallelResult.success) {
    const reason = parallelResult?.error ??
      "analysis did not return a result";
    if (includeSynapse) {
      logRustAnalysisUnavailableFn("synapse", focusList, reason);
    }
    if (includeNeuron) {
      logRustAnalysisUnavailableFn("neuron", focusList, reason);
    }
    return { result: undefined, cache: undefined };
  }
  const converted = convertParallelAnalysisResult(parallelResult);
  const newCache: CombinedAnalysisCache = {
    key: cacheKey,
    includeSynapse,
    includeNeuron,
    result: converted,
  };
  return { result: converted, cache: newCache };
}

/**
 * Converts RustParallelAnalysisResult to RustAnalyzeAllResult.
 */
export function convertParallelAnalysisResult(
  parallel: RustParallelAnalysisResult,
): RustAnalyzeAllResult {
  const hasSynapsePayload = Boolean(
    parallel.helpfulSynapses?.length ||
      parallel.harmfulSynapses?.length ||
      parallel.synapseDiagnostics?.length,
  );
  const hasNeuronPayload = Boolean(
    parallel.helpfulNeurons?.length ||
      parallel.coordinatedStructuralCandidates?.length ||
      parallel.neuronDiagnostics?.length,
  );

  const synapseResult: RustAnalyzeSynapsesResult | undefined = hasSynapsePayload
    ? {
      success: true,
      gpuUsed: parallel.synapseGpuUsed,
      metadata: parallel.synapseMetadata,
      helpfulSynapses: parallel.helpfulSynapses,
      harmfulSynapses: parallel.harmfulSynapses,
      diagnostics: parallel.synapseDiagnostics,
    }
    : undefined;
  const neuronResult: RustAnalyzeNeuronsResult | undefined = hasNeuronPayload
    ? {
      success: true,
      gpuUsed: parallel.neuronGpuUsed,
      metadata: parallel.neuronMetadata,
      helpfulNeurons: parallel.helpfulNeurons,
      coordinatedStructuralCandidates: parallel.coordinatedStructuralCandidates,
      diagnostics: parallel.neuronDiagnostics,
    }
    : undefined;

  const truncated = isMetadataTruncated(parallel.synapseMetadata) ||
    isMetadataTruncated(parallel.neuronMetadata);

  return {
    success: parallel.success,
    synapse: synapseResult,
    neuron: neuronResult,
    error: parallel.error,
    ...(truncated ? { truncated: true } : {}),
  };
}

/**
 * Whether native candidate metadata reports an analysis that stopped before it
 * covered every focus neuron (deadline hit, or the budget starved it).
 */
function isMetadataTruncated(
  metadata: RustCandidateMetadata | undefined,
): boolean {
  if (!metadata) return false;
  if (metadata.starved === true) return true;
  return metadata.timedOut === true &&
    (metadata.completedFocusNeurons === undefined ||
      metadata.totalFocusNeurons === undefined ||
      metadata.completedFocusNeurons < metadata.totalFocusNeurons);
}
