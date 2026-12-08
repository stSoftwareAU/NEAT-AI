/**
 * Focus neuron ranking using Rust FFI with local fallback.
 *
 * Lists and ranks neurons by error magnitude and impact, using Rust
 * GPU-accelerated ranking when available, with fallback to local
 * recorded error aggregation.
 */
import type { Creature } from "@creature";
import { getLogger } from "@utils/Logger.ts";
import type {
  NeuronErrorInfo,
  NeuronScanStats,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import { fromRustRemovalCandidate } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import type { RemovalCandidate } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import { creatureToRustFormat } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import type { DiscoverStructureDeps } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import { formatMillis } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverLogging.ts";
import { buildWireToRuntimeIdMap } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryWireIdentity.ts";
import { TopologyError } from "@errors/TopologyError.ts";

/**
 * Lists neurons sorted by their total error, using Rust focus ranking with fallback.
 */
export async function listViableNeurons(
  creature: Creature,
  recorded: boolean,
  parquetFilePath: string | null,
  deps: DiscoverStructureDeps,
  loggingEnabled: boolean,
  discoveryID: string,
  recordedNeuronTotalAbsError: Map<number, number>,
  calculateNeuronImpactFn: (neuronId: number) => number,
  logFn: (
    level: "debug" | "info" | "warn" | "error",
    message: string,
    details?: unknown,
  ) => void,
  targetCount?: number,
): Promise<{
  neurons: NeuronErrorInfo[];
  scanStats?: NeuronScanStats;
  cachedMaxOutputError?: { value: number; computedAt: number };
  removalCandidates?: RemovalCandidate[];
}> {
  if (!recorded) {
    getLogger().warn("No recorded data to list neurons.");
    return { neurons: [] };
  }

  const rustResult = await tryRustFocusRanking(
    creature,
    parquetFilePath,
    deps,
    loggingEnabled,
    discoveryID,
    logFn,
    targetCount,
  );
  if (rustResult && rustResult.neurons.length > 0) {
    return {
      ...rustResult,
      neurons: hydrateRecordedErrors(
        rustResult.neurons,
        recordedNeuronTotalAbsError,
        logFn,
      ),
    };
  }
  if (
    rustResult && rustResult.neurons.length === 0 &&
    recordedNeuronTotalAbsError.size > 0
  ) {
    logFn(
      "warn",
      "Rust focus ranking returned 0 neuron(s). Falling back to local recorded error aggregation for focus selection.",
    );
    return {
      neurons: fallbackViableNeuronsFromRecordedErrors(
        creature,
        recordedNeuronTotalAbsError,
        calculateNeuronImpactFn,
        targetCount,
      ),
      scanStats: rustResult.scanStats,
    };
  }
  if (!rustResult && recordedNeuronTotalAbsError.size > 0) {
    logFn(
      "warn",
      "Rust focus ranking unavailable. Falling back to local recorded error aggregation for focus selection.",
    );
    return {
      neurons: fallbackViableNeuronsFromRecordedErrors(
        creature,
        recordedNeuronTotalAbsError,
        calculateNeuronImpactFn,
        targetCount,
      ),
    };
  }

  // Rust discovery is required - no fallback
  getLogger().error(
    `❌ CRITICAL: Rust focus ranking failed. Discovery cannot proceed without Rust analysis.`,
  );
  getLogger().error(
    `   Ensure NEAT-AI-Discovery Rust library is properly built and available.`,
  );
  return { neurons: [] };
}

/**
 * Fills in the record-derived `totalError` the Rust focus ranking no longer
 * reports (Issue #3531).
 *
 * NEAT-AI-Discovery's focus ranking is deliberately **structure-only**: it
 * never opens the discovery parquet, so every ranked neuron arrives with
 * `totalError: 0` and a purely structural `impact`. NEAT-AI still weights focus
 * selection by `totalError × impact`, so leaving the zero in place drives every
 * candidate below `costOfGrowth` and discovery selects nothing at all.
 *
 * The per-neuron absolute error accumulated locally during recording is the
 * same quantity the ranking used to return, so use it whenever the ranking
 * reports none. A non-zero ranking value always wins, so a future ranking that
 * carries real error data needs no change here.
 */
function hydrateRecordedErrors(
  neurons: NeuronErrorInfo[],
  recordedNeuronTotalAbsError: Map<number, number>,
  logFn: (
    level: "debug" | "info" | "warn" | "error",
    message: string,
    details?: unknown,
  ) => void,
): NeuronErrorInfo[] {
  let hydrated = 0;
  const result = neurons.map((neuron) => {
    if (neuron.totalError > 0) return neuron;
    const recorded = recordedNeuronTotalAbsError.get(neuron.id) ?? 0;
    if (!Number.isFinite(recorded) || recorded <= 0) return neuron;
    hydrated++;
    return { ...neuron, totalError: recorded };
  });

  if (hydrated > 0) {
    logFn(
      "debug",
      `Hydrated recorded absolute error for ${hydrated}/${neurons.length} ranked neuron(s); the focus ranking reports structural impact only.`,
    );
  } else if (result.every((neuron) => neuron.totalError <= 0)) {
    // Never let an all-zero error vector pass as a usable ranking: every
    // candidate would silently fall below costOfGrowth and discovery would
    // add nothing while looking healthy.
    logFn(
      "warn",
      `Focus ranking returned ${neurons.length} neuron(s) with zero total error and no recorded error data is available; error-weighted selection cannot rank them.`,
    );
  }

  return result;
}

/**
 * Fallback using locally accumulated error data.
 */
function fallbackViableNeuronsFromRecordedErrors(
  creature: Creature,
  recordedNeuronTotalAbsError: Map<number, number>,
  calculateNeuronImpactFn: (neuronId: number) => number,
  targetCount?: number,
): NeuronErrorInfo[] {
  const results: NeuronErrorInfo[] = [];
  for (const neuron of creature.neurons) {
    if (neuron.type === "input" || neuron.type === "constant") {
      continue;
    }
    const totalError = recordedNeuronTotalAbsError.get(neuron.id) ?? 0;
    const impact = calculateNeuronImpactFn(neuron.id);
    results.push({
      id: neuron.id,
      totalError: Number.isFinite(totalError) ? totalError : 0,
      impact: Number.isFinite(impact) ? impact : 0,
    });
  }
  results.sort((a, b) => b.totalError - a.totalError);
  if (targetCount && results.length > targetCount) {
    return results.slice(0, targetCount);
  }
  return results;
}

/**
 * Calls Rust `rankFocusNeurons` FFI, handles diagnostics and removal candidates.
 */
async function tryRustFocusRanking(
  creature: Creature,
  parquetFilePath: string | null,
  deps: DiscoverStructureDeps,
  loggingEnabled: boolean,
  _discoveryID: string,
  logFn: (
    level: "debug" | "info" | "warn" | "error",
    message: string,
    details?: unknown,
  ) => void,
  targetCount?: number,
): Promise<
  {
    neurons: NeuronErrorInfo[];
    scanStats?: NeuronScanStats;
    cachedMaxOutputError?: { value: number; computedAt: number };
    removalCandidates?: RemovalCandidate[];
  } | undefined
> {
  if (
    !parquetFilePath ||
    !deps.rankFocusNeurons ||
    !deps.isRustDiscoveryEnabled()
  ) {
    return undefined;
  }

  try {
    const wireToId = buildWireToRuntimeIdMap(creature);
    const rustCreature = creatureToRustFormat(creature.exportJSON());
    const maxResults = Math.max(
      targetCount ?? creature.neurons.length,
      64,
    );

    // Get parquet file size for diagnostics
    let parquetFileSizeStr = "unknown";
    try {
      const fileInfo = await Deno.stat(parquetFilePath);
      const mb = (fileInfo.size / (1024 * 1024)).toFixed(2);
      parquetFileSizeStr = `${mb} MB (${fileInfo.size.toLocaleString()} bytes)`;
    } catch {
      // File might not exist or be accessible, ignore
    }

    const nonInputNeurons = creature.neurons.filter(
      (n) => n.type !== "input",
    ).length;
    const totalNeurons = creature.neurons.length;
    const totalSynapses = creature.synapses.length;

    if (loggingEnabled) {
      logFn(
        "debug",
        `Rust focus ranking: ${nonInputNeurons} non-input neurons, ${totalNeurons} total neurons, ${totalSynapses} synapses, parquet file: ${parquetFileSizeStr}`,
      );
    }

    const rustRankStart = Date.now();
    const result = await deps.rankFocusNeurons({
      parquetFile: parquetFilePath,
      creature: rustCreature,
      maxResults,
    });
    const rustRankDuration = Date.now() - rustRankStart;

    if (!result || !result.success || !result.neurons) {
      if (loggingEnabled && result?.error) {
        logFn(
          "debug",
          `Rust focus ranking failed after ${
            formatMillis(rustRankDuration)
          }: ${result.error}`,
        );
      }
      return undefined;
    }

    const cachedMaxOutputError = result.maxOutputError !== undefined
      ? { value: result.maxOutputError, computedAt: Date.now() }
      : undefined;

    const scanStats: NeuronScanStats = {
      processed: result.processedNeurons ?? result.neurons.length,
      total: result.totalNeurons ?? creature.neurons.length,
      durationMs: result.durationMs ?? 0,
      timedOut: false,
    };

    if (loggingEnabled) {
      const duration = result.durationMs !== undefined
        ? formatMillis(result.durationMs)
        : "unknown time";
      const scannedInfo = result.processedNeurons !== undefined &&
          result.totalNeurons !== undefined
        ? ` Scanned ${result.processedNeurons}/${result.totalNeurons} neurons.`
        : "";
      logFn(
        "debug",
        `Rust focus ranking returned ${result.neurons.length} neuron(s) in ${duration}.${scannedInfo}`,
      );
    }

    // Capture low-impact removal candidates from Rust
    let removalCandidates: RemovalCandidate[] | undefined;
    if (result.removalCandidates && result.removalCandidates.length > 0) {
      removalCandidates = result.removalCandidates.map((candidate) => {
        const mapped = fromRustRemovalCandidate(candidate);
        if (wireToId.get(mapped.neuronUuid) === undefined) {
          throw new TopologyError(
            `Rust focus ranking returned unknown removal candidate uuid: ${mapped.neuronUuid}`,
            "MISSING_NEURON_UUID",
          );
        }
        return mapped;
      });
      if (loggingEnabled) {
        logFn(
          "info",
          `Found ${result.removalCandidates.length} removal candidate${
            result.removalCandidates.length === 1 ? "" : "s"
          } (impact below costOfGrowth)`,
        );
      }
    }

    const neurons = result.neurons.map((entry) => {
      const runtimeId = wireToId.get(entry.neuronUuid);
      if (runtimeId === undefined) {
        throw new TopologyError(
          `Rust focus ranking returned unknown neuron uuid: ${entry.neuronUuid}`,
          "MISSING_NEURON_UUID",
        );
      }
      return {
        id: runtimeId,
        totalError: entry.totalError,
        impact: entry.impact,
      };
    });

    return { neurons, scanStats, cachedMaxOutputError, removalCandidates };
  } catch (error) {
    if (loggingEnabled) {
      const message = error instanceof Error ? error.message : String(error);
      logFn("debug", `Rust focus ranking threw error: ${message}`);
    }
    return undefined;
  }
}
