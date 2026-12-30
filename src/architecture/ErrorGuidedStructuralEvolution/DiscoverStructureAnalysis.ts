/**
 * Analysis phase methods for DiscoverStructure: choosing the neurons to look
 * at, looking for synapses and neurons to add or remove, and looking for better
 * activation functions.
 */

import { analyseSquashes } from "@architecture/ErrorGuidedStructuralEvolution/SquashAnalysis.ts";
import {
  analyseNeurons,
  type NeuronAnalysisRequest,
  type NeuronFindings,
} from "@architecture/ErrorGuidedStructuralEvolution/NeuronAnalysis.ts";
import type {
  CandidateHarmfulNeuron,
  CandidateSquash,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import { runAnalysisUnderMemoryGuard } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryAnalysisMemory.ts";
import { assert } from "@std/assert";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { getLogger } from "@utils/Logger.ts";
import {
  focusSelectionKey,
  selectFocusNeurons,
} from "@architecture/ErrorGuidedStructuralEvolution/FocusSelection.ts";
import {
  type AnalysisScope,
  logFocusSelectionDetails,
  logRustAnalysisUnavailable,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverLogging.ts";
import { DiscoverStructureRecording } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureRecording.ts";
import {
  buildRuntimeIdToWireMap,
  buildWireToRuntimeIdMap,
  resolveRuntimeIdToWireUuid,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryWireIdentity.ts";

/** Adds the analysis methods to the DiscoverStructure coordinator. */
export class DiscoverStructureAnalysis extends DiscoverStructureRecording {
  // ── Focus selection (delegates) ─────────────────────────────────────

  /**
   * Chooses up to `count` neurons for an analysis to look at, and finds the
   * neurons that may be removed.
   *
   * @param retryNumber - How many choices were made before, if this is not the
   *   first.
   * @returns The runtime ids, none when no neuron is worth it.
   */
  public selectNeuronsWeightedByError(
    count: number,
    costOfGrowth: number,
    retryNumber?: number,
  ): Promise<number[]> {
    return this.withDataResources(() =>
      this.selectNeuronsWeightedByErrorWithResources(
        count,
        costOfGrowth,
        retryNumber,
      )
    );
  }

  private async selectNeuronsWeightedByErrorWithResources(
    count: number,
    costOfGrowth: number,
    retryNumber?: number,
  ): Promise<number[]> {
    assert(count > 0, "Count must be greater than 0");
    this.lastFocusSelection = undefined;

    const forced = this.nextForcedFocusNeurons(count);
    if (forced.length > 0) {
      this.lastFocusSelection = {
        key: focusSelectionKey(forced),
        mode: "forced",
        reason: "forced focus override",
        neurons: forced.map((id) => ({ id })),
      };
      return forced;
    }

    if (!this.recorded) {
      getLogger().warn("No recorded data to choose neurons from.");
      return [];
    }
    if (!this.parquetFilePath || !this.deps.isRustDiscoveryEnabled()) {
      getLogger().error(
        "Discovery cannot choose neurons to look at without its Rust library.",
      );
      return [];
    }

    const select = this.deps.selectFocusNeurons ?? selectFocusNeurons;
    const { removals, lines, neurons, ...chosen } = await select({
      creature: this.creature,
      recording: this.parquetFilePath,
      recordedErrors: this.recordedErrors,
      count,
      costOfGrowth,
      folder: this.tempDir,
      discoveryID: this.discoveryID,
      retry: retryNumber,
    });
    if (this.loggingEnabled) {
      for (const { level, text } of lines) this.log(level, text);
    }
    if (removals.length > 0) this.cachedRemovalCandidates = removals;

    const wireToId = buildWireToRuntimeIdMap(this.creature);
    const entries = neurons.map(({ uuid, weight }) => {
      const id = wireToId.get(uuid);
      if (id === undefined) {
        throw new TopologyError(
          `The creature has no neuron ${uuid} to look at`,
          "MISSING_NEURON_UUID",
        );
      }
      return { id, weight };
    });
    const ids = entries.map(({ id }) => id);
    this.lastFocusSelection = {
      key: focusSelectionKey(ids),
      neurons: entries,
      ...chosen,
    };
    return ids;
  }

  /** The next `count` of the neurons that the caller named, until none is left. */
  private nextForcedFocusNeurons(count: number): number[] {
    if (!this.forcedFocusNeurons) return [];
    const total = this.forcedFocusNeurons.length;
    const next = this.forcedFocusNeurons.slice(
      this.forcedFocusIndex,
      this.forcedFocusIndex + count,
    );
    this.forcedFocusIndex += next.length;
    if (this.loggingEnabled) {
      this.log(
        "info",
        `Serving ${next.length} forced focus neuron(s) (${this.forcedFocusIndex}/${total} consumed).`,
      );
    }
    if (this.forcedFocusIndex >= total) {
      if (this.loggingEnabled) {
        this.log(
          "info",
          "All forced focus neurons evaluated; falling back to weighted selection.",
        );
      }
      this.forcedFocusNeurons = null;
    }
    return next;
  }

  // ── Synapses and neurons (delegates) ────────────────────────────────

  /**
   * Looks for synapses and neurons to add, and for synapses to remove, around
   * the neurons in `focusList`.
   *
   * @param chunkDeadlineMs - When to stop (epoch ms), if that is before the
   *   analysis timeout.
   * @returns What was found, or undefined when the analysis could not run. The
   *   log has the reason.
   */
  public analyseSelectedNeurons(
    focusList: number[],
    chunkDeadlineMs?: number,
  ): Promise<NeuronFindings | undefined> {
    return this.withDataResources(() =>
      this.analyseSelectedNeuronsWithResources(focusList, chunkDeadlineMs)
    );
  }

  private async analyseSelectedNeuronsWithResources(
    focusList: number[],
    chunkDeadlineMs?: number,
  ): Promise<NeuronFindings | undefined> {
    if (focusList.length === 0) return undefined;
    if (!this.parquetFilePath || !this.deps.isRustDiscoveryEnabled()) {
      this.logRustAnalysisUnavailable(
        "synapse/neuron",
        focusList,
        "Rust discovery unavailable",
      );
      return undefined;
    }

    const idToWire = buildRuntimeIdToWireMap(this.creature);
    const neurons: string[] = [];
    for (const neuronId of focusList) {
      const uuid = resolveRuntimeIdToWireUuid(idToWire, neuronId);
      if (!uuid) {
        this.logRustAnalysisUnavailable(
          "synapse/neuron",
          focusList,
          `focus neuron ${neuronId} is missing a stable wire uuid for Rust analysis`,
        );
        return undefined;
      }
      neurons.push(uuid);
    }

    const deadline = Math.min(
      this.analysisDeadlineMs ?? Infinity,
      chunkDeadlineMs ?? Infinity,
    );
    const analyse = this.deps.analyseNeurons ?? analyseNeurons;
    const request: NeuronAnalysisRequest = {
      creature: this.creature,
      recording: this.parquetFilePath,
      neurons,
      deadline: Number.isFinite(deadline) ? deadline : undefined,
      memoryBudgetMb: this.maxAnalysisMemoryMb,
      costName: this.costName,
    };
    let findings: NeuronFindings;
    try {
      const { value, cancelled } = await runAnalysisUnderMemoryGuard(
        this.memoryConfig,
        () => analyse(request),
        this.deps.analysisMemoryGuard,
      );
      if (cancelled) {
        throw new DiscoveryError(
          "analysis cancelled by memory pressure; no candidates returned",
          "FFI_CRASH",
        );
      }
      findings = value;
    } catch (error) {
      this.logRustAnalysisUnavailable(
        "synapse/neuron",
        focusList,
        error instanceof Error ? error.message : String(error),
      );
      return undefined;
    }
    if (this.loggingEnabled && findings.lines.length > 0) {
      for (const { level, text } of findings.lines) this.log(level, text);
      this.logFocusSelectionDetails("synapse/neuron", focusList);
    }
    return findings;
  }

  // ── Analysis logging helpers ────────────────────────────────────────

  private logRustAnalysisUnavailable(
    scope: AnalysisScope,
    focusList: number[],
    reason: string,
  ): void {
    logRustAnalysisUnavailable(
      this.loggingEnabled,
      this.discoveryID,
      scope,
      focusList,
      reason,
      this.lastFocusSelection,
    );
  }

  private logFocusSelectionDetails(
    scope: AnalysisScope,
    focusList: number[],
  ): void {
    logFocusSelectionDetails(
      this.loggingEnabled,
      this.discoveryID,
      scope,
      focusList,
      this.lastFocusSelection,
    );
  }

  // ── Squash analysis (delegates) ─────────────────────────────────────

  /**
   * Looks for better activation functions for the neurons in `focusList`.
   *
   * @param harmfulSink - Given the neurons whose error is beyond reason, for
   *   which only removal helps.
   * @param chunkDeadlineMs - When to stop (epoch ms), if that is before the
   *   analysis timeout.
   * @param onDeadlineCut - Called when the time ran out before every neuron was
   *   done, so the answer lacks some candidates.
   */
  public analyzeSelectedNeuronsSquashes(
    focusList: number[],
    harmfulSink?: CandidateHarmfulNeuron[],
    chunkDeadlineMs?: number,
    onDeadlineCut?: () => void,
  ): Promise<CandidateSquash[] | undefined> {
    return this.withDataResources(() =>
      this.analyzeSelectedNeuronsSquashesWithResources(
        focusList,
        harmfulSink,
        chunkDeadlineMs,
        onDeadlineCut,
      )
    );
  }

  private async analyzeSelectedNeuronsSquashesWithResources(
    focusList: number[],
    harmfulSink?: CandidateHarmfulNeuron[],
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
      this.logFocusSelectionDetails("squash", focusList);
      return undefined;
    }

    if (!this.parquetFilePath || !this.deps.isRustDiscoveryEnabled()) {
      this.logRustAnalysisUnavailable(
        "squash",
        focusList,
        "Rust discovery unavailable",
      );
      return undefined;
    }

    const idToWire = buildRuntimeIdToWireMap(this.creature);
    const neurons: string[] = [];
    for (const neuronId of focusList) {
      const uuid = resolveRuntimeIdToWireUuid(idToWire, neuronId);
      if (uuid) {
        neurons.push(uuid);
      } else if (this.loggingEnabled) {
        this.log(
          "warn",
          `Skipping squash analysis for neuron ${neuronId}: missing stable wire uuid`,
        );
      }
    }

    const analyse = this.deps.analyseSquashes ?? analyseSquashes;
    const { candidates, harmful, cutShort, lines } = await analyse(
      this.creature,
      this.parquetFilePath,
      neurons,
      Math.min(
        this.analysisTimeoutGuardEnabled ? this.timeoutTS : Infinity,
        chunkDeadlineMs ?? Infinity,
      ),
    );
    if (this.loggingEnabled) {
      for (const { level, text } of lines) this.log(level, text);
    }
    harmfulSink?.push(...harmful);
    if (cutShort) onDeadlineCut?.();
    return candidates;
  }
}
