/**
 * Analysis phase methods for DiscoverStructure.
 *
 * Extends DiscoverStructureRecording with all neuron/synapse analysis,
 * squash analysis, harmful removal analysis, and Rust analysis cache
 * integration.
 */

import type {
  CandidateAnalysisBundle,
  CandidateHarmfulNeuron,
  CandidateNeuron,
  CandidateSquash,
  CandidateSynapse,
  DiscoverRecord,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import type {
  RustAnalyzeAllResult,
  RustCandidateNeuron,
  RustCandidateSynapse,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import {
  collectRustAnalysisCandidates as collectRustAnalysisCandidatesImpl,
  filterTopNeuronCandidates,
  mapRustCandidate as mapRustCandidateImpl,
  mapRustNeuronCandidate as mapRustNeuronCandidateImpl,
  tryRustHarmfulCandidates,
  tryRustHelpfulNeurons,
  tryRustHelpfulSynapses,
  upsertDiscovery,
  upsertNeuronDiscovery,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverAnalysis.ts";
import {
  ensureRustCombinedAnalysis as ensureRustCombinedAnalysisImpl,
  readRustCombinedAnalysis as readRustCombinedAnalysisImpl,
} from "@architecture/ErrorGuidedStructuralEvolution/RustAnalysisCache.ts";
import {
  analyzeSelectedNeuronsForHarmfulRemoval as analyzeHarmfulNeuronsImpl,
  findCandidateSquash as findCandidateSquashImpl,
  type RemoveNeuronGainEstimator,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverSquashAnalysis.ts";
import { runTracedNeuronAnalysis } from "@architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts";
import { assert } from "@std/assert";
import type { NeuronErrorInfo } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import {
  focusSelectionKey,
  listViableNeurons,
  selectNeuronsWeightedByError as selectNeuronsWeightedByErrorImpl,
  updateFocusSelectionSummary,
} from "@architecture/ErrorGuidedStructuralEvolution/FocusSelection.ts";
import type { FocusDiversityOptions } from "@architecture/ErrorGuidedStructuralEvolution/FocusSelection.ts";
import {
  formatMillis,
  logAnalysisSkipped,
  logFocusSelectionDetails as logFocusSelectionDetailsImpl,
  logHarmfulSynapse,
  logHelpfulNeuron,
  logHelpfulSynapse,
  logRustAnalysisUnavailable as logRustAnalysisUnavailableImpl,
  logRustNoImprovement as logRustNoImprovementImpl,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverLogging.ts";
import { DiscoverStructureRecording } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureRecording.ts";
import {
  buildRuntimeIdToWireMap,
  resolveRuntimeIdToWireUuid,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryWireIdentity.ts";

/**
 * Adds analysis methods to the DiscoverStructure coordinator.
 *
 * Extends the recording layer with synapse analysis, neuron analysis,
 * squash analysis, harmful neuron detection, and Rust combined analysis
 * cache management.
 */
export class DiscoverStructureAnalysis extends DiscoverStructureRecording {
  // ── Focus selection (delegates) ─────────────────────────────────────

  public listViableNeurons(
    targetCount?: number,
  ): Promise<NeuronErrorInfo[]> {
    return this.withDataResources(() =>
      this.listViableNeuronsWithResources(targetCount)
    );
  }

  private async listViableNeuronsWithResources(
    targetCount?: number,
  ): Promise<NeuronErrorInfo[]> {
    const result = await listViableNeurons(
      this.creature,
      this.recorded,
      this.parquetFilePath,
      this.deps,
      this.loggingEnabled,
      this.discoveryID,
      this.recordedNeuronTotalAbsError,
      (uuid) => this.calculateNeuronImpact(uuid),
      (level, message, details) => this.log(level, message, details),
      targetCount,
    );
    if (result.scanStats) {
      this.lastNeuronScanStats = result.scanStats;
    }
    if (result.cachedMaxOutputError) {
      this.cachedMaxOutputError = result.cachedMaxOutputError;
    }
    if (result.removalCandidates) {
      this.cachedRemovalCandidates = result.removalCandidates;
    }
    return result.neurons;
  }

  public selectNeuronsWeightedByError(
    count: number,
    costOfGrowth: number,
    retryNumber?: number,
    mode: "add" | "remove" = "add",
    diversity: FocusDiversityOptions = {},
  ): Promise<number[]> {
    return this.withDataResources(() =>
      this.selectNeuronsWeightedByErrorWithResources(
        count,
        costOfGrowth,
        retryNumber,
        mode,
        diversity,
      )
    );
  }

  private async selectNeuronsWeightedByErrorWithResources(
    count: number,
    costOfGrowth: number,
    retryNumber?: number,
    mode: "add" | "remove" = "add",
    diversity: FocusDiversityOptions = {},
  ): Promise<number[]> {
    assert(count > 0, "Count must be greater than 0");
    this.lastFocusSelection = undefined;

    if (
      this.forcedFocusNeurons && this.forcedFocusIndex <
        this.forcedFocusNeurons.length
    ) {
      const nextIndex = Math.min(
        this.forcedFocusIndex + count,
        this.forcedFocusNeurons.length,
      );
      const trimmed = this.forcedFocusNeurons.slice(
        this.forcedFocusIndex,
        nextIndex,
      );
      this.forcedFocusIndex = nextIndex;
      if (this.loggingEnabled) {
        this.log(
          "info",
          `Serving ${trimmed.length} forced focus neuron(s) (${this.forcedFocusIndex}/${this.forcedFocusNeurons.length} consumed).`,
        );
      }
      if (this.forcedFocusIndex >= this.forcedFocusNeurons.length) {
        if (this.loggingEnabled) {
          this.log(
            "info",
            "All forced focus neurons evaluated; falling back to weighted selection.",
          );
        }
        this.forcedFocusNeurons = null;
      }
      if (trimmed.length > 0) {
        this.lastFocusSelection = updateFocusSelectionSummary(
          this.loggingEnabled,
          this.discoveryID,
          "forced",
          trimmed,
          (level, message, details) => this.log(level, message, details),
          undefined,
          undefined,
          "forced focus override",
        );
        return trimmed;
      }
    }

    const listViableStart = Date.now();
    const allNeuronErrors = await this.listViableNeurons(count);
    const listViableTime = Date.now() - listViableStart;
    if (allNeuronErrors.length === 0) return [];

    const maxErrorStart = Date.now();
    const result = await selectNeuronsWeightedByErrorImpl(
      count,
      costOfGrowth,
      allNeuronErrors,
      () => this.getMaxOutputError(),
      this.loggingEnabled,
      this.discoveryID,
      this.tempDir,
      (level, message, details) => this.log(level, message, details),
      retryNumber,
      mode,
      diversity,
    );
    const maxErrorTime = Date.now() - maxErrorStart;

    this.lastFocusSelection = result.focusSelection;

    // Log timing breakdown if either phase took significant time
    if (this.loggingEnabled && (listViableTime > 100 || maxErrorTime > 100)) {
      this.log(
        "debug",
        `Focus selection breakdown: listViableNeurons=${
          formatMillis(listViableTime)
        }, weightedSelection=${formatMillis(maxErrorTime)}`,
      );
    }

    return result.selected;
  }

  // ── Rust analysis cache (delegates) ─────────────────────────────────

  /**
   * Release the cached combined Rust analysis result so the heap can reclaim
   * the per-chunk synapse/neuron/diagnostics buffers immediately (Issue
   * #2642).
   *
   * Background: the cache holds the most recent {@link RustAnalyzeAllResult}
   * — up to `focusList.length * 10` helpful synapses plus harmful synapses,
   * `focusList.length * 5` helpful neurons, coordinated structural
   * candidates, diagnostics arrays, and metadata. Without explicit release,
   * the prior chunk's result stays live while the next chunk's analysis
   * allocates its own large result, so peak heap is roughly two chunks'
   * worth. After the chunk loop has mapped the first call's result via
   * {@link mapRustAnalysisCandidates} and accumulated the bundle into
   * the {@link DiscoverResult}, nothing else in the loop reads the cache,
   * so dropping it now lets V8 collect that footprint before the next
   * Rust FFI allocation.
   *
   * Safe to call unconditionally — a no-op when the cache is already
   * empty.
   */
  public releaseCombinedRustAnalysisCache(): void {
    this.combinedRustAnalysis = undefined;
  }

  public async ensureRustCombinedAnalysis(
    focusList: number[],
    includeSynapse: boolean,
    includeNeuron: boolean,
    /**
     * Optional tighter per-chunk deadline (Issue #2501). Forwarded to Rust
     * via `RustParallelAnalysisInput.analysisDeadlineMs` so the FFI call
     * self-aborts close to the per-chunk budget instead of running for the
     * full analysis window.
     */
    chunkDeadlineMs?: number,
  ): Promise<RustAnalyzeAllResult | undefined> {
    // `analyze_parallel` is a non-blocking FFI call (Issue #4126), so callers
    // that fan out (`runParallelAnalysis`) no longer queue behind a parked
    // thread. Queue them here instead: at most one native analysis is in
    // flight, and a later call reads the cache the earlier one populated.
    const previous = this.combinedAnalysisTail;
    const run = previous.then(() =>
      this.#runCombinedAnalysis(
        focusList,
        includeSynapse,
        includeNeuron,
        chunkDeadlineMs,
      )
    );
    this.combinedAnalysisTail = run.then(() => undefined, () => undefined);
    return await run;
  }

  async #runCombinedAnalysis(
    focusList: number[],
    includeSynapse: boolean,
    includeNeuron: boolean,
    chunkDeadlineMs: number | undefined,
  ): Promise<RustAnalyzeAllResult | undefined> {
    const result = await ensureRustCombinedAnalysisImpl(
      this.creature,
      this.parquetFilePath,
      this.deps,
      this.combinedRustAnalysis,
      this.analysisDeadlineMs,
      focusList,
      includeSynapse,
      includeNeuron,
      (scope, fl, reason) => this.logRustAnalysisUnavailable(scope, fl, reason),
      chunkDeadlineMs,
      this.taskDescriptor,
      this.maxAnalysisMemoryMb,
      this.memoryConfig === undefined
        ? undefined
        : { memoryConfig: this.memoryConfig },
    );
    this.combinedRustAnalysis = result.cache;
    return result.result;
  }

  // ── Analysis logging helpers ────────────────────────────────────────

  protected logRustAnalysisUnavailable(
    scope: "synapse" | "neuron",
    focusList: number[],
    reason: string,
  ): void {
    logRustAnalysisUnavailableImpl(
      this.loggingEnabled,
      this.discoveryID,
      scope,
      focusList,
      reason,
      this.lastFocusSelection,
      focusSelectionKey,
    );
  }

  protected logRustNoImprovement(
    scope: "synapse" | "neuron",
    focusList: number[],
    diagnostics?:
      | import("./RustDiscovery.ts").RustSynapseDiagnostic[]
      | import("./RustDiscovery.ts").RustNeuronDiagnostic[],
  ): void {
    logRustNoImprovementImpl(
      this.loggingEnabled,
      this.discoveryID,
      scope,
      focusList,
      this.lastFocusSelection,
      focusSelectionKey,
      diagnostics,
    );
  }

  // ── Analysis (delegates) ────────────────────────────────────────────

  public async analyzeSelectedNeurons(
    focusList: number[],
    /**
     * Optional per-chunk deadline (Issue #4141). Forwarded to
     * {@link ensureRustCombinedAnalysis} so a fallback analysis run for a
     * chunk whose combined analysis failed stays bounded by the chunk budget.
     */
    chunkDeadlineMs?: number,
  ): Promise<CandidateSynapse[] | undefined> {
    if (focusList.length === 0) return Promise.resolve(undefined);

    if (this.analysisTimeoutGuardEnabled && Date.now() > this.timeoutTS) {
      this.log("warn", "Discovery timeout reached in analyzeSelectedNeurons");
      logAnalysisSkipped(
        this.loggingEnabled,
        this.discoveryID,
        "synapse",
        this.lastNeuronScanStats,
      );
      logFocusSelectionDetailsImpl(
        this.loggingEnabled,
        this.discoveryID,
        "synapse",
        focusList,
        this.lastFocusSelection,
        focusSelectionKey,
      );
      return Promise.resolve(undefined);
    }

    if (!this.parquetFilePath || !this.deps.isRustDiscoveryEnabled()) {
      this.logRustAnalysisUnavailable(
        "synapse",
        focusList,
        "Rust discovery unavailable",
      );
      return Promise.resolve(undefined);
    }

    await this.ensureRustCombinedAnalysis(
      focusList,
      true,
      false,
      chunkDeadlineMs,
    );

    const rustResult = readRustCombinedAnalysisImpl(
      this.combinedRustAnalysis,
      this.parquetFilePath,
      focusList,
      true,
      false,
    );
    const rustCandidates = tryRustHelpfulSynapses(
      rustResult,
      (scope, diagnostics) =>
        this.logRustNoImprovement(scope, focusList, diagnostics),
    );
    if (!rustCandidates) {
      this.logRustAnalysisUnavailable(
        "synapse",
        focusList,
        "analysis did not return a result",
      );
      return Promise.resolve(undefined);
    }
    if (rustCandidates.length === 0) {
      return Promise.resolve(undefined);
    }

    rustCandidates.forEach((candidate) =>
      upsertDiscovery(this.discoveries, candidate)
    );
    const topCandidate = rustCandidates[0];
    logHelpfulSynapse(this.loggingEnabled, this.discoveryID, topCandidate);
    return Promise.resolve(this.discoveries);
  }

  public async analyzeMissingNeurons(
    focusList: number[],
    /**
     * Optional per-chunk deadline (Issue #4141). Forwarded to
     * {@link ensureRustCombinedAnalysis} so a fallback analysis run for a
     * chunk whose combined analysis failed stays bounded by the chunk budget.
     */
    chunkDeadlineMs?: number,
  ): Promise<CandidateNeuron[] | undefined> {
    if (focusList.length === 0) return Promise.resolve(undefined);

    if (this.analysisTimeoutGuardEnabled && Date.now() > this.timeoutTS) {
      this.log("warn", "Discovery timeout reached in analyzeMissingNeurons");
      logAnalysisSkipped(
        this.loggingEnabled,
        this.discoveryID,
        "neuron",
        this.lastNeuronScanStats,
      );
      logFocusSelectionDetailsImpl(
        this.loggingEnabled,
        this.discoveryID,
        "neuron",
        focusList,
        this.lastFocusSelection,
        focusSelectionKey,
      );
      return Promise.resolve(undefined);
    }

    if (!this.parquetFilePath || !this.deps.isRustDiscoveryEnabled()) {
      this.logRustAnalysisUnavailable(
        "neuron",
        focusList,
        "Rust discovery unavailable",
      );
      return Promise.resolve(undefined);
    }

    await this.ensureRustCombinedAnalysis(
      focusList,
      false,
      true,
      chunkDeadlineMs,
    );

    const rustResult = readRustCombinedAnalysisImpl(
      this.combinedRustAnalysis,
      this.parquetFilePath,
      focusList,
      false,
      true,
    );
    const rustCandidates = tryRustHelpfulNeurons(
      rustResult,
      (scope, diagnostics) =>
        this.logRustNoImprovement(scope, focusList, diagnostics),
    );
    if (!rustCandidates) {
      this.logRustAnalysisUnavailable(
        "neuron",
        focusList,
        "analysis did not return a result",
      );
      return Promise.resolve(undefined);
    }
    if (rustCandidates.length === 0) {
      return Promise.resolve(undefined);
    }

    const bestCandidates = filterTopNeuronCandidates(rustCandidates);
    bestCandidates.forEach((candidate) => {
      upsertNeuronDiscovery(this.neuronDiscoveries, candidate);
      logHelpfulNeuron(this.loggingEnabled, this.discoveryID, candidate);
    });
    return Promise.resolve(bestCandidates);
  }

  /**
   * Map an already-obtained combined Rust analysis result to candidate
   * bundles. This never issues a native analysis: the caller passes the
   * outcome of its own {@link ensureRustCombinedAnalysis} call, so a failed
   * analysis is not re-run without the per-chunk deadline (Issue #4141).
   */
  public mapRustAnalysisCandidates(
    combinedResult: RustAnalyzeAllResult | undefined,
    focusList: number[],
  ): CandidateAnalysisBundle | undefined {
    return collectRustAnalysisCandidatesImpl(
      combinedResult,
      focusList,
      (scope, diagnostics) =>
        this.logRustNoImprovement(scope, focusList, diagnostics),
    );
  }

  public async collectRustAnalysisCandidates(
    focusList: number[],
  ): Promise<CandidateAnalysisBundle | undefined> {
    const combinedResult = await this.ensureRustCombinedAnalysis(
      focusList,
      true,
      true,
    );
    return this.mapRustAnalysisCandidates(combinedResult, focusList);
  }

  public async analyze(
    discoveryMaxNeurons: number,
    costOfGrowth: number,
  ): Promise<CandidateSynapse[] | undefined> {
    if (this.recorded === false) {
      this.log("warn", "No recorded data to analyze.");
      return undefined;
    }
    const focusList = await this.selectNeuronsWeightedByError(
      discoveryMaxNeurons,
      costOfGrowth,
    );
    return this.analyzeSelectedNeurons(focusList);
  }

  // ── Synapse removal (delegates) ─────────────────────────────────────

  public async analyzeSelectedNeuronsForRemoval(
    focusList: number[],
    /**
     * Optional per-chunk deadline (Issue #4141). Forwarded to
     * {@link ensureRustCombinedAnalysis} so a fallback analysis run for a
     * chunk whose combined analysis failed stays bounded by the chunk budget.
     */
    chunkDeadlineMs?: number,
  ): Promise<CandidateSynapse | undefined> {
    if (focusList.length === 0) return Promise.resolve(undefined);

    if (this.analysisTimeoutGuardEnabled && Date.now() > this.timeoutTS) {
      this.log(
        "warn",
        "Discovery timeout reached in analyzeSelectedNeuronsForRemoval",
      );
      logAnalysisSkipped(
        this.loggingEnabled,
        this.discoveryID,
        "synapse",
        this.lastNeuronScanStats,
      );
      logFocusSelectionDetailsImpl(
        this.loggingEnabled,
        this.discoveryID,
        "synapse",
        focusList,
        this.lastFocusSelection,
        focusSelectionKey,
      );
      return Promise.resolve(undefined);
    }

    if (!this.parquetFilePath || !this.deps.isRustDiscoveryEnabled()) {
      this.logRustAnalysisUnavailable(
        "synapse",
        focusList,
        "Rust discovery unavailable",
      );
      return Promise.resolve(undefined);
    }

    await this.ensureRustCombinedAnalysis(
      focusList,
      true,
      false,
      chunkDeadlineMs,
    );

    const rustResult = readRustCombinedAnalysisImpl(
      this.combinedRustAnalysis,
      this.parquetFilePath,
      focusList,
      true,
      false,
    );
    const rustCandidates = tryRustHarmfulCandidates(rustResult);
    if (!rustCandidates) {
      this.logRustAnalysisUnavailable(
        "synapse",
        focusList,
        "analysis did not return a result",
      );
      return Promise.resolve(undefined);
    }
    if (rustCandidates.length === 0) {
      return Promise.resolve(undefined);
    }

    const worstCandidate = rustCandidates[0];
    logHarmfulSynapse(this.loggingEnabled, this.discoveryID, worstCandidate);
    return Promise.resolve(worstCandidate);
  }

  async analyzeSynapsesForRemoval(
    discoveryMaxNeurons: number,
    costOfGrowth: number,
  ): Promise<CandidateSynapse | undefined> {
    const focusList = await this.selectNeuronsWeightedByError(
      discoveryMaxNeurons,
      costOfGrowth,
      undefined,
      "remove",
    );
    return this.analyzeSelectedNeuronsForRemoval(focusList);
  }

  // ── Squash analysis (delegates) ─────────────────────────────────────

  async analyzeNeuronsSquashes(
    discoveryMaxNeurons: number,
    costOfGrowth: number,
  ): Promise<CandidateSquash[] | undefined> {
    const focusList = await this.selectNeuronsWeightedByError(
      discoveryMaxNeurons,
      costOfGrowth,
    );
    return this.analyzeSelectedNeuronsSquashes(focusList);
  }

  public analyzeSelectedNeuronsSquashes(
    focusList: number[],
    /**
     * Issue #2483: Optional sink for neurons whose error magnitude exceeds
     * `MAX_REASONABLE_SQUASH_ERROR`. When supplied, the squash analyser will
     * push a `CandidateHarmfulNeuron` for each over-threshold neuron, so the
     * surrounding pipeline routes them through `removeHarmfulNeuron`
     * instead of merely logging "this neuron should be removed".
     */
    harmfulSink?: CandidateHarmfulNeuron[],
    /**
     * Issue #1520: injected Discovery estimator forwarded to
     * {@link findCandidateSquashImpl} so the over-threshold remove-neuron gain
     * comes from the propagation-aware Discovery estimate rather than the old
     * synthetic placeholder.
     */
    estimateRemoveNeuronGain?: RemoveNeuronGainEstimator,
    /**
     * Issue #4280: optional per-chunk deadline (epoch ms). Checked before each
     * neuron's record load, again before its compute, and during its compute,
     * so a squash chunk that overruns its budget stops rather than running on.
     */
    chunkDeadlineMs?: number,
    /**
     * Issue #4280: called when a deadline stops any part of this analysis —
     * the whole call at entry, or one neuron before its load, after it, or
     * during its compute. The returned list then lacks the cut neurons'
     * candidates, so a caller must not report the pass as run to its end.
     */
    onDeadlineCut?: () => void,
  ): Promise<CandidateSquash[] | undefined> {
    return this.withDataResources(() =>
      this.analyzeSelectedNeuronsSquashesWithResources(
        focusList,
        harmfulSink,
        estimateRemoveNeuronGain,
        chunkDeadlineMs,
        onDeadlineCut,
      )
    );
  }

  /**
   * Issue #4280: build the deadline predicate for one analysis call. Past
   * deadline when the analysis timeout guard has expired, or when the optional
   * per-chunk deadline has passed.
   */
  private isPastAnalysisDeadline(chunkDeadlineMs?: number): () => boolean {
    return () => {
      const now = Date.now();
      return (this.analysisTimeoutGuardEnabled && now > this.timeoutTS) ||
        (chunkDeadlineMs !== undefined && now > chunkDeadlineMs);
    };
  }

  private async analyzeSelectedNeuronsSquashesWithResources(
    focusList: number[],
    harmfulSink?: CandidateHarmfulNeuron[],
    estimateRemoveNeuronGain?: RemoveNeuronGainEstimator,
    chunkDeadlineMs?: number,
    onDeadlineCut?: () => void,
  ): Promise<CandidateSquash[] | undefined> {
    if (focusList.length === 0) return undefined;

    if (this.analysisTimeoutGuardEnabled && Date.now() > this.timeoutTS) {
      onDeadlineCut?.();
      this.log(
        "warn",
        "Discovery timeout reached in analyzeSelectedNeuronsSquashes",
      );
      logAnalysisSkipped(
        this.loggingEnabled,
        this.discoveryID,
        "neuron",
        this.lastNeuronScanStats,
      );
      logFocusSelectionDetailsImpl(
        this.loggingEnabled,
        this.discoveryID,
        "neuron",
        focusList,
        this.lastFocusSelection,
        focusSelectionKey,
      );
      return undefined;
    }

    // Guard: consistent with analyzeSelectedNeurons, analyzeMissingNeurons,
    // and analyzeSelectedNeuronsForRemoval — skip squash analysis when Parquet
    // data is unavailable rather than letting loadNeuronRecords throw.
    if (!this.parquetFilePath || !this.deps.isRustDiscoveryEnabled()) {
      this.logRustAnalysisUnavailable(
        "neuron",
        focusList,
        "Rust discovery unavailable",
      );
      return undefined;
    }

    const idToWire = buildRuntimeIdToWireMap(this.creature);
    const isPastDeadline = this.isPastAnalysisDeadline(chunkDeadlineMs);
    const candidatePromises = focusList.map(async (neuronId) => {
      const wireUuid = resolveRuntimeIdToWireUuid(idToWire, neuronId);
      if (!wireUuid) {
        if (this.loggingEnabled) {
          this.log(
            "warn",
            `Skipping squash analysis for neuron ${neuronId}: missing stable wire uuid`,
          );
        }
        return undefined;
      }
      return await runTracedNeuronAnalysis<DiscoverRecord[], CandidateSquash>({
        kind: "squash",
        neuronUuid: wireUuid,
        isPastDeadline,
        onDeadlineSkip: onDeadlineCut,
        // Gated like the harmful-neuron trace, so default runs stay quiet
        // (Issue #4280).
        log: (level, message) => {
          if (this.loggingEnabled) this.log(level, message);
        },
        load: () => this.loadNeuronRecords(`${this.tempDir}/${wireUuid}`),
        compute: (records, computeIsPastDeadline) =>
          findCandidateSquashImpl(
            this.creature,
            neuronId,
            records,
            (id, derivativeMap) =>
              this.calculateNeuronImpact(id, derivativeMap),
            this.loggingEnabled,
            (level, message, details) => this.log(level, message, details),
            harmfulSink,
            estimateRemoveNeuronGain,
            computeIsPastDeadline,
          ),
      });
    });

    return await Promise.all(candidatePromises).then((candidates) => {
      return candidates.filter((candidate) => candidate !== undefined);
    });
  }

  // ── Harmful neuron analysis (delegates) ─────────────────────────────

  public analyzeSelectedNeuronsForHarmfulRemoval(
    focusList: number[],
    /**
     * Issue #1520: injected Discovery estimator forwarded to the squash
     * analyser so the remove-neuron gain is consumed from the propagation-aware
     * Discovery estimate rather than fabricated locally.
     */
    estimateRemoveNeuronGain?: RemoveNeuronGainEstimator,
    /**
     * Issue #4280: optional per-chunk deadline (epoch ms). Checked before each
     * neuron's record load, again before its compute, and during its compute.
     */
    chunkDeadlineMs?: number,
  ): Promise<CandidateHarmfulNeuron[] | undefined> {
    return this.withDataResources(() =>
      this.analyzeSelectedNeuronsForHarmfulRemovalWithResources(
        focusList,
        estimateRemoveNeuronGain,
        chunkDeadlineMs,
      )
    );
  }

  private async analyzeSelectedNeuronsForHarmfulRemovalWithResources(
    focusList: number[],
    estimateRemoveNeuronGain?: RemoveNeuronGainEstimator,
    chunkDeadlineMs?: number,
  ): Promise<CandidateHarmfulNeuron[] | undefined> {
    if (focusList.length === 0) return undefined;

    if (this.analysisTimeoutGuardEnabled && Date.now() > this.timeoutTS) {
      this.log(
        "warn",
        "Discovery timeout reached in analyzeSelectedNeuronsForHarmfulRemoval",
      );
      logAnalysisSkipped(
        this.loggingEnabled,
        this.discoveryID,
        "neuron",
        this.lastNeuronScanStats,
      );
      logFocusSelectionDetailsImpl(
        this.loggingEnabled,
        this.discoveryID,
        "neuron",
        focusList,
        this.lastFocusSelection,
        focusSelectionKey,
      );
      return undefined;
    }

    return await analyzeHarmfulNeuronsImpl(
      this.creature,
      focusList,
      (neuronIdentifier) => this.loadNeuronRecords(neuronIdentifier),
      this.tempDir,
      this.loggingEnabled,
      (level, message, details) => this.log(level, message, details),
      estimateRemoveNeuronGain,
      this.isPastAnalysisDeadline(chunkDeadlineMs),
    );
  }

  // ── Private delegates for backward-compatible instance access ───────

  private mapRustCandidate(
    candidate: RustCandidateSynapse,
  ): CandidateSynapse {
    return mapRustCandidateImpl(candidate);
  }

  private mapRustNeuronCandidate(
    candidate: RustCandidateNeuron,
  ): CandidateNeuron {
    return mapRustNeuronCandidateImpl(candidate);
  }

  private findCandidateSquash(
    neuronId: number,
    records: DiscoverRecord[],
  ): CandidateSquash | undefined {
    return findCandidateSquashImpl(
      this.creature,
      neuronId,
      records,
      (id, derivativeMap) => this.calculateNeuronImpact(id, derivativeMap),
      this.loggingEnabled,
      (level, message, details) => this.log(level, message, details),
    );
  }
}
