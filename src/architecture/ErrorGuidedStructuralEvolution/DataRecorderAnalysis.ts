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
import type { NeuronFindings } from "@architecture/ErrorGuidedStructuralEvolution/NeuronAnalysis.ts";
import type { DiscoveryPerformanceStats } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryPerformance.ts";
import { shouldLogDiscovery } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryPerformance.ts";
import type { PhaseDiagnostics } from "@architecture/ErrorGuidedStructuralEvolution/PhaseDiagnostics.ts";
import { isHeapCritical } from "@architecture/ErrorGuidedStructuralEvolution/AnalysisHeapGuard.ts";
import { formatDiscoveryMemoryUsage } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryAnalysisMemory.ts";
import { getDiscoveryMemoryUsageBytes } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import { getLogger } from "@utils/Logger.ts";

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
 * deadline (Issue #4280): focus selection, the neuron analysis and the squash
 * analysis. Only a squash analysis that has no neuron analysis before it, which
 * would have used up the chunk's budget, passes a `perChunkMaxMs` above 0.
 *
 * Two bounds can end the race, and the earlier one wins: the per-chunk cap
 * `perChunkMaxMs + grace`, and the analysis deadline `remainingDeadlineMs +
 * grace`. A bound takes part only when it is set: the per-chunk cap needs
 * `perChunkMaxMs > 0`, and the deadline needs a finite `remainingDeadlineMs`.
 * The deadline always applies, so a slow squash analysis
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
 * Deadline forwarded to a squash analysis (Issue #4280): the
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
   * timeout races of a chunk's analyses (Issue #2420). Defaults to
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
  candidates: T[],
): number {
  return candidates.filter((c) =>
    classifyCandidateTag(c.expectedCreatureScoreGain, c.comment) ===
      "FALLBACK"
  ).length;
}

/** Logs how much a neuron analysis found, and every candidate. */
function logFindings(discoveryID: string, findings: NeuronFindings): void {
  const {
    helpfulSynapses = [],
    helpfulNeurons = [],
    coordinatedStructuralCandidates = [],
    harmfulSynapse,
    synapses,
    neurons,
  } = findings;
  const counts = [
    `helpful synapses: ${helpfulSynapses.length} (fallback ${
      countFallbackCandidates(helpfulSynapses)
    })`,
    `helpful neurons: ${helpfulNeurons.length} (fallback ${
      countFallbackCandidates(helpfulNeurons)
    })`,
    `coordinated-structural: ${coordinatedStructuralCandidates.length}`,
    `harmful synapse removals: ${harmfulSynapse ? 1 : 0}`,
  ];
  if (synapses?.candidatesFound !== undefined) {
    counts.push(
      `synapse meta: found=${synapses.candidatesFound} returned=${synapses.candidatesReturned}`,
    );
  }
  if (neurons?.candidatesFound !== undefined) {
    counts.push(
      `neuron meta: found=${neurons.candidatesFound} returned=${neurons.candidatesReturned}`,
    );
  }
  getLogger().info(
    `Discovery ${blue(discoveryID)} candidate collection ${counts.join(", ")}`,
  );

  const log = (
    scope: "SYNAPSE" | "NEURON" | "HARMFUL-SYNAPSE",
    candidate: CandidateSynapse | CandidateNeuron,
  ) =>
    logCandidate(
      discoveryID,
      scope,
      candidate.fromNeuronUuid,
      candidate.toNeuronUuid,
      candidate.expectedCreatureScoreGain,
      candidate.improvedCount,
      candidate.totalCount,
      candidate.comment,
    );
  for (const candidate of helpfulSynapses) log("SYNAPSE", candidate);
  for (const candidate of helpfulNeurons) log("NEURON", candidate);
  if (harmfulSynapse) log("HARMFUL-SYNAPSE", harmfulSynapse);
}

function logHarmfulNeurons(
  discoveryID: string,
  harmfulNeurons: CandidateHarmfulNeuron[],
): void {
  for (const candidate of harmfulNeurons) {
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
      const analysisPromise = discoverStructure.analyseSelectedNeurons(
        chunk,
        chunkDeadlineMs,
      );
      // Issue #4280: the native call gets `chunkDeadlineMs`, but a promise that
      // never settles would still hold the loop. Race it against the analysis
      // deadline plus grace only, not the per-chunk cap: the native call
      // already stops at the per-chunk deadline, and racing at the same instant
      // would clip a well-behaved return. The bounded cleanup waits for the
      // abandoned call.
      const analysisBudgetMs = analysisRaceBudgetMs(
        0,
        chunkGraceMs,
        ctx.getTimeoutTS() - now(),
      );
      // deno-lint-ignore no-await-in-loop
      const analysisRace = await raceBudget(analysisPromise, analysisBudgetMs);
      if (analysisRace.kind === "timeout") {
        perfStats.rustCombinedAnalysisTime += now() - chunkStart;
        getLogger().warn(
          `[Neat] Discovery ${
            blue(ID)
          } native combined analysis still running ${
            format(analysisBudgetMs, { ignoreZero: true })
          } after it started on chunk ${chunkIdx}/${chunks.length}, past the analysis deadline + grace ${
            format(chunkGraceMs, { ignoreZero: true })
          }; abandoning it and answering with the candidates found so far (Issue #4280)`,
        );
        iterationStalled = true;
        break;
      }
      const findings = analysisRace.value;
      const chunkElapsed = now() - chunkStart;
      perfStats.rustCombinedAnalysisTime += chunkElapsed;
      chunksSubmitted++;
      if (retryAttempt === 0) firstPassChunksSubmitted++;
      if (findings) {
        chunksWithNativeResult++;
        if (retryAttempt === 0) {
          firstPassChunksWithNativeResult++;
          // The native call stops at its own deadline and still answers with
          // what it found, so an answer is no proof that it looked at every
          // neuron.
          if (findings.cutShort) deadlineCutFirstPassFlag = true;
        }
        ctx.refreshAnalysisTimeout(discoverStructure);
      }

      if (shouldLogDiscovery(config)) {
        getLogger().info(
          `Discovery ${
            blue(ID)
          } rust combined analysis chunk ${chunkIdx}/${chunks.length} (${chunk.length} neuron${
            chunk.length === 1 ? "" : "s"
          }) in ${yellow(format(chunkElapsed, { ignoreZero: true }))}${
            describeGpuUsage(findings)
          }`,
        );
        if (findings) logFindings(ID, findings);
      }

      // Activation functions are looked at in either case, since that needs no
      // GPU. A finished neuron analysis has used up the chunk's budget, so
      // there only the analysis deadline counts. A squash analysis that the
      // deadline stops lacks the candidates of the neurons it did not reach, so
      // it reports the cut, and the outcome names it rather than claiming
      // `completed`.
      phaseDiagnostics.enterPhase("analysis_squash");
      const squashStartTime = now();
      const harmfulNeurons: CandidateHarmfulNeuron[] = [];
      let squashDeadlineCut = false;
      const squashPromise = discoverStructure.analyzeSelectedNeuronsSquashes(
        chunk,
        harmfulNeurons,
        analysisDeadlineFor(
          findings ? undefined : chunkDeadlineMs,
          ctx.getTimeoutTS(),
        ),
        () => {
          squashDeadlineCut = true;
        },
      );
      const squashBudgetMs = analysisRaceBudgetMs(
        findings ? 0 : ctx.perChunkMaxMs,
        chunkGraceMs,
        ctx.getTimeoutTS() - now(),
      );
      // deno-lint-ignore no-await-in-loop
      const squashRace = await raceBudget(squashPromise, squashBudgetMs);
      const squashTimedOut = squashRace.kind === "timeout";
      let candidateSquashes: CandidateSquash[] | undefined;
      if (squashTimedOut) {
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
          } after it started on chunk ${chunkIdx}/${chunks.length}, past its budget + grace ${
            format(chunkGraceMs, { ignoreZero: true })
          }; abandoning it and answering with the candidates found so far (Issue #4280)`,
        );
        iterationStalled = true;
      } else {
        candidateSquashes = squashRace.value;
        if (squashDeadlineCut) {
          if (findings && retryAttempt === 0) deadlineCutFirstPassFlag = true;
          if (shouldLogDiscovery(config)) {
            getLogger().info(
              `Discovery ${
                blue(ID)
              } squash analysis on chunk ${chunkIdx}/${chunks.length} stopped at the analysis deadline before every neuron was analysed (Issue #4280)`,
            );
          }
        }
      }
      ctx.refreshAnalysisTimeout(discoverStructure);
      const squashTime = now() - squashStartTime;
      perfStats.squashAnalysisTime += squashTime;
      if (shouldLogDiscovery(config)) {
        logSquashResults(ID, squashTime, candidateSquashes);
        if (!squashTimedOut) logHarmfulNeurons(ID, harmfulNeurons);
      }
      phaseDiagnostics.enterPhase("analysis_loop");

      // What was found is kept, also when the squash analysis was abandoned.
      accumulateResults(
        discoverResult,
        findings,
        candidateSquashes,
        squashTimedOut ? [] : harmfulNeurons,
      );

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
 * Renders a short suffix describing which halves of a neuron analysis used the
 * GPU. Used for per-chunk logging (Issue #2380).
 */
function describeGpuUsage(findings: NeuronFindings | undefined): string {
  const synapseGpu = findings?.synapses?.gpuUsed;
  const neuronGpu = findings?.neurons?.gpuUsed;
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

function accumulateResults(
  result: DiscoverResult,
  findings: NeuronFindings | undefined,
  candidateSquashes: CandidateSquash[] | undefined,
  harmfulNeurons: CandidateHarmfulNeuron[],
): void {
  const append = <T>(all: T[] | undefined, more: T[] | undefined) =>
    more?.length ? [...(all ?? []), ...more] : all;
  result.addHelpfulNeurons = append(
    result.addHelpfulNeurons,
    findings?.helpfulNeurons,
  );
  result.coordinatedStructuralCandidates = append(
    result.coordinatedStructuralCandidates,
    findings?.coordinatedStructuralCandidates,
  );
  result.addHelpfulSynapses = append(
    result.addHelpfulSynapses,
    findings?.helpfulSynapses,
  );
  result.removeHarmfulSynapse ??= findings?.harmfulSynapse;
  result.candidateSquashes = append(
    result.candidateSquashes,
    candidateSquashes,
  );
  result.removeHarmfulNeurons = append(
    result.removeHarmfulNeurons,
    harmfulNeurons,
  );
}
