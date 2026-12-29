import type { NeuronFindings } from "@architecture/ErrorGuidedStructuralEvolution/NeuronAnalysis.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";

/** Stands in for the native analysis where a test has no real recording. */
export function noFindings(): Promise<NeuronFindings> {
  return Promise.resolve({ cutShort: false, lines: [] });
}

/** Stands in for the native analysis on a machine without a GPU. */
export function noGpu(): Promise<NeuronFindings> {
  return Promise.reject(
    new DiscoveryError("GPU adapter not available", "GPU_UNAVAILABLE"),
  );
}
