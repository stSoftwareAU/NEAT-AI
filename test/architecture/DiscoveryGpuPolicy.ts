/**
 * `NEAT_AI_DISCOVERY_GPU` policy (Issue #4200).
 *
 * The environment reader is injected, so these cases never touch the real
 * process environment (AGENTS.md: no `Deno.env.set` / `Deno.env.delete` in
 * tests). The end-to-end behaviour is covered by
 * `DiscoveryGpuOffProcess.ts`, which runs in a child process.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  DISCOVERY_GPU_ENV,
  discoveryGpuDisabledReason,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryGpuPolicy.ts";
import type { EnvReader } from "@workers/WorkerHeapBudget.ts";

/** A reader that answers only for `NEAT_AI_DISCOVERY_GPU`. */
function envWith(value: string | undefined): EnvReader {
  return {
    get: (key: string) => (key === DISCOVERY_GPU_ENV ? value : undefined),
  };
}

Deno.test("DISCOVERY_GPU_ENV is NEAT_AI_DISCOVERY_GPU", () => {
  assertEquals(DISCOVERY_GPU_ENV, "NEAT_AI_DISCOVERY_GPU");
});

Deno.test("discoveryGpuDisabledReason: unset or blank leaves the GPU allowed", () => {
  assertEquals(discoveryGpuDisabledReason(envWith(undefined)), undefined);
  assertEquals(discoveryGpuDisabledReason(envWith("")), undefined);
  assertEquals(discoveryGpuDisabledReason(envWith("   ")), undefined);
});

Deno.test("discoveryGpuDisabledReason: off values disable the GPU and name the variable", () => {
  for (const value of ["off", " OFF "]) {
    const reason = discoveryGpuDisabledReason(envWith(value));
    assert(
      reason !== undefined,
      `${JSON.stringify(value)} must disable the GPU`,
    );
    assertStringIncludes(reason, "NEAT_AI_DISCOVERY_GPU");
    assertStringIncludes(reason, "disables");
  }
});

Deno.test("discoveryGpuDisabledReason: on values leave the GPU allowed", () => {
  for (const value of ["on", "auto", " ON "]) {
    assertEquals(
      discoveryGpuDisabledReason(envWith(value)),
      undefined,
      `${JSON.stringify(value)} must leave the GPU allowed`,
    );
  }
});

Deno.test("discoveryGpuDisabledReason: an unrecognised value fails closed", () => {
  const reason = discoveryGpuDisabledReason(envWith("bogus"));
  assert(reason !== undefined, "an unrecognised value must disable the GPU");
  assertStringIncludes(reason, "not a recognised value");
});

Deno.test("discoveryGpuDisabledReason: values Discovery rejects fail closed, so both sides agree", () => {
  for (
    const value of ["1", "true", "yes", "0", "false", "no", "none", "disabled"]
  ) {
    const reason = discoveryGpuDisabledReason(envWith(value));
    assert(
      reason !== undefined,
      `${JSON.stringify(value)} must disable the GPU`,
    );
    assertStringIncludes(reason, "not a recognised value");
    assertStringIncludes(reason, JSON.stringify(value));
  }
});

Deno.test("discoveryGpuDisabledReason: an unrecognised value is echoed truncated to 32 characters", () => {
  const reason = discoveryGpuDisabledReason(envWith("x".repeat(100)));
  assert(reason !== undefined, "an unrecognised value must disable the GPU");
  assertStringIncludes(reason, `"${"x".repeat(32)}"`);
  assert(
    !reason.includes("x".repeat(33)),
    "the echo must stop at 32 characters",
  );
});

Deno.test("discoveryGpuDisabledReason: an env reader that throws leaves behaviour unchanged", () => {
  const throwing: EnvReader = {
    get: () => {
      throw new Error("--allow-env not granted");
    },
  };
  assertEquals(discoveryGpuDisabledReason(throwing), undefined);
});
