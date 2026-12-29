import type { Creature } from "@creature";
import type { CoordinatedStructuralCandidate } from "@architecture/ErrorGuidedStructuralEvolution/CoordinatedStructuralCandidate.ts";
import type {
  CandidateNeuron,
  CandidateSynapse,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { discoveryGpuRefusalReason } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryGpuPolicy.ts";
import { discoveryNativeLifecycleId } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import {
  isRustGpuAvailable,
  openWorkerDiscoveryGpuLifecycle,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import { callNeatAiAsync } from "@utils/NeatAiLibrary.ts";

/** What to analyse, and within which limits. */
export interface NeuronAnalysisRequest {
  creature: Creature;
  /** The Parquet file. */
  recording: string;
  /** The UUIDs of the neurons to look at. */
  neurons: string[];
  /** When to stop, in milliseconds since 1970. */
  deadline?: number;
  /** How much memory the analysis may use, in megabytes. */
  memoryBudgetMb?: number;
  /** The name of the cost. That of a custom cost goes no further. */
  costName: string;
}

/** How one of the two halves of an analysis went, for the log. */
export interface AnalysisPass {
  gpuUsed?: boolean;
  candidatesFound?: number;
  candidatesReturned?: number;
}

/** What `neat-ai/src/discovery/analysis.rs` found. Empty lists are left out. */
export interface NeuronFindings {
  /** Synapses worth adding, the best first. */
  helpfulSynapses?: CandidateSynapse[];
  /** The synapse that does most harm. */
  harmfulSynapse?: CandidateSynapse;
  /** Neurons worth adding, the best first. */
  helpfulNeurons?: CandidateNeuron[];
  /** Changes that only help together. */
  coordinatedStructuralCandidates?: CoordinatedStructuralCandidate[];
  synapses?: AnalysisPass;
  neurons?: AnalysisPass;
  /** Whether the analysis was stopped before every neuron was done. */
  cutShort: boolean;
  lines: { level: "debug" | "info" | "warn" | "error"; text: string }[];
}

/**
 * Looks in what discovery recorded for synapses and neurons to add, and for
 * synapses to remove. This needs a GPU. This thread goes on in the meantime.
 *
 * @throws DiscoveryError when the GPU may not or cannot be used, or when the
 *   analysis fails.
 */
export async function analyseNeurons(
  { creature, ...request }: NeuronAnalysisRequest,
): Promise<NeuronFindings> {
  const refused = discoveryGpuRefusalReason();
  if (refused !== undefined) {
    throw new DiscoveryError(refused, "GPU_UNAVAILABLE");
  }
  if (!(await isRustGpuAvailable())) {
    throw new DiscoveryError("GPU adapter not available", "GPU_UNAVAILABLE");
  }

  // A worker has the GPU process that its parent opened. Without a worker, one
  // is opened for this analysis alone.
  const inherited = discoveryNativeLifecycleId();
  const own = inherited === undefined
    ? openWorkerDiscoveryGpuLifecycle()
    : undefined;
  const gpuLifecycle = inherited ?? own?.id;
  if (gpuLifecycle === undefined) {
    throw new DiscoveryError("GPU process unavailable", "GPU_UNAVAILABLE");
  }
  try {
    return await callNeatAiAsync("discovery.analyseNeurons", {
      creature: exportJSON(creature),
      ...request,
      gpuLifecycle,
    });
  } finally {
    if (own !== undefined) own.release(await own.closeAdmission(0));
  }
}
