/**
 * Barrel re-export for the Rust discovery FFI interface.
 *
 * This module re-exports all Rust discovery types, functions, and utilities
 * from their focused sub-modules to maintain backwards compatibility.
 */

// Types
export type {
  RustCheckGpuResult,
  RustGetVersionResult,
  RustReadInput,
  RustReadResult,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryTypes.ts";

// Library management and availability
export {
  assertRustDiscoveryAvailable,
  cancelAnalysisMemoryPressure,
  closeRustLibrary,
  getDiscoveryMemoryUsageBytes,
  getDiscoveryVersion,
  getGpuBackendInfo,
  getRustGpuBackend,
  isRustDiscoveryEnabled,
  isRustGpuAvailable,
  isRustLibraryAvailable,
  loadRustLibrary,
  rustLibraryExists,
  shouldSkipRustDiscoveryTests,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";

export type { GpuBackendInfo } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";

// FFI operations
export {
  readDiscoveryRecords,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts";
