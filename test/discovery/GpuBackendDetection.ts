/** What `getGpuBackendInfo()` says of the GPU (Issue #1864). */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { getGpuBackendInfo } from "@discovery/DiscoveryGpu.ts";
import { closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";

// The library may hold a handle that outlives a test.
const HOW = { sanitizeResources: false, sanitizeOps: false };

Deno.test(
  "there is a GPU with a name, or a reason why there is none",
  HOW,
  async () => {
    const { available, backendName, reason } = await getGpuBackendInfo();
    if (available) {
      const names = ["metal", "vulkan", "dx12", "gl"];
      assert(names.includes(backendName?.toLowerCase() ?? ""), backendName);
    } else {
      assertEquals(typeof reason, "string");
    }
  },
);

Deno.test("asked twice, it says the same", HOW, async () => {
  assertEquals(await getGpuBackendInfo(), await getGpuBackendInfo());
});

Deno.test({
  name: "without permission to open the library, that is the reason",
  permissions: { read: true, env: true, ffi: false },
  fn: async () => {
    closeNeatAiLibrary();
    const { available, reason } = await getGpuBackendInfo();
    assertEquals(available, false);
    assertStringIncludes(reason ?? "", "--allow-ffi");
  },
});
