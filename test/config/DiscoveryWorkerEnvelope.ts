/**
 * Tests for the Discovery worker-memory envelope that becomes the
 * `workerThreadCap` options, and guards against the Discovery-worker OOM on a
 * 16 GB production host.
 *
 * The environment is injected, so they are hermetic and never touch the real
 * process environment.
 */
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { WorkerThreadCapConfig } from "@config/WorkerThreadCapConfig.ts";
import { assertEquals } from "@std/assert";
import { DISCOVERY_HEAP_SIZE_ENV } from "@workers/WorkerHeapBudget.ts";

const ENVELOPE = "DISCOVERY_WORKER_ENVELOPE_MB";
const PER_WORKER_CAP = "DISCOVERY_PER_WORKER_HEAP_CAP_MB";

/** The cap for `workerThreadCap`, on a machine that exports `variables`. */
function resolved(
  variables: Record<string, string>,
  workerThreadCap?: WorkerThreadCapConfig,
) {
  return createNeatConfig({ workerThreadCap }, {
    get: (name) => variables[name],
  }).workerThreadCap;
}

const UNCAPPED = { maxMemoryMB: 0, estimatedMemoryPerWorkerMB: 2048 };

Deno.test("Discovery worker envelope: inactive when the envelope env is unset", () => {
  assertEquals(resolved({}), UNCAPPED);
  // Per-worker present but no envelope → still inactive.
  assertEquals(resolved({ [DISCOVERY_HEAP_SIZE_ENV]: "4096" }), UNCAPPED);
});

Deno.test("Discovery worker envelope: the process heap is the estimate when the planner cap is unset", () => {
  for (const envelope of [7840, 6000]) {
    assertEquals(
      resolved({
        [ENVELOPE]: String(envelope),
        [DISCOVERY_HEAP_SIZE_ENV]: "4096",
      }),
      { maxMemoryMB: envelope, estimatedMemoryPerWorkerMB: 4096 },
    );
  }
});

Deno.test("Discovery worker envelope: planner per-worker cap wins over process heap (GRQ #4069)", () => {
  // Packing density, not the V8 spike ceiling — otherwise the pool collapses to 1.
  assertEquals(
    resolved({
      [ENVELOPE]: "2669",
      [DISCOVERY_HEAP_SIZE_ENV]: "4096",
      [PER_WORKER_CAP]: "266",
    }),
    { maxMemoryMB: 2669, estimatedMemoryPerWorkerMB: 266 },
  );
});

Deno.test("Discovery worker envelope: uses the per-worker cap when the heap is unset", () => {
  assertEquals(resolved({ [ENVELOPE]: "6000", [PER_WORKER_CAP]: "1024" }), {
    maxMemoryMB: 6000,
    estimatedMemoryPerWorkerMB: 1024,
  });
});

Deno.test("Discovery worker envelope: no per-worker source leaves the default estimate", () => {
  assertEquals(resolved({ [ENVELOPE]: "6000" }), {
    maxMemoryMB: 6000,
    estimatedMemoryPerWorkerMB: 2048,
  });
});

Deno.test("Discovery worker envelope: ignores a zero / non-integer / non-numeric envelope", () => {
  for (const bad of ["0", "-1", "1.5", "abc", "", "  "]) {
    assertEquals(
      resolved({ [ENVELOPE]: bad }),
      UNCAPPED,
      `envelope '${bad}' must not activate the cap`,
    );
  }
});

Deno.test("Discovery worker envelope: inactive when the env reader throws (no --allow-env)", () => {
  const throwing = {
    get() {
      throw new Error("NotCapable: env access denied");
    },
  };
  assertEquals(createNeatConfig({}, throwing).workerThreadCap, UNCAPPED);
});

Deno.test("Discovery worker envelope: the caller's own cap stands without an envelope", () => {
  assertEquals(resolved({}, { maxMemoryMB: 1234 }), {
    maxMemoryMB: 1234,
    // One worker has to fit, so the estimate comes down to the budget.
    estimatedMemoryPerWorkerMB: 1234,
  });
});

Deno.test("Discovery worker envelope: fills gaps, and the caller wins on conflict", () => {
  assertEquals(
    resolved(
      { [ENVELOPE]: "7840", [PER_WORKER_CAP]: "266" },
      { maxMemoryMB: 999 },
    ),
    { maxMemoryMB: 999, estimatedMemoryPerWorkerMB: 266 },
  );
});
