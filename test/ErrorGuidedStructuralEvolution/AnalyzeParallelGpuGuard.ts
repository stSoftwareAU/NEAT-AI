/**
 * Tests for analyzeParallel GPU availability guard (Issue #2115).
 *
 * Validates that analyzeParallel() returns a graceful failure when GPU is
 * unavailable and requireGpu is not explicitly set to false, preventing
 * Rust thread panics from hard assert! statements.
 */
import { assertEquals } from "@std/assert";
import { analyzeParallel } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts";
import {
  isRustGpuAvailable,
  isRustLibraryAvailable,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import type { RustParallelAnalysisInput } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryTypes.ts";

/**
 * Build a minimal (but structurally valid) parallel-analysis input.
 *
 * The parquet path and the focus neuron do not need to exist — a `requireGpu`
 * call is refused by the TypeScript guard before any FFI interaction, and a
 * `requireGpu: false` call is refused by Discovery's GPU check before any
 * parquet I/O.
 *
 * The creature, however, must satisfy Discovery's `CreatureJson` contract:
 * `input` and `output` (the observation and action widths) are **required** and
 * must be `>= 1`. Omitting them makes Discovery reject the whole payload with
 * `missing field 'input'` / `errorKind: "data_validation"` long before it
 * classifies GPU availability (Issue #3886). The return type is annotated —
 * not cast — so the compiler enforces that contract on every future edit.
 */
function buildStubInput(
  overrides: Partial<RustParallelAnalysisInput> = {},
): RustParallelAnalysisInput {
  return {
    parquetFile: "/tmp/nonexistent.parquet",
    creature: {
      neurons: [],
      synapses: [],
      input: 1,
      output: 1,
    },
    focusNeurons: ["test-neuron-uuid"],
    ...overrides,
  };
}

Deno.test({
  name:
    "analyzeParallel returns graceful failure when library available but GPU unavailable",
  ignore: !isRustLibraryAvailable() || await isRustGpuAvailable(),
  sanitizeResources: false,
  fn: async () => {
    // When the library is loaded but no GPU is detected, calling
    // analyzeParallel with requireGpu unset (defaults to requiring GPU)
    // should return a failure result without calling into Rust FFI.
    const input = buildStubInput();
    const result = await analyzeParallel(input);

    assertEquals(result?.success, false);
    assertEquals(
      typeof result?.error,
      "string",
      "Error message should be a string",
    );
    // The error should mention GPU unavailability
    assertEquals(
      result?.error?.includes("GPU adapter not available"),
      true,
      `Error should mention GPU adapter, got: ${result?.error}`,
    );
  },
});

Deno.test({
  name: "analyzeParallel proceeds when requireGpu is false even without GPU",
  ignore: !isRustLibraryAvailable(),
  sanitizeResources: false,
  fn: async () => {
    // When requireGpu is explicitly false, the guard should not block the call.
    // The call may still fail for other reasons (e.g. invalid parquet file),
    // but it should NOT fail with "GPU adapter not available".
    const input = buildStubInput({ requireGpu: false });
    const result = await analyzeParallel(input);

    if (result !== null && !result.success) {
      // If it failed, it should NOT be because of the GPU guard
      assertEquals(
        result.error?.includes("GPU adapter not available"),
        false,
        `Should not get GPU guard error when requireGpu=false, got: ${result.error}`,
      );
    }
    // If result is null (library unavailable) or success, that's fine too
  },
});

Deno.test({
  name:
    "analyzeParallel with requireGpu=false returns structured Rust error when GPU unavailable (Issue #2116)",
  ignore: !isRustLibraryAvailable() || await isRustGpuAvailable(),
  sanitizeResources: false,
  fn: async () => {
    // Issue #2116: When requireGpu is false and GPU is unavailable, the Rust
    // FFI layer should return a structured error classifying the failure as
    // permanently GPU-related instead of panicking via assert!.
    //
    // Issue #3892: the classification arrives in Discovery's snake_case wire
    // spelling — `gpu_permanent`, not the Rust variant name `GpuPermanent`.
    const input = buildStubInput({ requireGpu: false });
    const result = await analyzeParallel(input);

    // The TypeScript guard allows this through (requireGpu === false),
    // so the call reaches the Rust layer which returns a structured error.
    if (result !== null) {
      assertEquals(
        result.success,
        false,
        "Should fail because GPU is unavailable",
      );
      assertEquals(
        typeof result.error,
        "string",
        "Error message should be present from Rust layer",
      );
      assertEquals(
        result.errorKind,
        "gpu_permanent",
        "Rust should classify GPU unavailability as gpu_permanent",
      );
    }
  },
});

Deno.test({
  name: "analyzeParallel returns null when library is unavailable",
  ignore: isRustLibraryAvailable(),
  fn: async () => {
    const input = buildStubInput();
    const result = await analyzeParallel(input);
    assertEquals(
      result,
      null,
      "Should return null when library is unavailable",
    );
  },
});
