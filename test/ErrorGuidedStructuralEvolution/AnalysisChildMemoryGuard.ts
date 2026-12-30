/**
 * The live memory guard around an analysis pass (Issue #4200).
 *
 * GPU analysis runs in an isolated child whose resident memory is not part of
 * host RSS. These tests run a pass with host RSS below the native budget and
 * host-plus-child RSS above it: the pass is cancelled. A healthy one is left
 * alone.
 */
import { usualConfig } from "@config/NeatConfig.ts";
import { assertEquals } from "@std/assert";
import {
  type DiscoveryAnalysisMemoryDeps,
  runAnalysisUnderMemoryGuard,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryAnalysisMemory.ts";
import type { RequiredMemoryConfig } from "@config/MemoryConfig.ts";
import type { MemoryUsageSample } from "@neat/MemoryMonitor.ts";
import { SILENT_LOGGER } from "@utils/Logger.ts";

const MB = 1024 * 1024;

const memoryConfig: RequiredMemoryConfig = {
  ...usualConfig().memory,
  nativeBudgetBytes: 1000 * MB,
};

/** Host RSS 400 MB, healthy V8 heap: below the 1000 MB native budget alone. */
const hostProvider = (): MemoryUsageSample => ({
  rss: 400 * MB,
  heapTotal: 100 * MB,
  heapUsed: 10 * MB,
  external: 0,
  heapLimit: 1000 * MB,
});

/**
 * Runs a pass beside a child of `childBytes`. It ends once it is cancelled when
 * `endsOnCancel`, and otherwise at once.
 */
function guardedPass(childBytes: number, endsOnCancel: boolean) {
  const cancelled = Promise.withResolvers<void>();
  const deps: DiscoveryAnalysisMemoryDeps = {
    usageBytes: () => undefined,
    childResidentBytes: () => childBytes,
    cancelMemoryPressure: () => {
      cancelled.resolve();
      return true;
    },
  };
  return runAnalysisUnderMemoryGuard(
    memoryConfig,
    async () => {
      if (endsOnCancel) await cancelled.promise;
      return "found";
    },
    { logger: SILENT_LOGGER, deps, provider: hostProvider, intervalMs: 5 },
  );
}

Deno.test("child RSS pushing combined memory over budget cancels the pass (Issue #4200)", async () => {
  // 400 MB host is within the 1000 MB budget; 700 MB of children is not.
  const { cancelled } = await guardedPass(700 * MB, true);
  assertEquals(cancelled, true);
});

Deno.test("child RSS within the combined budget leaves the pass alone (Issue #4200)", async () => {
  const outcome = await guardedPass(100 * MB, false);
  assertEquals(outcome, { value: "found", cancelled: false });
});
