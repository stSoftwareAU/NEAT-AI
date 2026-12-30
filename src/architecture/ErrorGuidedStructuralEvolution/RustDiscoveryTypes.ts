/** What the Rust library is asked, and what it answers, as JSON. */

/**
 * Reports the outcome of the Rust GPU availability probe invoked during
 * discovery setup.
 *
 * When the Rust library supports it, the probe also reports which wgpu
 * backend was selected (Metal, Vulkan, DX12, OpenGL) and the adapter name,
 * enabling cross-platform GPU diagnostics.
 */
export interface RustCheckGpuResult {
  success: boolean;
  gpuAvailable: boolean;
  /** wgpu backend name, e.g. "metal", "vulkan", "dx12", "gl". */
  backend?: string;
  /** wgpu backend name (legacy alias for `backend`). */
  backendName?: string;
  /** GPU adapter/device name, e.g. "Apple M1 Pro". */
  adapterName?: string;
  error?: string;
}

/**
 * Reports the NEAT-AI-Discovery library version compiled into the binary.
 */
export interface RustGetVersionResult {
  success: boolean;
  version: string;
  error?: string;
}

/**
 * Input for reading discovery records from Parquet.
 */
export interface RustReadInput {
  "parquet_file": string;
  "neuron_uuid": string;
}

/**
 * Result of reading discovery records from Parquet.
 */
export interface RustReadResult {
  success: boolean;
  records?: Array<{
    obs_index: number;
    neuron_uuid: string;
    value: number | null;
    activation: number;
    errors: number[];
  }>;
  error?: string;
}
