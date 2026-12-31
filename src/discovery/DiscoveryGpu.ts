/**
 * What discovery's GPU is, for whoever wants to know before a search.
 *
 * The Rust library looks for it, in a process of its own, and each search does so
 * itself. See `neat-ai/src/discovery/gpu.rs`.
 *
 * @module DiscoveryGpu
 */

import { callNeatAiAsync, findNeatAiLibrary } from "@utils/NeatAiLibrary.ts";

/** The GPU that discovery can use, or why there is none. */
export interface GpuBackendInfo {
  /** Whether a usable GPU was found. */
  available: boolean;
  /** What reaches it: "Metal", "Vulkan" or "Dx12". */
  backendName?: string;
  /** Why there is no GPU, when `available` is false. */
  reason?: string;
}

/**
 * Looks for the GPU, off the event loop. A GPU that was found is remembered.
 *
 * It never fails: without the Rust library, or without the permission to use it,
 * that is the reason why there is no GPU. The variable `NEAT_AI_DISCOVERY_GPU` can
 * keep discovery off the GPU, and then the reason names it.
 */
export async function getGpuBackendInfo(): Promise<GpuBackendInfo> {
  try {
    const library = findNeatAiLibrary();
    return await callNeatAiAsync<GpuBackendInfo>("discovery.gpu", { library });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { available: false, reason };
  }
}
