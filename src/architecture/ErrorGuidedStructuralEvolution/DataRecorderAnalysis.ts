/**
 * Analysis phase logic for the DataRecorder.
 *
 * Extracts the analysis retry loop from the DataRecorder's recordFiles method
 * to keep individual modules under ~500 lines.
 */

import { blue, yellow } from "@std/fmt/colors";
import { format } from "@std/fmt/duration";
import type { NeatConfig } from "@config/NeatConfig.ts";
import type { DiscoverResult } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import type {
  CandidateHarmfulNeuron,
  CandidateNeuron,
  CandidateSquash,
  CandidateSynapse,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { DiscoveryPerformanceStats } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryPerformance.ts";
import { shouldLogDiscovery } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryPerformance.ts";
import type { PhaseDiagnostics } from "@architecture/ErrorGuidedStructuralEvolution/PhaseDiagnostics.ts";
import { isHeapCritical } from "@architecture/ErrorGuidedStructuralEvolution/AnalysisHeapGuard.ts";
import { formatDiscoveryMemoryUsage } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryAnalysisMemory.ts";
import { getDiscoveryMemoryUsageBytes } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import { getLogger } from "@utils/Logger.ts";

/**
 * Signature for the parallel analysis driver. Exposed so tests can inject a
 * stubbed implementation that never resolves (Issue #2420).
 *
 * `chunkDeadlineMs` is the per-chunk deadline the loop computed for this
 * chunk, or `undefined` when no per-chunk budget applies. The driver forwards
 * it to its fallback analyses so they are bounded by the chunk budget too
 * (Issue #4141).
 */
export type ParallelAnalysisFn = (
  ctx: AnalysisLoopContext,
  discoverStructure: DiscoverStructure,
  perfStats: DiscoveryPerformanceStats,
  phaseDiagnostics: PhaseDiagnostics,
  newFocusList: number[],
  chunkDeadlineMs: number | undefined,
) => Promise<[
  CandidateNeuron[] | undefined,
  CandidateSynapse[] | undefined,
  CandidateSynapse | undefined,
  CandidateSquash[] | undefined,
  CandidateHarmfulNeuron[] | undefined,
]>;

/**
 * Default grace in milliseconds added to `perChunkMaxMs` before the
 * mid-flight timeout fires (Issue #2420). A small amount of slack avoids
 * racing the budget in normal operation.
 */
const DEFAULT_PER_CHUNK_GRACE_MS = 1_000;

/**
 * Minimum number of completed chunks before the per-chunk stall guard may
 * fire (Issue #2513). The first Rust FFI chunk pays for parquet loading,
 * GPU initialisation, and module dispatch warm-up; a single overshoot here
 * is expected, not a real stall. Allowing a slow first chunk to be
 * amortised against a fast second chunk avoids tearing down the retry loop
 * after evaluating only one chunk's worth of neurons.
 */
const STALL_WARMUP_MIN_COMPLETED_CHUNKS = 2;

/**
 * Maximum multiple of `perChunkMaxMs` a warm-up chunk may overrun before the
 * stall guard trips anyway (GRQ #4067). Without this bound the first two
 * chunks could run for hours (2h57m on GRQ-25, 13m47s on GRQ-22) while still
 * logging "within warm-up window … continuing".
 */
export const STALL_WARMUP_MAX_OVERSHOOT_MULTIPLE = 5;

/**
 * Decision for a per-chunk overshoot that still falls inside the warm-up
 * window (GRQ #4067). Extracted so the bound and remaining-budget gate are
 * unit-testable without driving the full analysis loop.
 */
export function decideWarmUpOvershoot(args: {
  readonly chunkElapsedMs: number;
  readonly perChunkMaxMs: number;
  readonly completedChunks: number;
  readonly totalChunks: number;
  readonly remainingDeadlineMs: number;
  readonly warmUpMinChunks?: number;
  readonly warmUpMaxMultiple?: number;
}): {
  readonly continue: boolean;
  readonly allowanceMs: number;
  readonly remainingChunks: number;
  readonly minNeededForRestMs: number;
  readonly reason:
    | "within_allowance"
    | "over_allowance"
    | "insufficient_remaining";
} {
  const warmUpMin = args.warmUpMinChunks ?? STALL_WARMUP_MIN_COMPLETED_CHUNKS;
  const multiple = args.warmUpMaxMultiple ??
    STALL_WARMUP_MAX_OVERSHOOT_MULTIPLE;
  const allowanceMs = Math.max(0, args.perChunkMaxMs) * Math.max(1, multiple);
  const remainingChunks = Math.max(0, args.totalChunks - args.completedChunks);
  const minNeededForRestMs = Math.max(0, args.perChunkMaxMs) * remainingChunks;

  // Outside the warm-up window this helper is not consulted; callers still
  // get a stable shape if they ask.
  if (args.completedChunks >= warmUpMin) {
    return {
      continue: false,
      allowanceMs,
      remainingChunks,
      minNeededForRestMs,
      reason: "over_allowance",
    };
  }

  if (args.chunkElapsedMs > allowanceMs) {
    return {
      continue: false,
      allowanceMs,
      remainingChunks,
      minNeededForRestMs,
      reason: "over_allowance",
    };
  }

  if (
    remainingChunks > 0 &&
    args.remainingDeadlineMs < minNeededForRestMs
  ) {
    return {
      continue: false,
      allowanceMs,
      remainingChunks,
      minNeededForRestMs,
      reason: "insufficient_remaining",
    };
  }

  return {
    continue: true,
    allowanceMs,
    remainingChunks,
    minNeededForRestMs,
    reason: "within_allowance",
  };
}

/**
 * Race budget in milliseconds for work that must not outlast the analysis
 * deadline (Issue #4280), for four callers: the non-native (fallback) parallel
 * analysis of one chunk, focus selection, the native-path squash analysis, and
 * the native combined analysis. The last three pass `perChunkMaxMs` of 0.
 *
 * Two bounds can end the race, and the earlier one wins: the per-chunk cap
 * `perChunkMaxMs + grace`, and the analysis deadline `remainingDeadlineMs +
 * grace`. A bound takes part only when it is set: the per-chunk cap needs
 * `perChunkMaxMs > 0`, and the deadline needs a finite `remainingDeadlineMs`.
 * The deadline always applies, so a slow squash or harmful-neuron analysis
 * cannot keep discovery from answering after its deadline, even when
 * `perChunkMaxMs` is 0.
 *
 * Returns the smaller candidate, floored at `1` so an already-expired deadline
 * with zero grace still races and fires at once. Returns `0` only when neither
 * bound applies, which means the analysis runs without a race.
 */
export function analysisRaceBudgetMs(
  perChunkMaxMs: number,
  graceMs: number,
  remainingDeadlineMs: number,
): number {
  const grace = Math.max(0, graceMs);
  const candidates: number[] = [];
  if (perChunkMaxMs > 0) candidates.push(perChunkMaxMs + grace);
  if (Number.isFinite(remainingDeadlineMs)) {
    candidates.push(Math.max(0, remainingDeadlineMs) + grace);
  }
  return candidates.length === 0 ? 0 : Math.max(1, Math.min(...candidates));
}

/**
 * Races `promise` against a timer of `budgetMs` and says which won. The timer
 * is cleared in `finally`, so it is also cleared when `promise` rejects, and a
 * rejection that comes before the timer propagates unchanged (Issue #4280).
 * The caller owns the abandoned promise after a timeout. A `budgetMs` of 0
 * means no race: it awaits `promise` alone.
 */
async function raceBudget<T>(
  promise: Promise<T>,
  budgetMs: number,
): Promise<{ kind: "ok"; value: T } | { kind: "timeout" }> {
  if (budgetMs <= 0) return { kind: "ok", value: await promise };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then((value) => ({ kind: "ok" as const, value })),
      new Promise<{ kind: "timeout" }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: "timeout" }), budgetMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Deadline forwarded to a squash or harmful-neuron analysis (Issue #4280): the
 * earlier of the chunk deadline and the analysis deadline, or `undefined` when
 * that is not finite.
 */
function analysisDeadlineFor(
  chunkDeadlineMs: number | undefined,
  timeoutTS: number,
): number | undefined {
  const deadline = Math.min(chunkDeadlineMs ?? Infinity, timeoutTS);
  return Number.isFinite(deadline) ? deadline : undefined;
}

/**
 * Returns a one-line diagnostic of the current Deno heap / RSS state.
 *
 * Used to annotate the throughput-stall abort log so future occurrences
 * can be correlated with memory pressure (Issue #2513). Falls back to an
 * "unavailable" marker when `Deno.memoryUsage()` is not present (e.g.
 * non-Deno test runners).
 *
 * Issue #3432: the line also carries Discovery's own allocator footprint
 * (`discovery_memory_usage_bytes`). Deno's numbers cover V8 and process RSS
 * but say nothing about how much of that belongs to the Rust analysis, so
 * without this the host cannot tell an analysis-driven spike from a V8 one.
 *
 * @param discoveryUsageBytes - Discovery-reported allocator bytes; defaults to
 *   a passive FFI read that reports `unavailable` when discovery is not loaded.
 */
export function formatStallMemoryDiagnostics(
  discoveryUsageBytes: number | undefined = getDiscoveryMemoryUsageBytes(),
): string {
  const discovery = formatDiscoveryMemoryUsage(discoveryUsageBytes);
  // Deno.memoryUsage may be unavailable when this module is loaded under a
  // non-Deno runtime. Guard the lookup so the diagnostic stays a
  // best-effort annotation rather than a hard dependency.
  const memFn = (globalThis as { Deno?: { memoryUsage?: () => unknown } })
    ?.Deno?.memoryUsage;
  if (typeof memFn !== "function") {
    return `heap=unavailable rss=unavailable ${discovery}`;
  }
  try {
    const mem = memFn() as {
      rss?: number;
      heapUsed?: number;
      heapTotal?: number;
      external?: number;
    };
    const mb = (b: number | undefined) =>
      typeof b === "number" && Number.isFinite(b)
        ? `${(b / (1024 * 1024)).toFixed(0)}MB`
        : "?";
    return `heap=${mb(mem.heapUsed)}/${mb(mem.heapTotal)} rss=${
      mb(mem.rss)
    } external=${mb(mem.external)} ${discovery}`;
  } catch {
    return `heap=unavailable rss=unavailable ${discovery}`;
  }
}

/**
 * Context required by the analysis loop, provided by the DataRecorder.
 */
export interface AnalysisLoopContext {
  readonly ID: string;
  readonly config: NeatConfig;
  readonly discoveryMaxNeurons: number;
  readonly costOfGrowth: number;
  /**
   * Maximum number of neurons submitted to one Rust combined-analysis FFI
   * call. The analysis loop splits the focus list into chunks of at most this
   * size. Values <= 0 or >= focus list length submit the whole list at once
   * (Issue #2380).
   */
  readonly analysisChunkSize: number;
  /**
   * Maximum milliseconds a single Rust combined-analysis chunk may take
   * before the analysis loop stops submitting further chunks and skips the
   * remaining retry iterations for this discovery cycle (Issue #2380). Set
   * to 0 to disable the stall guard.
   */
  readonly perChunkMaxMs: number;
  /**
   * Optional grace added to `perChunkMaxMs` when constructing the mid-flight
   * timeout race against `runParallelAnalysis` (Issue #2420). Defaults to
   * {@link DEFAULT_PER_CHUNK_GRACE_MS}.
   */
  readonly perChunkGraceMs?: number;
  /** Current analysis deadline timestamp in ms. */
  getTimeoutTS(): number;
  /** Refresh the analysis timeout on the DiscoverStructure instance. */
  refreshAnalysisTimeout(discoverStructure: DiscoverStructure): void;
  /**
   * Optional clock injection for deterministic tests (Issue #2380). Defaults
   * to Date.now. Production code should not set this.
   */
  readonly now?: () => number;
  /**
   * Optional override for the parallel analysis driver (Issue #2420). Tests
   * can inject a stubbed implementation (e.g. one that never resolves) to
   * exercise the mid-flight timeout path. Production code should not set
   * this.
   */
  readonly runParallelAnalysis?: ParallelAnalysisFn;
  /**
   * Optional probe for the in-loop heap-critical guard (Issue #2735).
   * Defaults to sampling the real heap via `isHeapCritical(config.memory)`.
   * Tests that exercise unrelated loop behaviour (stall guard, chunking)
   * inject `() => false` so the small test process's naturally high
   * `heapUsed/heapTotal` ratio does not trip the guard. Production code
   * should not set this.
   */
  readonly heapCriticalProbe?: () => boolean;
  /**
   * Degrade-and-continue signal (Issue #3296). When `true`, the extension
   * boundary degraded the analysis footprint under CRITICAL heap pressure
   * instead of aborting. In that case the in-loop heap guard must let the first
   * (retryAttempt 0) minimal-footprint pass run to completion rather than
   * aborting immediately — otherwise the degraded run would still abort to zero
   * candidates. Subsequent iterations honour the guard normally.
   */
  readonly degradedFirstPass?: boolean;
}

/**
 * Split a focus list into chunks of at most `chunkSize` neurons.
 *
 * `chunkSize <= 0` returns a single chunk containing the whole list
 * (chunking disabled). This is exported for tests (Issue #2380).
 */
export function chunkFocusList(
  focusList: readonly number[],
  chunkSize: number,
): number[][] {
  if (focusList.length === 0) return [];
  if (!Number.isFinite(chunkSize) || chunkSize <= 0) {
    return [Array.from(focusList)];
  }
  const size = Math.max(1, Math.floor(chunkSize));
  const chunks: number[][] = [];
  for (let i = 0; i < focusList.length; i += size) {
    chunks.push(Array.from(focusList.slice(i, i + size)));
  }
  return chunks;
}

function classifyCandidateTag(
  _gain: number,
  comment?: string,
): "CANDIDATE" | "FALLBACK" | "SPLIT-ERROR" {
  const normalised = typeof comment === "string"
    ? comment.trim().toLowerCase()
    : "";
  if (normalised.includes("split-error")) return "SPLIT-ERROR";
  if (normalised.includes("fallback")) return "FALLBACK";
  return "CANDIDATE";
}

function formatGainPct(gain: number): string {
  const pct = gain * 100;
  const sign = pct >= 0 ? "+" : "";
  return `${sign}${pct.toFixed(4)}%`;
}

function logCandidate(
  discoveryID: string,
  scope: "SYNAPSE" | "NEURON" | "HARMFUL-SYNAPSE" | "HARMFUL-NEURON",
  from: string | number,
  to: string | number,
  gain: number,
  improved: number,
  total: number,
  comment?: string,
): void {
  const tag = classifyCandidateTag(gain, comment);
  const commentText = comment ? ` comment=${JSON.stringify(comment)}` : "";
  getLogger().info(
    `Discovery ${blue(discoveryID)} ${scope} ${tag} ${from} -> ${to} expected=${
      formatGainPct(gain)
    } improved=${improved}/${total}${commentText}`,
  );
}

function countFallbackCandidates<
  T extends { expectedCreatureScoreGain: number; comment?: string },
>(
  candidates: T[] | undefined,
): number {
  return (candidates ?? []).filter((c) =>
    classifyCandidateTag(c.expectedCreatureScoreGain, c.comment) ===
      "FALLBACK"
  ).length;
}

/**
 * Logs candidate details for helpful synapses, neurons, and harmful entries.
 */
function logAllCandidates(
  discoveryID: string,
  addHelpfulSynapse: CandidateSynapse[] | undefined,
  addHelpfulNeurons: CandidateNeuron[] | undefined,
  removeHarmfulSynapse: CandidateSynapse | undefined,
  removeHarmfulNeurons: CandidateHarmfulNeuron[] | undefined,
): void {
  for (const candidate of addHelpfulSynapse ?? []) {
    logCandidate(
      discoveryID,
      "SYNAPSE",
      candidate.fromNeuronUuid,
      candidate.toNeuronUuid,
      candidate.expectedCreatureScoreGain,
      candidate.improvedCount,
      candidate.totalCount,
      candidate.comment,
    );
  }
  for (const candidate of addHelpfulNeurons ?? []) {
    logCandidate(
      discoveryID,
      "NEURON",
      candidate.fromNeuronUuid,
      candidate.toNeuronUuid,
      candidate.expectedCreatureScoreGain,
      candidate.improvedCount,
      candidate.totalCount,
      candidate.comment,
    );
  }
  if (removeHarmfulSynapse) {
    logCandidate(
      discoveryID,
      "HARMFUL-SYNAPSE",
      removeHarmfulSynapse.fromNeuronUuid,
      removeHarmfulSynapse.toNeuronUuid,
      removeHarmfulSynapse.expectedCreatureScoreGain,
      removeHarmfulSynapse.improvedCount,
      removeHarmfulSynapse.totalCount,
      removeHarmfulSynapse.comment,
    );
  }
  for (const candidate of removeHarmfulNeurons ?? []) {
    logCandidate(
      discoveryID,
      "HARMFUL-NEURON",
      candidate.neuronUuid,
      candidate.neuronUuid,
      candidate.expectedCreatureScoreGain,
      candidate.sampleCount,
      candidate.sampleCount,
      candidate.comment,
    );
  }
}

/**
 * Runs the analysis retry loop, selecting focus neurons and analysing them
 * for candidate mutations until time expires or no new neurons remain.
 *
 * Modifies `perfStats` in place and returns the accumulated DiscoverResult fields.
 */
export async function runAnalysisLoop(
  ctx: AnalysisLoopContext,
  discoverStructure: DiscoverStructure,
  perfStats: DiscoveryPerformanceStats,
  phaseDiagnostics: PhaseDiagnostics,
): Promise<DiscoverResult> {
  const { config, ID } = ctx;

  const discoverResult: DiscoverResult = {
    ID,
    addHelpfulSynapses: undefined,
    addHelpfulNeurons: undefined,
    coordinatedStructuralCandidates: undefined,
    removeHarmfulSynapse: undefined,
    removeHarmfulNeurons: undefined,
    removalCandidates: undefined,
    candidateSquashes: undefined,
  };

  // Track attempted neurons to avoid re-analyzing the same ones
  const attemptedNeurons = new Set<number>();
  let retryAttempt = 0;
  const maxRetries = 10; // Reasonable limit to prevent infinite loops
  const now = ctx.now ?? Date.now;

  // Retry loop: try different neurons if no candidates found and time remains
  // Sequential execution is intentional - we check results after each attempt
  const analysisPhaseStartTime = now();
  const heapCritical = ctx.heapCriticalProbe ??
    (() => isHeapCritical(config.memory));
  let stalledFlag = false;
  let heapAbortedFlag = false;
  let skippedNoNeuronsFlag = false;
  let deadlineCutFirstPassFlag = false;
  // Chunks submitted to the native combined analysis, and how many of those
  // came back with a result. A chunk the native library refused (GPU off or
  // unavailable, missing wire uuid, failure) returns `undefined`.
  let chunksSubmitted = 0;
  let chunksWithNativeResult = 0;
  // The same counts for the first pass alone, so a pass where some chunks were
  // refused natively is not reported as having run to its end.
  let firstPassChunksSubmitted = 0;
  let firstPassChunksWithNativeResult = 0;
  while (retryAttempt <= maxRetries) {
    // Issue #2735: in-loop heap guard. The extension-boundary guard
    // (Issue #2594) only samples heap once, before analysis starts. With a
    // large layered seed the per-chunk squash analysis allocates aggressively
    // (Issue #2642), so heap can climb back to CRITICAL across retry
    // iterations and fatally OOM the worker. Sample at the top of each
    // iteration and abort gracefully with whatever candidates we have rather
    // than pressing on into OOM.
    if (heapCritical()) {
      // #3296: degrade-and-continue. When the boundary degraded into a
      // minimal-footprint pass, run the first (retryAttempt 0) pass to a
      // genuine completion instead of aborting to zero candidates. Only the
      // first pass is spared; later iterations honour the guard so a run that
      // stays CRITICAL still bails out with whatever candidates it found.
      if (ctx.degradedFirstPass && retryAttempt === 0) {
        getLogger().warn(
          `[Neat] Discovery ${
            blue(ID)
          } heap CRITICAL at degraded analysis start — running one minimal-footprint pass to completion [${formatStallMemoryDiagnostics()}] (#3296)`,
        );
      } else {
        heapAbortedFlag = true;
        getLogger().warn(
          `[Neat] Discovery ${
            blue(ID)
          } analysis aborted: heap CRITICAL during analysis loop after ${attemptedNeurons.size} neuron(s) [${formatStallMemoryDiagnostics()}]`,
        );
        break;
      }
    }
    // Allow callers (especially tests) to explicitly skip the analysis phase by
    // setting discoveryMaxNeurons to 0. This keeps record/flush coverage (FFI)
    // while avoiding long-running Rust analysis on GPU-backed machines.
    if (ctx.discoveryMaxNeurons <= 0) {
      if (shouldLogDiscovery(config)) {
        getLogger().info(
          `Discovery ${
            blue(ID)
          } skipping analysis phase because discoveryMaxNeurons <= 0`,
        );
      }
      skippedNoNeuronsFlag = true;
      break;
    }
    const focusSelectStart = now();
    // Issue #4280: focus selection can wait on native ranking whose promise
    // never settles, so it is raced against the analysis deadline plus grace
    // like the chunk analysis. The abandoned selection is still tracked by
    // `withDataResources`, so the bounded cleanup in `DataRecorder.runCleanup`
    // drains it. A rejection before the timer fires propagates unchanged.
    const focusGraceMs = ctx.perChunkGraceMs ?? DEFAULT_PER_CHUNK_GRACE_MS;
    const focusBudgetMs = analysisRaceBudgetMs(
      0,
      focusGraceMs,
      ctx.getTimeoutTS() - now(),
    );
    const selection = discoverStructure.selectNeuronsWeightedByError(
      ctx.discoveryMaxNeurons,
      ctx.costOfGrowth,
      retryAttempt > 0 ? retryAttempt : undefined,
    );
    // deno-lint-ignore no-await-in-loop
    const focusRace = await raceBudget(selection, focusBudgetMs);
    if (focusRace.kind === "timeout") {
      selection.catch((error: unknown) => {
        getLogger().warn(
          `[Neat] Discovery ${
            blue(ID)
          } abandoned focus selection later failed: ${String(error)}`,
        );
      });
      perfStats.focusSelectionTime += now() - focusSelectStart;
      getLogger().warn(
        `[Neat] Discovery ${blue(ID)} focus selection still running ${
          format(focusBudgetMs, { ignoreZero: true })
        } after it started, past the analysis deadline + grace ${
          format(Math.max(0, focusGraceMs), { ignoreZero: true })
        }; abandoning it and answering with the candidates found so far (Issue #4280)`,
      );
      if (retryAttempt === 0) deadlineCutFirstPassFlag = true;
      break;
    }
    const focusList: number[] = focusRace.value;
    perfStats.focusSelectionTime += now() - focusSelectStart;

    // Filter out neurons we've already tried
    const newFocusList = focusList.filter((uuid) =>
      !attemptedNeurons.has(uuid)
    );

    if (shouldLogDiscovery(config)) {
      const selectTime = now() - focusSelectStart;
      const retryMsg = retryAttempt > 0
        ? ` (retry ${retryAttempt}, ${attemptedNeurons.size} already tried)`
        : "";
      getLogger().info(
        `Discovery ${blue(ID)} selected ${
          yellow(newFocusList.length.toString())
        } focus neuron${newFocusList.length === 1 ? "" : "s"} in ${
          yellow(format(selectTime, { ignoreZero: true }))
        }${retryMsg}`,
      );
    }

    // Issue #3074: surface the diversity-floor weight concentration so a
    // plateaued network (one neuron dominating the roulette) is visible in the
    // normal discovery logs, not only in focus-selection.json.
    if (shouldLogDiscovery(config)) {
      const ratio = discoverStructure.getLastFocusSelection()
        ?.weightConcentrationRatio;
      if (ratio !== undefined) {
        getLogger().info(
          `Discovery ${blue(ID)} focus weight concentration ratio ${
            ratio.toFixed(4)
          }${ratio >= 0.5 ? " ⚠️ high (plateau risk)" : ""}`,
        );
      }
    }

    // Mark these neurons as attempted
    newFocusList.forEach((uuid) => attemptedNeurons.add(uuid));
    perfStats.neuronsAnalyzed += newFocusList.length;

    // If we have no new neurons to try, stop retrying
    if (newFocusList.length === 0) {
      if (shouldLogDiscovery(config)) {
        getLogger().info(
          `Discovery ${
            blue(ID)
          } no new neurons to analyze, stopping retry loop`,
        );
      }
      break;
    }

    // Chunk the focus list so each Rust combined-analysis FFI call is
    // bounded in scope. This allows the loop to log per-chunk elapsed time,
    // detect stalls, and bail out before the full analysis budget is burned
    // on a single slow call (Issue #2380).
    const chunks = chunkFocusList(newFocusList, ctx.analysisChunkSize);
    // Defence-in-depth wall-clock cap for this analysis iteration: regardless
    // of individual chunk behaviour, never spend more than
    // `perChunkMaxMs * chunks.length` on chunk processing for one retry
    // iteration (Issue #2420). Prevents a single slow FFI call from burning
    // the entire discovery cycle before the per-chunk check fires.
    let iterationStart = now();
    let iterationCapMs = ctx.perChunkMaxMs > 0
      ? ctx.perChunkMaxMs * chunks.length
      : 0;
    let chunkIdx = 0;
    let iterationStalled = false;
    let iterationHeapAborted = false;
    // Track completed chunks and cumulative chunk time for the warm-up
    // gate and rate-of-change check (Issue #2513). A "completed" chunk is
    // one whose Rust FFI call returned (whether fast or slow) — chunks
    // that timed out mid-flight are not counted, so a hung FFI on chunk 1
    // still aborts via the timeout path.
    let completedChunks = 0;
    let totalChunkElapsedMs = 0;
    for (const chunk of chunks) {
      chunkIdx++;
      // Issue #2735: in-loop heap guard, per chunk. Each chunk's combined
      // analysis plus squash analysis allocates aggressively (Issue #2642),
      // so heap can cross CRITICAL part-way through a multi-chunk iteration.
      // Stop submitting further chunks and return the partial result instead
      // of OOMing the worker.
      // #3296: on the degraded first pass, let the first (minimal-footprint)
      // chunk run so the iteration reaches a genuine completion instead of
      // aborting to zero candidates. Degraded focus breadth is small, so this
      // is typically the only chunk; any later chunk still honours the guard.
      const spareForDegradedPass = ctx.degradedFirstPass === true &&
        retryAttempt === 0 && chunkIdx === 1;
      if (heapCritical() && !spareForDegradedPass) {
        iterationHeapAborted = true;
        getLogger().warn(
          `[Neat] Discovery ${
            blue(ID)
          } analysis aborted: heap CRITICAL during analysis loop before chunk ${chunkIdx}/${chunks.length} [${formatStallMemoryDiagnostics()}]`,
        );
        break;
      }
      // Defence-in-depth: check cumulative wall-clock before submitting each
      // new chunk (Issue #2420). If earlier chunks have already burned the
      // overall budget, stop — the per-chunk check below would only fire
      // after yet another slow call returns.
      //
      // Issue #2513: do not enforce the iteration cap during warm-up — a
      // single slow warm-up chunk must not block subsequent chunks from
      // running so the warm-up cost can be amortised.
      if (
        iterationCapMs > 0 &&
        completedChunks >= STALL_WARMUP_MIN_COMPLETED_CHUNKS
      ) {
        const iterationElapsed = now() - iterationStart;
        if (iterationElapsed >= iterationCapMs) {
          if (shouldLogDiscovery(config)) {
            getLogger().info(
              `Discovery ${
                blue(ID)
              } aborting remaining chunks before chunk ${chunkIdx}/${chunks.length}: iteration wall-clock ${
                yellow(format(iterationElapsed, { ignoreZero: true }))
              } exceeds cap ${
                yellow(format(iterationCapMs, { ignoreZero: true }))
              } (perChunkMaxMs * chunks)`,
            );
          }
          iterationStalled = true;
          break;
        }
      }
      const chunkStart = now();
      // Issue #2501: tighten the deadline forwarded to Rust per chunk so a
      // single FFI call cannot burn far more than its budget. JS cannot cancel
      // the native work, so the Rust-side deadline is the only mechanism that
      // actually bounds a chunk's wall-clock. We add a small grace so
      // well-behaved chunks finish without being clipped.
      const chunkGraceMs = Math.max(
        0,
        ctx.perChunkGraceMs ?? DEFAULT_PER_CHUNK_GRACE_MS,
      );
      const chunkDeadlineMs = ctx.perChunkMaxMs > 0
        ? chunkStart + ctx.perChunkMaxMs + chunkGraceMs
        : undefined;
      // Chunks run strictly in order: each chunk's analysis must finish before
      // the next one starts, so this await is intentionally sequential.
      const combinedPromise = discoverStructure.ensureRustCombinedAnalysis(
        chunk,
        true, // includeSynapse
        true, // includeNeuron
        chunkDeadlineMs,
      );
      // Issue #4280: the native call gets `chunkDeadlineMs`, but a promise that
      // never settles would still hold the loop. Race it against the analysis
      // deadline plus grace only, not the per-chunk cap: the native call
      // already stops at the per-chunk deadline, and racing at the same instant
      // would clip a well-behaved return. The abandoned promise stays tracked
      // by `combinedAnalysisTail`, which the bounded cleanup drains.
      const combinedBudgetMs = analysisRaceBudgetMs(
        0,
        chunkGraceMs,
        ctx.getTimeoutTS() - now(),
      );
      // deno-lint-ignore no-await-in-loop
      const combinedRace = await raceBudget(combinedPromise, combinedBudgetMs);
      if (combinedRace.kind === "timeout") {
        combinedPromise.catch((error: unknown) => {
          getLogger().warn(
            `[Neat] Discovery ${
              blue(ID)
            } abandoned native combined analysis later failed: ${
              String(error)
            }`,
          );
        });
        perfStats.rustCombinedAnalysisTime += now() - chunkStart;
        getLogger().warn(
          `[Neat] Discovery ${
            blue(ID)
          } native combined analysis still running ${
            format(combinedBudgetMs, { ignoreZero: true })
          } after it started on chunk ${chunkIdx}/${chunks.length}, past the analysis deadline + grace ${
            format(chunkGraceMs, { ignoreZero: true })
          }; abandoning it and answering with the candidates found so far (Issue #4280)`,
        );
        iterationStalled = true;
        break;
      }
      const combinedResult = combinedRace.value;
      const chunkElapsed = now() - chunkStart;
      perfStats.rustCombinedAnalysisTime += chunkElapsed;
      chunksSubmitted++;
      if (retryAttempt === 0) firstPassChunksSubmitted++;
      if (combinedResult) {
        chunksWithNativeResult++;
        if (retryAttempt === 0) {
          firstPassChunksWithNativeResult++;
          // The native call stops at its own deadline and still reports
          // success with partial results, so a returned result is not proof
          // the chunk was fully analysed.
          if (combinedResult.truncated) deadlineCutFirstPassFlag = true;
        }
        ctx.refreshAnalysisTimeout(discoverStructure);
      }

      if (shouldLogDiscovery(config)) {
        const gpuInfo = describeGpuUsage(combinedResult);
        getLogger().info(
          `Discovery ${
            blue(ID)
          } rust combined analysis chunk ${chunkIdx}/${chunks.length} (${chunk.length} neuron${
            chunk.length === 1 ? "" : "s"
          }) in ${
            yellow(format(chunkElapsed, { ignoreZero: true }))
          }${gpuInfo}`,
        );
      }

      phaseDiagnostics.enterPhase("analysis_parallel");
      let addHelpfulNeurons: CandidateNeuron[] | undefined;
      let coordinatedStructuralCandidates:
        | import("./CoordinatedStructuralCandidate.ts").CoordinatedStructuralCandidate[]
        | undefined;
      let addHelpfulSynapse: CandidateSynapse[] | undefined;
      let removeHarmfulSynapse: CandidateSynapse | undefined;
      let removeHarmfulNeurons: CandidateHarmfulNeuron[] | undefined;
      let candidateSquashes: CandidateSquash[] | undefined;
      let squashTimedOut = false;

      const parallelStartTime = now();
      // Map the first call's outcome rather than issuing a second native
      // analysis: a failed chunk is not re-run without the per-chunk deadline
      // (Issue #4141). Mapping is synchronous, so there is nothing to await.
      const candidateBundle = discoverStructure
        .mapRustAnalysisCandidates(combinedResult, chunk);
      const candidateCollectionTime = now() - parallelStartTime;

      if (candidateBundle) {
        phaseDiagnostics.enterPhase("analysis_loop");
        addHelpfulSynapse = candidateBundle.helpfulSynapses;
        removeHarmfulSynapse = candidateBundle.harmfulSynapse;
        addHelpfulNeurons = candidateBundle.helpfulNeurons;
        coordinatedStructuralCandidates =
          candidateBundle.coordinatedStructuralCandidates;
        ctx.refreshAnalysisTimeout(discoverStructure);

        // Issue #2642: Drop the cached raw Rust analysis buffer now that
        // candidates have been mapped out of it. The squash-analysis step
        // below allocates aggressively (parquet records per focus neuron,
        // activation traces, derivative maps), so releasing the prior
        // chunk's full {helpful/harmful synapses + helpful neurons +
        // diagnostics} payload here lets V8 reclaim it before squash
        // allocates. Mapping in `mapRustAnalysisCandidates` already
        // produced fresh `CandidateSynapse` / `CandidateNeuron` copies, so
        // the bundle is independent of the cache.
        discoverStructure.releaseCombinedRustAnalysisCache();

        if (shouldLogDiscovery(config)) {
          const helpfulSynapseCount = addHelpfulSynapse?.length ?? 0;
          const helpfulNeuronCount = addHelpfulNeurons?.length ?? 0;
          const coordinatedCount = coordinatedStructuralCandidates?.length ?? 0;
          const harmfulSynapseCount = removeHarmfulSynapse ? 1 : 0;
          const fallbackSynapses = countFallbackCandidates(addHelpfulSynapse);
          const fallbackNeurons = countFallbackCandidates(addHelpfulNeurons);

          const synapseMeta = candidateBundle.synapseMetadata;
          const neuronMeta = candidateBundle.neuronMetadata;
          const synapseMetaText = synapseMeta
            ? `, synapse meta: found=${synapseMeta.candidatesFound} returned=${synapseMeta.candidatesReturned}`
            : "";
          const neuronMetaText = neuronMeta
            ? `, neuron meta: found=${neuronMeta.candidatesFound} returned=${neuronMeta.candidatesReturned}`
            : "";

          getLogger().info(
            `Discovery ${blue(ID)} candidate collection ${
              yellow(format(candidateCollectionTime, {
                ignoreZero: true,
              }))
            } helpful synapses: ${helpfulSynapseCount} (fallback ${fallbackSynapses}), helpful neurons: ${helpfulNeuronCount} (fallback ${fallbackNeurons}), coordinated-structural: ${coordinatedCount}, harmful synapse removals: ${harmfulSynapseCount}${synapseMetaText}${neuronMetaText}`,
          );

          logAllCandidates(
            ID,
            addHelpfulSynapse,
            addHelpfulNeurons,
            removeHarmfulSynapse,
            undefined,
          );
        }

        const squashStartTime = now();
        // Issue #2483: Drain harmful neurons that the squash analyser
        // detects above MAX_REASONABLE_SQUASH_ERROR — they used to be only
        // logged, leaving the bad neuron in place to break WASM
        // compilation downstream. Now they feed into removeHarmfulNeurons.
        const squashHarmfulSink: CandidateHarmfulNeuron[] = [];
        // Issue #4280: the squash analysis loads records per neuron, so a read
        // that never settles would hold the whole request. Race it against the
        // analysis deadline plus grace, like focus selection. A rejection
        // before the timer fires propagates unchanged.
        const squashBudgetMs = analysisRaceBudgetMs(
          0,
          chunkGraceMs,
          ctx.getTimeoutTS() - now(),
        );
        // The analysis deadline, not the per-chunk one: the native combined
        // analysis has already used up the chunk's budget, so squash would
        // otherwise stop at once on GPU hosts. A squash the deadline stops
        // returns without the cut neurons' candidates, so it reports the cut
        // and the outcome names it rather than claiming `completed`.
        let squashDeadlineCut = false;
        const squashPromise = discoverStructure.analyzeSelectedNeuronsSquashes(
          chunk,
          squashHarmfulSink,
          undefined,
          analysisDeadlineFor(undefined, ctx.getTimeoutTS()),
          () => {
            squashDeadlineCut = true;
          },
        );
        // deno-lint-ignore no-await-in-loop
        const squashRace = await raceBudget(squashPromise, squashBudgetMs);
        if (squashRace.kind === "timeout") {
          squashPromise.catch((error: unknown) => {
            getLogger().warn(
              `[Neat] Discovery ${
                blue(ID)
              } abandoned squash analysis later failed: ${String(error)}`,
            );
          });
          getLogger().warn(
            `[Neat] Discovery ${blue(ID)} squash analysis still running ${
              format(squashBudgetMs, { ignoreZero: true })
            } after it started on chunk ${chunkIdx}/${chunks.length}, past the analysis deadline + grace ${
              format(Math.max(0, chunkGraceMs), { ignoreZero: true })
            }; abandoning it and answering with the candidates found so far (Issue #4280)`,
          );
          candidateSquashes = undefined;
          squashTimedOut = true;
          // Keep going to `accumulateResults` so the native candidates
          // already mapped for this chunk are not lost.
          iterationStalled = true;
        } else {
          candidateSquashes = squashRace.value;
          if (squashDeadlineCut) {
            if (retryAttempt === 0) deadlineCutFirstPassFlag = true;
            if (shouldLogDiscovery(config)) {
              getLogger().info(
                `Discovery ${
                  blue(ID)
                } squash analysis on chunk ${chunkIdx}/${chunks.length} stopped at the analysis deadline before every neuron was analysed (Issue #4280)`,
              );
            }
          }
        }
        if (!squashTimedOut && squashHarmfulSink.length > 0) {
          removeHarmfulNeurons = removeHarmfulNeurons
            ? [...removeHarmfulNeurons, ...squashHarmfulSink]
            : squashHarmfulSink;
        }
        ctx.refreshAnalysisTimeout(discoverStructure);
        const squashTime = now() - squashStartTime;
        perfStats.squashAnalysisTime += squashTime;
        if (shouldLogDiscovery(config)) {
          logSquashResults(ID, squashTime, candidateSquashes);
        }
      } else {
        const analysisFn: ParallelAnalysisFn = ctx.runParallelAnalysis ??
          runParallelAnalysis;
        // Race the parallel analysis against the race budget so a hung or
        // slow driver cannot burn the whole analysis cycle or keep discovery
        // from answering past its deadline (Issue #4280). The budget is the
        // per-chunk cap when set, and the analysis deadline in every case. This
        // gives up on the in-flight Promise but does not cancel any native Rust
        // work already executing — JS cannot interrupt it, though the event loop
        // stays free (Issue #4126). Abandoned squash and harmful-neuron work
        // stops at its next neuron through the deadline forwarded in
        // runParallelAnalysis. The race is a structural defence for async
        // drivers (and for tests) and ensures we stop submitting further chunks
        // even when the stall guard below can't observe the chunk (Issue #2420).
        const graceMs = ctx.perChunkGraceMs ?? DEFAULT_PER_CHUNK_GRACE_MS;
        const remainingDeadlineMs = ctx.getTimeoutTS() - now();
        const budgetMs = analysisRaceBudgetMs(
          ctx.perChunkMaxMs,
          graceMs,
          remainingDeadlineMs,
        );
        type AnalysisTuple = [
          CandidateNeuron[] | undefined,
          CandidateSynapse[] | undefined,
          CandidateSynapse | undefined,
          CandidateSquash[] | undefined,
          CandidateHarmfulNeuron[] | undefined,
        ];
        let analysisResults: AnalysisTuple | undefined;
        let timedOut = false;
        const analysisPromise = analysisFn(
          ctx,
          discoverStructure,
          perfStats,
          phaseDiagnostics,
          chunk,
          chunkDeadlineMs,
        );
        if (budgetMs > 0) {
          // Ensure unhandled rejection from a detached analysis promise is
          // swallowed after a timeout — we intentionally stop awaiting it.
          analysisPromise.catch(() => {});
          // deno-lint-ignore no-await-in-loop
          const raceResult = await raceBudget(analysisPromise, budgetMs);
          if (raceResult.kind === "timeout") {
            timedOut = true;
            if (shouldLogDiscovery(config)) {
              // The per-chunk cap is the binding bound when it is set and does
              // not exceed the remaining deadline (ties go to the cap).
              const perChunkBinding = ctx.perChunkMaxMs > 0 &&
                (!Number.isFinite(remainingDeadlineMs) ||
                  ctx.perChunkMaxMs <= Math.max(0, remainingDeadlineMs));
              const graceText = yellow(
                format(Math.max(0, graceMs), { ignoreZero: true }),
              );
              const reason = perChunkBinding
                ? `analysis exceeded per-chunk budget ${
                  yellow(format(ctx.perChunkMaxMs, { ignoreZero: true }))
                } + grace ${graceText}`
                : `analysis deadline reached, + grace ${graceText}`;
              getLogger().info(
                `Discovery ${
                  blue(ID)
                } chunk ${chunkIdx}/${chunks.length} aborted mid-flight after ${
                  yellow(format(budgetMs, { ignoreZero: true }))
                } (${reason})`,
              );
            }
          } else {
            analysisResults = raceResult.value;
          }
        } else {
          // deno-lint-ignore no-await-in-loop
          analysisResults = await analysisPromise;
        }

        if (timedOut) {
          iterationStalled = true;
          break;
        }

        phaseDiagnostics.enterPhase("analysis_loop");
        [
          addHelpfulNeurons,
          addHelpfulSynapse,
          removeHarmfulSynapse,
          candidateSquashes,
          removeHarmfulNeurons,
        ] = analysisResults!;

        if (shouldLogDiscovery(config)) {
          logAllCandidates(
            ID,
            addHelpfulSynapse,
            addHelpfulNeurons,
            removeHarmfulSynapse,
            removeHarmfulNeurons,
          );
        }
      }

      accumulateResults(
        discoverResult,
        addHelpfulNeurons,
        coordinatedStructuralCandidates,
        addHelpfulSynapse,
        removeHarmfulSynapse,
        candidateSquashes,
        removeHarmfulNeurons,
      );

      // Issue #2642: Drop the per-chunk Rust analysis result buffer as soon
      // as candidates have been accumulated. Without this release the cache
      // holds the previous chunk's helpful/harmful synapse and neuron arrays
      // (plus diagnostics) until the next chunk's `ensureRustCombinedAnalysis`
      // overwrites them, so peak heap is roughly two chunks' worth of
      // analysis result. Releasing here lets V8 reclaim the prior chunk's
      // buffer before the next FFI call allocates its own, which materially
      // lowers the chance of tripping the `MemoryMonitor` CRITICAL
      // threshold at the extension boundary.
      discoverStructure.releaseCombinedRustAnalysisCache();

      // The squash analysis was abandoned past the deadline: stop here, so no
      // further chunk waits on the same stuck record reads (Issue #4280).
      if (squashTimedOut) break;

      // The chunk completed (the Rust FFI call returned). Record it for
      // the warm-up gate and rate-of-change check (Issue #2513).
      completedChunks++;
      totalChunkElapsedMs += chunkElapsed;
      // When the warm-up window has just closed, re-anchor the iteration
      // wall-clock cap so warm-up time is not counted against subsequent
      // chunks. The defence-in-depth cap then bounds only post-warm-up
      // work (Issue #2513).
      if (completedChunks === STALL_WARMUP_MIN_COMPLETED_CHUNKS) {
        iterationStart = now();
        iterationCapMs = ctx.perChunkMaxMs > 0
          ? ctx.perChunkMaxMs * Math.max(1, chunks.length - completedChunks)
          : 0;
      }

      // Adaptive early-exit: if the Rust FFI chunk stalled beyond the
      // per-chunk budget, stop submitting further chunks for this cycle
      // (Issue #2380). Throughput is effectively zero so additional chunks
      // would likely consume the rest of the budget without returning.
      //
      // Issue #2513: defer the per-chunk stall guard until a warm-up
      // budget has been spent (a minimum of two completed chunks) and
      // confirm sustained slowness via a rate-of-change check on the
      // average per-chunk elapsed. The first Rust FFI chunk pays for
      // parquet loading, GPU initialisation, and module dispatch warm-up,
      // so a single-chunk overshoot here is expected, not a real stall.
      if (ctx.perChunkMaxMs > 0 && chunkElapsed >= ctx.perChunkMaxMs) {
        if (completedChunks < STALL_WARMUP_MIN_COMPLETED_CHUNKS) {
          // Warm-up (Issue #2513 / GRQ #4067): allow a bounded overshoot so
          // cold-start cost can be amortised, but never unlimited — and never
          // when the remaining deadline cannot cover the leftover chunks.
          const remainingDeadlineMs = Math.max(0, ctx.getTimeoutTS() - now());
          const decision = decideWarmUpOvershoot({
            chunkElapsedMs: chunkElapsed,
            perChunkMaxMs: ctx.perChunkMaxMs,
            completedChunks,
            totalChunks: chunks.length,
            remainingDeadlineMs,
          });
          if (shouldLogDiscovery(config)) {
            getLogger().info(
              `Discovery ${
                blue(ID)
              } rust combined analysis chunk ${chunkIdx}/${chunks.length} exceeded per-chunk budget ${
                yellow(format(ctx.perChunkMaxMs, { ignoreZero: true }))
              } (elapsed ${
                yellow(format(chunkElapsed, { ignoreZero: true }))
              }); within warm-up window (${completedChunks}/${STALL_WARMUP_MIN_COMPLETED_CHUNKS} chunks completed), remaining=${
                yellow(format(remainingDeadlineMs, { ignoreZero: true }))
              }, allowance=${
                yellow(format(decision.allowanceMs, { ignoreZero: true }))
              } (${STALL_WARMUP_MAX_OVERSHOOT_MULTIPLE}×), need_for_rest=${
                yellow(
                  format(decision.minNeededForRestMs, { ignoreZero: true }),
                )
              } → ${
                decision.continue
                  ? "continuing"
                  : `aborting (${decision.reason})`
              }`,
            );
          }
          if (!decision.continue) {
            iterationStalled = true;
            break;
          }
        } else {
          // Past warm-up: rate-of-change check. Only trip if the average
          // per-chunk elapsed across all completed chunks still exceeds the
          // budget — a slow first chunk amortised by faster ones must not
          // abort the loop.
          const avgChunkMs = totalChunkElapsedMs / completedChunks;
          if (avgChunkMs >= ctx.perChunkMaxMs) {
            if (shouldLogDiscovery(config)) {
              getLogger().info(
                `Discovery ${
                  blue(ID)
                } rust combined analysis chunk ${chunkIdx}/${chunks.length} exceeded per-chunk budget ${
                  yellow(format(ctx.perChunkMaxMs, { ignoreZero: true }))
                } (elapsed ${
                  yellow(format(chunkElapsed, { ignoreZero: true }))
                }, avg ${
                  yellow(format(avgChunkMs, { ignoreZero: true }))
                } over ${completedChunks} chunks); aborting remaining chunks`,
              );
            }
            iterationStalled = true;
            break;
          }
          // Slow chunk amortised by earlier fast chunks — keep going.
          if (shouldLogDiscovery(config)) {
            getLogger().info(
              `Discovery ${
                blue(ID)
              } rust combined analysis chunk ${chunkIdx}/${chunks.length} exceeded per-chunk budget ${
                yellow(format(ctx.perChunkMaxMs, { ignoreZero: true }))
              } (elapsed ${
                yellow(format(chunkElapsed, { ignoreZero: true }))
              }) but average ${
                yellow(format(avgChunkMs, { ignoreZero: true }))
              } over ${completedChunks} chunks remains within budget; continuing`,
            );
          }
        }
      }

      // Overall deadline check between chunks so we don't start a new chunk
      // when there is effectively no budget remaining.
      //
      // Issue #2312 (GRQ): exhausting the overall deadline is NOT a throughput
      // stall — it is normal budget exhaustion. Conflating the two caused the
      // "analysis throughput stalled after evaluating N neuron(s)" line to fire
      // whenever the warm-up chunk consumed most of the budget, even when the
      // warm-up gate (#2513) and rate-of-change guard correctly chose to keep
      // going. Just break the inner loop here and let the outer loop's
      // deadline check route to the proper "analysis timeout reached" log.
      const chunkTimeRemaining = ctx.getTimeoutTS() - now();
      if (chunkTimeRemaining <= 0) {
        // The first pass never submitted the rest of its focus list: the
        // search was cut short by the budget, not run to its end. Later retry
        // passes are best-effort extras, so running out of time in one is the
        // normal end of the loop.
        if (retryAttempt === 0 && chunkIdx < chunks.length) {
          deadlineCutFirstPassFlag = true;
        }
        break;
      }
    }

    // Check if we found any candidates
    const foundCandidates = Boolean(
      discoverResult.addHelpfulSynapses ||
        discoverResult.addHelpfulNeurons ||
        discoverResult.coordinatedStructuralCandidates ||
        discoverResult.removeHarmfulSynapse ||
        discoverResult.removeHarmfulNeurons ||
        discoverResult.candidateSquashes,
    );
    if (foundCandidates && shouldLogDiscovery(config)) {
      getLogger().info(
        `Discovery ${
          blue(ID)
        } accumulated candidate updates; continuing search while time remains.`,
      );
    }

    if (iterationHeapAborted) {
      heapAbortedFlag = true;
      break;
    }

    if (iterationStalled) {
      stalledFlag = true;
      if (shouldLogDiscovery(config)) {
        // Issue #2513: attach heap/RSS state to the abort log so future
        // occurrences can be correlated with memory pressure.
        getLogger().info(
          `Discovery ${
            blue(ID)
          } analysis throughput stalled after evaluating ${attemptedNeurons.size} neuron(s); aborting retry loop [${formatStallMemoryDiagnostics()}]`,
        );
      }
      break;
    }

    const timeRemaining = ctx.getTimeoutTS() - now();
    if (timeRemaining <= 0) {
      if (shouldLogDiscovery(config)) {
        getLogger().info(
          `Discovery ${
            blue(ID)
          } analysis timeout reached after evaluating ${attemptedNeurons.size} neuron(s)`,
        );
      }
      break;
    }

    perfStats.retryAttempts = retryAttempt;
    retryAttempt++;
    if (shouldLogDiscovery(config)) {
      getLogger().info(
        `Discovery ${blue(ID)} retrying with different neurons (${
          yellow(format(timeRemaining, { ignoreZero: true }))
        } remaining, retry ${retryAttempt})`,
      );
    }
  }
  perfStats.analysisPhaseTime = now() - analysisPhaseStartTime;
  // Surface throughput stall so callers can inspect after the loop returns.
  perfStats.analysisStalled = stalledFlag;
  // Surface the in-loop heap abort (Issue #2735) so callers can distinguish a
  // graceful memory-pressure bail-out from normal completion.
  perfStats.analysisHeapAborted = heapAbortedFlag;
  // Record why the loop ended. `completed` is reserved for a loop that reached
  // its normal end; every early exit or refused native analysis is named so a
  // caller never mistakes a cut-short pass for a genuine empty search.
  discoverResult.analysisOutcome = heapAbortedFlag
    ? "heap-aborted"
    : stalledFlag
    ? "stalled"
    : deadlineCutFirstPassFlag
    ? "analysis-timeout"
    : skippedNoNeuronsFlag
    ? "skipped-max-neurons"
    : chunksSubmitted > 0 && chunksWithNativeResult === 0
    ? "native-analysis-unavailable"
    : firstPassChunksWithNativeResult < firstPassChunksSubmitted
    ? "native-analysis-partial"
    : "completed";

  // Collect low-impact removal candidates from Rust focus ranking
  const removalCandidates = discoverStructure.getRemovalCandidates();
  if (removalCandidates && removalCandidates.length > 0) {
    discoverResult.removalCandidates = removalCandidates;
    if (shouldLogDiscovery(config)) {
      getLogger().info(
        `Discovery ${blue(ID)} found ${
          yellow(removalCandidates.length.toString())
        } low-impact removal candidate${
          removalCandidates.length === 1 ? "" : "s"
        }`,
      );
    }
  }

  return discoverResult;
}

/**
 * Renders a short suffix describing which scopes used the GPU for a combined
 * analysis result. Used for per-chunk logging (Issue #2380).
 */
function describeGpuUsage(
  combinedResult:
    | import("./RustDiscovery.ts").RustAnalyzeAllResult
    | undefined,
): string {
  if (!combinedResult) return "";
  const synapseGpu = combinedResult.synapse?.gpuUsed;
  const neuronGpu = combinedResult.neuron?.gpuUsed;
  if (synapseGpu === undefined && neuronGpu === undefined) return "";
  const parts: string[] = [];
  if (synapseGpu !== undefined) {
    parts.push(`synapse=${synapseGpu ? "gpu" : "cpu"}`);
  }
  if (neuronGpu !== undefined) {
    parts.push(`neuron=${neuronGpu ? "gpu" : "cpu"}`);
  }
  return ` [${parts.join(" ")}]`;
}

function logSquashResults(
  discoveryID: string,
  squashTime: number,
  candidateSquashes: CandidateSquash[] | undefined,
): void {
  const squashCount = candidateSquashes?.length ?? 0;
  let squashSummaryText = "";
  if (squashCount > 0 && candidateSquashes) {
    const squashSummary = candidateSquashes.map((candidate) => {
      return `${candidate.neuronUuid} ${candidate.previousSquash} -> ${candidate.squash} expected: ${
        (candidate.expectedCreatureScoreGain * 100).toFixed(1)
      }% error: ${candidate.currentError.toFixed(4)} -> ${
        candidate.improvedError.toFixed(4)
      }`;
    });
    squashSummaryText = `, Summary: ${squashSummary.join(",")}`;
  }
  getLogger().info(
    `Discovery ${blue(discoveryID)} analyze squashes time ${
      yellow(format(squashTime, { ignoreZero: true }))
    } found ${squashCount} candidate${
      squashCount === 1 ? "" : "s"
    }${squashSummaryText}`,
  );
}

async function runParallelAnalysis(
  ctx: AnalysisLoopContext,
  discoverStructure: DiscoverStructure,
  perfStats: DiscoveryPerformanceStats,
  phaseDiagnostics: PhaseDiagnostics,
  newFocusList: number[],
  chunkDeadlineMs: number | undefined,
): Promise<[
  CandidateNeuron[] | undefined,
  CandidateSynapse[] | undefined,
  CandidateSynapse | undefined,
  CandidateSquash[] | undefined,
  CandidateHarmfulNeuron[] | undefined,
]> {
  const { config, ID } = ctx;
  // Issue #4280: bound the squash and harmful-neuron analyses by the same
  // deadline as the race, so abandoned work stops at its next neuron.
  const analysisDeadlineMs = analysisDeadlineFor(
    chunkDeadlineMs,
    ctx.getTimeoutTS(),
  );

  const runAnalysisPhase = <T>(
    label: string,
    executor: () => Promise<T>,
  ): Promise<T> => {
    const stopTracking = phaseDiagnostics.startParallelPhase(label);
    return executor()
      .finally(() => {
        stopTracking();
      });
  };

  const neuronPromise = runAnalysisPhase(
    "analyze_neurons",
    async () => {
      const neuronAnalyzeStart = Date.now();
      const helpfulNeurons = await discoverStructure
        .analyzeMissingNeurons(newFocusList, chunkDeadlineMs);
      ctx.refreshAnalysisTimeout(discoverStructure);
      const neuronAnalyzeTime = Date.now() - neuronAnalyzeStart;
      perfStats.neuronAnalysisTime += neuronAnalyzeTime;
      if (shouldLogDiscovery(config)) {
        getLogger().info(
          `Discovery ${blue(ID)} analyze neurons time ${
            yellow(format(neuronAnalyzeTime, { ignoreZero: true }))
          } found ${
            helpfulNeurons ? helpfulNeurons.length : 0
          } neuron candidates`,
        );
      }
      return helpfulNeurons;
    },
  );

  const synapsePromise = runAnalysisPhase(
    "analyze_helpful",
    async () => {
      const analyzeStartTime = Date.now();
      const helpfulSynapses = await discoverStructure
        .analyzeSelectedNeurons(newFocusList, chunkDeadlineMs);
      ctx.refreshAnalysisTimeout(discoverStructure);
      const analyzeTime = Date.now() - analyzeStartTime;
      perfStats.synapseAnalysisTime += analyzeTime;
      if (shouldLogDiscovery(config)) {
        getLogger().info(
          `Discovery ${blue(ID)} analyze synapses time ${
            yellow(format(analyzeTime, { ignoreZero: true }))
          } found ${helpfulSynapses ? helpfulSynapses.length : 0} candidate${
            helpfulSynapses && helpfulSynapses.length === 1 ? "" : "s"
          }`,
        );
      }
      return helpfulSynapses;
    },
  );

  const harmfulPromise = runAnalysisPhase(
    "analyze_harmful",
    async () => {
      const harmfulStartTime = Date.now();
      const harmfulSynapse = await discoverStructure
        .analyzeSelectedNeuronsForRemoval(newFocusList, chunkDeadlineMs);
      ctx.refreshAnalysisTimeout(discoverStructure);
      const harmfulTime = Date.now() - harmfulStartTime;
      perfStats.harmfulSynapseAnalysisTime += harmfulTime;
      if (shouldLogDiscovery(config)) {
        getLogger().info(
          `Discovery ${blue(ID)} analyze harmful time ${
            yellow(format(harmfulTime, { ignoreZero: true }))
          } found ${harmfulSynapse ? 1 : 0} candidates`,
        );
      }
      return harmfulSynapse;
    },
  );

  const squashPromise = runAnalysisPhase(
    "analyze_squash",
    async () => {
      const squashStartTime = Date.now();
      const squashes = await discoverStructure
        .analyzeSelectedNeuronsSquashes(
          newFocusList,
          undefined,
          undefined,
          analysisDeadlineMs,
        );
      ctx.refreshAnalysisTimeout(discoverStructure);
      const squashTime = Date.now() - squashStartTime;
      perfStats.squashAnalysisTime += squashTime;
      if (shouldLogDiscovery(config)) {
        logSquashResults(ID, squashTime, squashes);
      }
      return squashes;
    },
  );

  const harmfulNeuronPromise = runAnalysisPhase(
    "analyze_harmful_neurons",
    async () => {
      const harmfulNeuronStartTime = Date.now();
      const harmfulNeurons = await discoverStructure
        .analyzeSelectedNeuronsForHarmfulRemoval(
          newFocusList,
          undefined,
          analysisDeadlineMs,
        );
      ctx.refreshAnalysisTimeout(discoverStructure);
      const harmfulNeuronTime = Date.now() - harmfulNeuronStartTime;
      perfStats.harmfulNeuronAnalysisTime += harmfulNeuronTime;
      if (shouldLogDiscovery(config)) {
        const harmfulNeuronCount = harmfulNeurons ? harmfulNeurons.length : 0;
        getLogger().info(
          `Discovery ${blue(ID)} analyze harmful neurons time ${
            yellow(format(harmfulNeuronTime, { ignoreZero: true }))
          } found ${harmfulNeuronCount} candidate${
            harmfulNeuronCount === 1 ? "" : "s"
          }`,
        );
      }
      return harmfulNeurons;
    },
  );

  const analysisPromises: [
    Promise<CandidateNeuron[] | undefined>,
    Promise<CandidateSynapse[] | undefined>,
    Promise<CandidateSynapse | undefined>,
    Promise<CandidateSquash[] | undefined>,
    Promise<CandidateHarmfulNeuron[] | undefined>,
  ] = [
    neuronPromise,
    synapsePromise,
    harmfulPromise,
    squashPromise,
    harmfulNeuronPromise,
  ];
  return await Promise.all(analysisPromises);
}

function accumulateResults(
  discoverResult: DiscoverResult,
  addHelpfulNeurons: CandidateNeuron[] | undefined,
  coordinatedStructuralCandidates:
    | import("./CoordinatedStructuralCandidate.ts").CoordinatedStructuralCandidate[]
    | undefined,
  addHelpfulSynapse: CandidateSynapse[] | undefined,
  removeHarmfulSynapse: CandidateSynapse | undefined,
  candidateSquashes: CandidateSquash[] | undefined,
  removeHarmfulNeurons: CandidateHarmfulNeuron[] | undefined,
): void {
  if (addHelpfulNeurons && addHelpfulNeurons.length > 0) {
    discoverResult.addHelpfulNeurons = [
      ...(discoverResult.addHelpfulNeurons ?? []),
      ...addHelpfulNeurons,
    ];
  }
  if (
    coordinatedStructuralCandidates &&
    coordinatedStructuralCandidates.length > 0
  ) {
    discoverResult.coordinatedStructuralCandidates = [
      ...(discoverResult.coordinatedStructuralCandidates ?? []),
      ...coordinatedStructuralCandidates,
    ];
  }
  if (addHelpfulSynapse && addHelpfulSynapse.length > 0) {
    discoverResult.addHelpfulSynapses = [
      ...(discoverResult.addHelpfulSynapses ?? []),
      ...addHelpfulSynapse,
    ];
  }
  if (removeHarmfulSynapse && !discoverResult.removeHarmfulSynapse) {
    discoverResult.removeHarmfulSynapse = removeHarmfulSynapse;
  }
  if (candidateSquashes && candidateSquashes.length > 0) {
    discoverResult.candidateSquashes = [
      ...(discoverResult.candidateSquashes ?? []),
      ...candidateSquashes,
    ];
  }
  if (removeHarmfulNeurons && removeHarmfulNeurons.length > 0) {
    discoverResult.removeHarmfulNeurons = [
      ...(discoverResult.removeHarmfulNeurons ?? []),
      ...removeHarmfulNeurons,
    ];
  }
}
