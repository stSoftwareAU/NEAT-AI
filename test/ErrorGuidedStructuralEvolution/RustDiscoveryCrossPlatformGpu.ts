/**
 * Tests for cross-platform GPU support via wgpu abstraction (Issue #1864).
 *
 * Validates:
 * - GPU backend detection returns a known backend name
 * - Discovery is enabled when library is available (regardless of GPU)
 * - Graceful behaviour when no GPU adapter is present
 * - RustCheckGpuResult type includes backend field
 */
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  closeRustLibrary,
  getRustGpuBackend,
  isRustDiscoveryEnabled,
  isRustGpuAvailable,
  isRustLibraryAvailable,
  shouldSkipRustDiscoveryTests,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";

const KNOWN_BACKENDS = ["metal", "vulkan", "dx12", "gl"];

Deno.test({
  name: "discovery enabled with library available (GPU checked separately)",
  ignore: shouldSkipRustDiscoveryTests(),
  sanitizeResources: false,
  fn: async () => {
    try {
      // When the Rust library is available, discovery should be enabled
      // regardless of whether a GPU is present — the adapter is checked later,
      // at analysis time (Issue #3692).
      const libraryAvailable = isRustLibraryAvailable();
      assert(libraryAvailable, "Rust library should be available");

      const discoveryEnabled = isRustDiscoveryEnabled();
      assert(
        discoveryEnabled,
        "Discovery should be enabled when library is available " +
          "(the GPU adapter is checked at analysis time, not here)",
      );
    } finally {
      closeRustLibrary();
    }
  },
});

Deno.test({
  name: "GPU backend is a known wgpu backend when GPU is available",
  ignore: shouldSkipRustDiscoveryTests(),
  fn: async () => {
    try {
      const gpuAvailable = await isRustGpuAvailable();
      const backend = await getRustGpuBackend();

      if (gpuAvailable) {
        // When GPU is available, backend must be a known wgpu backend
        assertNotEquals(
          backend,
          undefined,
          "Backend should be reported when GPU is available",
        );
        assert(
          KNOWN_BACKENDS.includes(backend!),
          `Backend "${backend}" should be one of: ${KNOWN_BACKENDS.join(", ")}`,
        );
      } else {
        // When GPU is not available, backend should be undefined
        assertEquals(
          backend,
          undefined,
          "Backend should be undefined when no GPU is available",
        );
      }
    } finally {
      closeRustLibrary();
    }
  },
});

Deno.test({
  name: "GPU backend matches platform expectations",
  ignore: shouldSkipRustDiscoveryTests(),
  fn: async () => {
    try {
      const backend = await getRustGpuBackend();

      if (backend !== undefined) {
        // Platform-specific backend expectations
        if (Deno.build.os === "darwin") {
          assertEquals(
            backend,
            "metal",
            "macOS should use Metal backend",
          );
        } else if (Deno.build.os === "linux") {
          assertEquals(
            backend,
            "vulkan",
            "Linux should use Vulkan backend",
          );
        } else if (Deno.build.os === "windows") {
          assertEquals(
            backend,
            "dx12",
            "Windows should use DX12 backend",
          );
        }
      }
    } finally {
      closeRustLibrary();
    }
  },
});

Deno.test({
  name: "discovery does not require GPU — library alone is sufficient",
  ignore: shouldSkipRustDiscoveryTests(),
  fn: async () => {
    try {
      // The key behaviour change from Issue #1864:
      // isRustDiscoveryEnabled() should return true when the library is
      // available, even if no GPU is present — analysis will then refuse each
      // pass, but enablement itself does not depend on the adapter.
      const libraryAvailable = isRustLibraryAvailable();
      if (libraryAvailable) {
        const discoveryEnabled = isRustDiscoveryEnabled();
        assert(
          discoveryEnabled,
          "Discovery must be enabled when library is available. " +
            "The GPU adapter is checked at analysis time, not by this gate.",
        );
      }
    } finally {
      closeRustLibrary();
    }
  },
});
