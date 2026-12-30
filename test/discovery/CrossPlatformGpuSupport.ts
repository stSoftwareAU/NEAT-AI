/**
 * Tests for cross-platform GPU support via wgpu abstraction.
 *
 * Issue #1864: what the GPU probe reports about each backend. How an analysis
 * behaves without a GPU is in
 * `test/ErrorGuidedStructuralEvolution/NeuronAnalysis.ts`.
 */
import { assertEquals } from "@std/assert";
import type {
  GpuBackendInfo,
  RustCheckGpuResult,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";

Deno.test("RustCheckGpuResult accepts backend info fields", () => {
  const result: RustCheckGpuResult = {
    success: true,
    gpuAvailable: true,
    backendName: "Metal",
    adapterName: "Apple M1 Pro",
  };

  assertEquals(result.gpuAvailable, true);
  assertEquals(result.backendName, "Metal");
  assertEquals(result.adapterName, "Apple M1 Pro");
});

Deno.test("RustCheckGpuResult works without backend info (older Rust library)", () => {
  const result: RustCheckGpuResult = {
    success: true,
    gpuAvailable: true,
  };

  assertEquals(result.gpuAvailable, true);
  assertEquals(result.backendName, undefined);
  assertEquals(result.adapterName, undefined);
});

Deno.test("RustCheckGpuResult reports Vulkan backend", () => {
  const result: RustCheckGpuResult = {
    success: true,
    gpuAvailable: true,
    backendName: "Vulkan",
    adapterName: "NVIDIA GeForce RTX 3080",
  };

  assertEquals(result.gpuAvailable, true);
  assertEquals(result.backendName, "Vulkan");
  assertEquals(result.adapterName, "NVIDIA GeForce RTX 3080");
});

Deno.test("RustCheckGpuResult reports DX12 backend", () => {
  const result: RustCheckGpuResult = {
    success: true,
    gpuAvailable: true,
    backendName: "Dx12",
    adapterName: "AMD Radeon RX 7900",
  };

  assertEquals(result.gpuAvailable, true);
  assertEquals(result.backendName, "Dx12");
});

Deno.test("RustCheckGpuResult reports no GPU available with reason", () => {
  const result: RustCheckGpuResult = {
    success: true,
    gpuAvailable: false,
    error: "no compatible GPU adapter found",
  };

  assertEquals(result.gpuAvailable, false);
  assertEquals(result.backendName, undefined);
  assertEquals(result.error, "no compatible GPU adapter found");
});

Deno.test("GpuBackendInfo type represents GPU-available state", () => {
  const info: GpuBackendInfo = {
    available: true,
    backendName: "Metal",
    adapterName: "Apple M2",
  };

  assertEquals(info.available, true);
  assertEquals(info.backendName, "Metal");
  assertEquals(info.adapterName, "Apple M2");
});

Deno.test("GpuBackendInfo type represents CPU-fallback state", () => {
  const info: GpuBackendInfo = {
    available: false,
    reason: "no usable GPU detected",
  };

  assertEquals(info.available, false);
  assertEquals(info.reason, "no usable GPU detected");
  assertEquals(info.backendName, undefined);
});
