/**
 * Host-side wiring for the NEAT-AI-Discovery analysis-memory FFI (Issue #3432).
 *
 * NEAT-AI-Discovery already ships three analysis-memory controls, none of
 * which NEAT-AI used on the parallel-analysis path:
 *
 * | Discovery API                       | Role                                  |
 * | ----------------------------------- | ------------------------------------- |
 * | `maxAnalysisMemoryMb` (#1028)       | Rust-side budget; omit ⇒ no budget    |
 * | `discovery_memory_usage_bytes` (#1027) | Rust allocator footprint, pollable |
 * | `cancel_analysis_memory_pressure` (#1099) | Abort an in-flight analysis    |
 *
 * The host's own guards (`MemoryMonitor`, `AnalysisHeapGuard`) only ever see
 * V8 heap and RSS samples taken from Deno, so they can neither observe
 * Discovery's analysis footprint nor stop an analysis that is already running
 * in native code. This module supplies the missing half: a pure
 * cancellation decision, a diagnostic formatter, and a signal helper with
 * injectable FFI dependencies so the wiring is unit-testable without a GPU or
 * a built Rust library.
 */

import type { RequiredMemoryConfig } from "@config/MemoryConfig.ts";
import {
  type HeapGuardSample,
  sampleHeapPressure,
  shouldAbortOnHeapPressure,
} from "@architecture/ErrorGuidedStructuralEvolution/AnalysisHeapGuard.ts";
import {
  cancelAnalysisMemoryPressure,
  getDiscoveryGpuChildMemoryUsageBytes,
  getDiscoveryMemoryUsageBytes,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import type { MemoryUsageProvider } from "@neat/MemoryMonitor.ts";
import { getLogger, type Logger } from "@utils/Logger.ts";

/**
 * FFI seam for the analysis-memory controls. Production code uses
 * {@link DEFAULT_DISCOVERY_ANALYSIS_MEMORY_DEPS}; tests inject fakes.
 */
export interface DiscoveryAnalysisMemoryDeps {
  /** Rust allocator footprint in bytes, or `undefined` when unavailable. */
  readonly usageBytes: () => number | undefined;
  /** Estimated RSS in isolated GPU children, not included in host RSS. */
  readonly childResidentBytes?: () => number;
  /** Signals memory-pressure cancellation; false when unavailable. */
  readonly cancelMemoryPressure: () => boolean;
}

/** Production dependencies — the real NEAT-AI-Discovery FFI surface. */
const DEFAULT_DISCOVERY_ANALYSIS_MEMORY_DEPS: DiscoveryAnalysisMemoryDeps = {
  usageBytes: getDiscoveryMemoryUsageBytes,
  childResidentBytes: getDiscoveryGpuChildMemoryUsageBytes,
  cancelMemoryPressure: cancelAnalysisMemoryPressure,
};

const BYTES_PER_MB = 1024 * 1024;

/**
 * Host-reported total physical memory in bytes, or `undefined` when the
 * `--allow-sys=systemMemoryInfo` permission is not granted.
 */
export function readHostTotalMemoryBytes(): number | undefined {
  try {
    const total = Deno.systemMemoryInfo().total;
    return Number.isFinite(total) && total > 0 ? total : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the analysis memory budget to send on `analyze_parallel`.
 *
 * Prefers an explicit `maxAnalysisMemoryMb` when it is `> 0`. Otherwise
 * converts `nativeBudgetBytes` to megabytes so a caller that only set the
 * RSS ceiling (GRQ `[inline-discovery-memory]`) still reaches Rust
 * `budget_mb` / `maxAnalysisMemoryMb` (GRQ #4138). When both are set the
 * tighter of the two is used.
 *
 * The result is then clamped to host-reported total memory: a budget larger
 * than the host (GRQ-26 computed 5.47 GB on a host reporting `totalMB=3457`)
 * must never be trusted verbatim.
 *
 * Returns `undefined` when no budget is configured, which keeps the field off
 * the wire entirely — Discovery treats an omitted `maxAnalysisMemoryMb` as
 * "no budget", so sending `0` would be wrong (it would starve the analysis
 * immediately rather than disable the limit).
 *
 * @param memoryConfig - Parsed memory options.
 * @param hostTotalBytes - Injectable host RAM (bytes). When omitted, reads
 *   {@link readHostTotalMemoryBytes}; a missing permission skips the clamp.
 * @param logger - Logger for the clamp warning.
 */
export function resolveAnalysisMemoryBudgetMb(
  memoryConfig: Pick<RequiredMemoryConfig, "maxAnalysisMemoryMb"> & {
    nativeBudgetBytes?: number;
  },
  hostTotalBytes?: number,
  logger: Logger = getLogger(),
): number | undefined {
  const candidates: number[] = [];
  const explicit = memoryConfig.maxAnalysisMemoryMb;
  if (Number.isFinite(explicit) && explicit > 0) {
    candidates.push(Math.floor(explicit));
  }
  const nativeBytes = memoryConfig.nativeBudgetBytes;
  if (
    Number.isFinite(nativeBytes) && nativeBytes !== undefined && nativeBytes > 0
  ) {
    candidates.push(Math.floor(nativeBytes / BYTES_PER_MB));
  }
  if (candidates.length === 0) {
    return undefined;
  }

  let budget = Math.min(...candidates);
  if (budget <= 0) {
    return undefined;
  }

  const hostBytes = hostTotalBytes ?? readHostTotalMemoryBytes();
  if (hostBytes !== undefined && hostBytes > 0) {
    const hostMb = Math.floor(hostBytes / BYTES_PER_MB);
    if (budget > hostMb) {
      logger.warn(
        `[DiscoveryMemory] Clamping analysis budget from ${budget}MB to ` +
          `host-reported ${hostMb}MB (never trust a budget larger than the host)`,
      );
      budget = hostMb;
    }
  }

  return budget > 0 ? budget : undefined;
}

/**
 * Pure decision: should the host ask Discovery to abort an in-flight analysis?
 *
 * The rule, in order:
 * 1. Monitoring disabled → never cancel (legacy behaviour, matches
 *    {@link shouldAbortOnHeapPressure}).
 * 2. A configured native (RSS) budget is exceeded → cancel, even when the V8
 *    fraction itself is healthy. This is the off-heap growth the host cannot
 *    otherwise see, and it is exactly what pushes an `evolveDir` run into OOM.
 * 3. Otherwise defer to the existing heap-guard rule so a worker-V8-only
 *    CRITICAL with off-heap headroom (Issue #3025) does **not** cancel a
 *    healthy analysis.
 */
export function shouldCancelAnalysisForMemoryPressure(
  sample: HeapGuardSample,
  memoryConfig: RequiredMemoryConfig,
): boolean {
  if (!memoryConfig.enabled) return false;
  if (
    memoryConfig.nativeBudgetBytes > 0 &&
    sample.rss > memoryConfig.nativeBudgetBytes
  ) {
    return true;
  }
  return shouldAbortOnHeapPressure(sample, memoryConfig);
}

/**
 * Formats the Discovery-reported allocator footprint for diagnostic logs.
 *
 * Returns `discovery=unavailable` when the FFI surface is missing so a stale
 * library shows up in the log rather than being mistaken for zero usage.
 */
export function formatDiscoveryMemoryUsage(
  bytes: number | undefined,
): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return "discovery=unavailable";
  }
  return `discovery=${(bytes / (1024 * 1024)).toFixed(0)}MB`;
}

/** Outcome of a {@link signalDiscoveryMemoryPressure} call. */
export interface DiscoveryMemoryPressureSignal {
  /** The heap/RSS sample the decision was made on. */
  readonly sample: HeapGuardSample;
  /** Whether the sample warranted cancelling an in-flight analysis. */
  readonly shouldCancel: boolean;
  /** Whether the cancellation actually reached Discovery over FFI. */
  readonly cancelled: boolean;
  /** Discovery-reported allocator footprint, when observable. */
  readonly usageBytes?: number;
}

/**
 * Samples host memory and, when the host is under genuine pressure, asks
 * NEAT-AI-Discovery to abort its in-flight analysis.
 *
 * Called from the evolve loop (the host isolate). `analyze_parallel` runs on a
 * native thread and does not block this isolate (Issue #4126). Discovery's
 * cancellation flag is process-wide, so this is the only way an in-flight
 * analysis can be stopped before it exhausts memory.
 *
 * Emits one grep-friendly `[DiscoveryMemory]` line per cancellation, carrying
 * the Discovery-reported usage bytes alongside the host heap/RSS numbers so
 * the two footprints can be compared in a single log entry. When the FFI
 * surface is unavailable the failure is reported explicitly rather than being
 * reported as a successful cancellation.
 */
export function signalDiscoveryMemoryPressure(
  memoryConfig: RequiredMemoryConfig,
  logger: Logger,
  deps?: DiscoveryAnalysisMemoryDeps,
  provider?: MemoryUsageProvider,
): DiscoveryMemoryPressureSignal {
  const ffi = deps ?? DEFAULT_DISCOVERY_ANALYSIS_MEMORY_DEPS;
  const hostSample = sampleHeapPressure(memoryConfig, provider);
  const reportedChildResident = memoryConfig.enabled
    ? ffi.childResidentBytes?.() ?? 0
    : 0;
  const childResident = Number.isFinite(reportedChildResident)
    ? Math.max(0, reportedChildResident)
    : 0;
  const sample = {
    ...hostSample,
    // Preserve the unknown-RSS fallback. Child memory is a lower bound,
    // not a replacement measurement for a missing host RSS sample.
    rss: hostSample.rss > 0 ? hostSample.rss + childResident : 0,
  };
  const childOverBudget = memoryConfig.enabled &&
    memoryConfig.nativeBudgetBytes > 0 &&
    childResident > memoryConfig.nativeBudgetBytes;
  const shouldCancel = childOverBudget ||
    shouldCancelAnalysisForMemoryPressure(sample, memoryConfig);
  if (!shouldCancel) {
    return { sample, shouldCancel: false, cancelled: false };
  }

  const usageBytes = ffi.usageBytes();
  const cancelled = ffi.cancelMemoryPressure();
  const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(0)}MB`;
  const state = `heap=${mb(sample.heapUsed)}/${mb(sample.heapTotal)} rss=${
    mb(sample.rss)
  } ${formatDiscoveryMemoryUsage(usageBytes)}`;

  if (cancelled) {
    logger.warn(
      `[DiscoveryMemory] Host memory pressure (${sample.pressureLevel}) — ` +
        `cancelled in-flight discovery analysis [${state}]`,
    );
  } else {
    logger.warn(
      `[DiscoveryMemory] Host memory pressure (${sample.pressureLevel}) but ` +
        `cancel_analysis_memory_pressure is unavailable — in-flight analysis ` +
        `will run to completion [${state}]`,
    );
  }

  return {
    sample,
    shouldCancel: true,
    cancelled,
    ...(usageBytes === undefined ? {} : { usageBytes }),
  };
}

/** How often the live guard samples memory while an analysis pass runs. */
export const DISCOVERY_MEMORY_GUARD_INTERVAL_MS = 1_000;

/** Outcome of {@link runAnalysisUnderMemoryGuard}. */
export interface GuardedAnalysis<T> {
  /** What the guarded pass returned. Discard it when `cancelled` is true. */
  readonly value: T;
  /**
   * True when memory pressure cancelled the pass while it ran. A cancelled
   * pass must contribute no candidates, whatever `value` holds.
   */
  readonly cancelled: boolean;
}

/** Seams for {@link runAnalysisUnderMemoryGuard}; tests inject fakes. */
export interface AnalysisMemoryGuardOptions {
  readonly logger?: Logger;
  readonly deps?: DiscoveryAnalysisMemoryDeps;
  readonly provider?: MemoryUsageProvider;
  readonly intervalMs?: number;
}

/**
 * Runs one analysis pass while sampling host plus isolated-child memory.
 *
 * The GPU analysis runs in a child process whose resident memory is not part
 * of host RSS, and the pass does not block this isolate, so the only live
 * place to notice combined pressure is a timer that fires while the pass is
 * awaited. Each tick calls {@link signalDiscoveryMemoryPressure}; the first
 * tick that decides to cancel marks the pass cancelled and signals Discovery
 * once. The timer is always cleared before this returns.
 */
export async function runAnalysisUnderMemoryGuard<T>(
  memoryConfig: RequiredMemoryConfig,
  run: () => Promise<T> | T,
  options: AnalysisMemoryGuardOptions = {},
): Promise<GuardedAnalysis<T>> {
  if (!memoryConfig.enabled) {
    return { value: await run(), cancelled: false };
  }
  const logger = options.logger ?? getLogger();
  let cancelled = false;
  const timer = setInterval(() => {
    if (cancelled) return;
    try {
      const signal = signalDiscoveryMemoryPressure(
        memoryConfig,
        logger,
        options.deps,
        options.provider,
      );
      if (signal.shouldCancel) cancelled = true;
    } catch (error) {
      logger.warn(
        `[DiscoveryMemory] memory guard sample failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }, options.intervalMs ?? DISCOVERY_MEMORY_GUARD_INTERVAL_MS);
  try {
    const value = await run();
    return { value, cancelled };
  } finally {
    clearInterval(timer);
  }
}
