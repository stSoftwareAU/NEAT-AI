/**
 * The live memory guard around an analysis pass (Issue #4200).
 *
 * GPU analysis runs in an isolated child whose resident memory is not part of
 * host RSS. These tests drive `ensureRustCombinedAnalysis` — the production
 * entry every discovery pass goes through — with host RSS below the native
 * budget and host-plus-child RSS above it, and assert the outcome: the pass is
 * cancelled and contributes no candidates. A healthy run is left alone.
 */
import { usualConfig } from "@config/NeatConfig.ts";
import { assert, assertEquals } from "@std/assert";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import { ensureRustCombinedAnalysis } from "@architecture/ErrorGuidedStructuralEvolution/RustAnalysisCache.ts";
import type { DiscoverStructureDeps } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type {
  RustParallelAnalysisInput,
  RustParallelAnalysisResult,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import type { DiscoveryAnalysisMemoryDeps } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryAnalysisMemory.ts";
import type { RequiredMemoryConfig } from "@config/MemoryConfig.ts";
import type { MemoryUsageSample } from "@neat/MemoryMonitor.ts";
import type { Logger } from "@utils/Logger.ts";
import { initWasmForTests } from "../_initWasm.ts";

const MB = 1024 * 1024;

function makeTestCreature(): Creature {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { uuid: "hidden-a", type: "hidden", squash: IDENTITY.NAME, bias: 0 },
      { uuid: "output-0", type: "output", squash: IDENTITY.NAME, bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "hidden-a", weight: -0.5 },
      { fromUUID: "hidden-a", toUUID: "output-0", weight: 0.25 },
    ],
  };
  const creature = Creature.fromJSON(json);
  creature.validate();
  CreatureUtil.makeUUID(creature);
  return creature;
}

const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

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

const withCandidates: RustParallelAnalysisResult = {
  success: true,
  helpfulSynapses: [{ from: 0, to: 1 } as never],
  synapseDiagnostics: [],
};

/**
 * An analysis that finishes only once memory pressure cancels it (when
 * `endsOnCancel`) or immediately — and then returns candidates either way, the
 * way a native pass that ignored the cancellation would.
 */
function makeRun(endsOnCancel: boolean) {
  let release!: () => void;
  const cancelled = new Promise<void>((resolve) => release = resolve);
  const memoryDeps = (childBytes: number): DiscoveryAnalysisMemoryDeps => ({
    usageBytes: () => undefined,
    childResidentBytes: () => childBytes,
    cancelMemoryPressure: () => {
      release();
      return true;
    },
  });
  const deps: DiscoverStructureDeps = {
    isRustDiscoveryEnabled: () => true,
    isRustLibraryAvailable: () => true,
    recordDiscovery: () => ({ success: true, file: "chunk.parquet" }),
    mergeDiscoveryParquet: () => ({
      success: true,
      outputFile: "merged.parquet",
    }),
    analyzeParallel: async (_input: RustParallelAnalysisInput) => {
      if (endsOnCancel) await cancelled;
      return withCandidates;
    },
    readDiscoveryRecords: () => ({ success: true, records: [] }),
  };
  return { deps, memoryDeps };
}

async function analyse(
  deps: DiscoverStructureDeps,
  memoryDeps: DiscoveryAnalysisMemoryDeps,
) {
  await initWasmForTests();
  const creature = makeTestCreature();
  const output = creature.neurons.find((n) => n.type === "output")!;
  return ensureRustCombinedAnalysis(
    creature,
    "/tmp/discovery-test.parquet",
    deps,
    undefined,
    undefined,
    [output.id],
    true,
    false,
    () => {},
    undefined,
    undefined,
    undefined,
    {
      memoryConfig,
      logger: silentLogger,
      deps: memoryDeps,
      provider: hostProvider,
      intervalMs: 5,
    },
  );
}

Deno.test("child RSS pushing combined memory over budget cancels the pass and drops its candidates (Issue #4200)", async () => {
  const { deps, memoryDeps } = makeRun(true);
  // 400 MB host is within the 1000 MB budget; 700 MB of children is not.
  const outcome = await analyse(deps, memoryDeps(700 * MB));
  assertEquals(outcome.result, undefined, "a cancelled pass has no candidates");
  assertEquals(outcome.cache, undefined, "a cancelled pass is not cached");
});

Deno.test("child RSS within the combined budget leaves the pass alone (Issue #4200)", async () => {
  const { deps, memoryDeps } = makeRun(false);
  const outcome = await analyse(deps, memoryDeps(100 * MB));
  assert(outcome.result?.synapse, "a healthy pass keeps its candidates");
  assertEquals(outcome.result.synapse.helpfulSynapses?.length, 1);
});
