/**
 * What a run keeps of a search for structural improvements: a file with all of it,
 * and the part that is taken into the population.
 *
 * @module DiscoverResponse
 */

import { dirname, join } from "@std/path";
import type {
  DiscoverResult,
  RemovalCandidate,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import type { ResponseData } from "@multithreading/workers/WorkerHandler.ts";
import { toErrorMessage } from "@utils/ErrorSerialisation.ts";
import { getLogger } from "@utils/Logger.ts";
import { clearForGc } from "@utils/ReleasableRef.ts";

type DiscoverResponsePayload = NonNullable<ResponseData["discover"]>;

/**
 * Max removal candidates that a run keeps of one search (Issue #3774).
 *
 * The choice of candidates only samples a small lowest-impact pool, and keeping
 * thousands of removals (GRQ-25: 1,544) once took all the memory there was. Keep the lowest-impact slice; the full set lives on disk
 * via {@link persistDiscoverResultCheckpoint}.
 */
export const DISCOVERY_WIRE_REMOVAL_CANDIDATE_CAP = 128;

/**
 * Select the lowest-impact removal candidates.
 *
 * Returns a fresh array (never the input reference) so the source can be dropped
 * after building the response.
 */
export function selectRemovalCandidatesForWire(
  candidates: readonly RemovalCandidate[],
  cap: number = DISCOVERY_WIRE_REMOVAL_CANDIDATE_CAP,
): { selected: RemovalCandidate[]; total: number } {
  const total = candidates.length;
  if (total === 0) {
    return { selected: [], total: 0 };
  }
  if (total <= cap) {
    return { selected: [...candidates], total };
  }
  const ranked = [...candidates].sort((a, b) => a.impact - b.impact);
  return { selected: ranked.slice(0, cap), total };
}

/**
 * Persist the full discover result (Issue #3774 / GRQ #4066).
 *
 * A run that ends before it takes the result in then loses no completed
 * analysis: the checkpoint can be recovered from disk.
 */
export async function persistDiscoverResultCheckpoint(
  result: DiscoverResult,
  checkpointPath: string,
): Promise<void> {
  const runDirectory = dirname(checkpointPath);
  await Deno.mkdir(runDirectory, { recursive: true });
  await Deno.writeTextFile(checkpointPath, JSON.stringify(result));
}

/**
 * Persist the checkpoint without letting a failed write discard the analysis
 * (GRQ #4609).
 *
 * A write that fails (a full disk, a directory another process removed) is
 * reported at error level and reported as "no checkpoint": the caller omits
 * `resultCheckpointPath`, so nothing downstream can believe in a checkpoint
 * that is not on disk. The failure is never swallowed into silence — but it no
 * longer costs the caller the completed evaluation, which is the whole point of
 * the safety net. Throwing here is what turned each occurrence in the source
 * logs into a discarded discovery.
 *
 * @returns The path when the checkpoint was written; `undefined` when it was
 *   not.
 */
export async function persistDiscoverResultCheckpointOrReport(
  result: DiscoverResult,
  checkpointPath: string,
): Promise<string | undefined> {
  try {
    await persistDiscoverResultCheckpoint(result, checkpointPath);
    return checkpointPath;
  } catch (error) {
    getLogger().error(
      `❌ Discovery result checkpoint NOT written to '${checkpointPath}': ${
        toErrorMessage(error)
      } — the completed analysis is still used, but nothing ` +
        `can be recovered from disk if this response is lost.`,
    );
    return undefined;
  }
}

/** Resolve the on-disk checkpoint path for a discovery session.
 *
 * `discoveryId` must be the **run directory name** — the full creature UUID
 * that the search keeps its files under (Issue #3790). A shortened
 * `uuid.slice(-8)` here mkdir's a second top-level directory under the
 * discovery base and fails GRQ's "exactly one run directory" snapshot.
 */
export function discoverResultCheckpointPath(
  discoveryId: string,
  baseDirectory?: string,
): string {
  const base = baseDirectory && baseDirectory.length > 0
    ? baseDirectory
    : ".discovery";
  return join(base, discoveryId, "worker-result-checkpoint.json");
}

export type BuildDiscoverResponseOptions = {
  /** Absolute or repo-relative path written by {@link persistDiscoverResultCheckpoint}. */
  resultCheckpointPath?: string;
  /** Override the wire removal-candidate cap (tests). */
  removalCandidateCap?: number;
};

/**
 * What the run takes in of a `DiscoverResult`: every group of candidates that it
 * evaluates and records in caches.
 *
 * Issue #3774: `removalCandidates` are capped to
 * {@link DISCOVERY_WIRE_REMOVAL_CANDIDATE_CAP} (lowest impact first). When
 * truncated, `removalCandidatesTotal` carries the pre-cap count and
 * `resultCheckpointPath` points at the full on-disk checkpoint.
 */
export function buildDiscoverResponsePayload(
  result: DiscoverResult,
  options: BuildDiscoverResponseOptions = {},
): DiscoverResponsePayload {
  const removal = result.removalCandidates
    ? selectRemovalCandidatesForWire(
      result.removalCandidates,
      options.removalCandidateCap ?? DISCOVERY_WIRE_REMOVAL_CANDIDATE_CAP,
    )
    : undefined;

  return {
    ID: result.ID,
    addHelpfulSynapses: result.addHelpfulSynapses
      ? [...result.addHelpfulSynapses]
      : undefined,
    addHelpfulNeurons: result.addHelpfulNeurons
      ? [...result.addHelpfulNeurons]
      : undefined,
    coordinatedStructuralCandidates: result.coordinatedStructuralCandidates
      ? [...result.coordinatedStructuralCandidates]
      : undefined,
    removeHarmfulSynapse: result.removeHarmfulSynapse,
    removeHarmfulNeurons: result.removeHarmfulNeurons
      ? [...result.removeHarmfulNeurons]
      : undefined,
    removalCandidates: removal && removal.selected.length > 0
      ? removal.selected
      : undefined,
    removalCandidatesTotal: removal && removal.total > removal.selected.length
      ? removal.total
      : undefined,
    candidateSquashes: result.candidateSquashes
      ? [...result.candidateSquashes]
      : undefined,
    resultCheckpointPath: options.resultCheckpointPath,
    // Issue #2737: The run says so in its `discovery_complete` event.
    heapAbortedAtExtensionBoundary: result.heapAbortedAtExtensionBoundary,
    analysisOutcome: result.analysisOutcome,
    recordCoverage: result.recordCoverage,
  };
}

/**
 * Clears large result arrays after building the response payload.
 */
export function clearDiscoverResultForGC(result: DiscoverResult): void {
  if (result.addHelpfulSynapses) clearForGc(result, "addHelpfulSynapses");
  if (result.addHelpfulNeurons) clearForGc(result, "addHelpfulNeurons");
  if (result.coordinatedStructuralCandidates) {
    clearForGc(result, "coordinatedStructuralCandidates");
  }
  if (result.removeHarmfulNeurons) clearForGc(result, "removeHarmfulNeurons");
  if (result.removalCandidates) clearForGc(result, "removalCandidates");
  if (result.candidateSquashes) clearForGc(result, "candidateSquashes");
}
