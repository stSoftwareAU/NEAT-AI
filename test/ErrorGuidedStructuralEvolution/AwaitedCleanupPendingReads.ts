/**
 * Issue #4280: with `NEAT_DISCOVERY_AWAIT_CLEANUP=1` (GRQ production), a
 * focus-neuron record read that never settles must not hold `recordDirectory`
 * pending forever. Cleanup drains in-flight reads before it releases anything,
 * so an unbounded wait on it meant the request never answered.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path/join";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { recordDirectory } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverDirectory.ts";
import type { DiscoverStructureDeps } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type {
  RustMergeParquetInput,
  RustMergeParquetResult,
  RustReadResult,
  RustRecordInput,
  RustRecordResult,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import { awaitDiscoveryCleanup } from "@discovery/DiscoveryCleanupBarrier.ts";
import { getLogger, type Logger, setLogger } from "@utils/Logger.ts";
import { initWasmForTests } from "../_initWasm.ts";

/** Injected rather than set on the process (Issue #4034). */
const awaitCleanupEnv = {
  get: (key: string) =>
    key === "NEAT_DISCOVERY_AWAIT_CLEANUP" ? "1" : undefined,
};

function makeCreature(hiddenCount = 1): Creature {
  const hidden = Array.from(
    { length: hiddenCount },
    (_, i) => `hidden-${i + 1}`,
  );
  const creature = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      ...hidden.map((uuid) => ({
        type: "hidden" as const,
        uuid,
        squash: "IDENTITY",
        bias: 0,
      })),
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: hidden.flatMap((uuid) => [
      { fromUUID: "input-0", toUUID: uuid, weight: 0.5 },
      { fromUUID: uuid, toUUID: "output-0", weight: 0.5 },
    ]),
  });
  creature.validate();
  CreatureUtil.makeUUID(creature);
  return creature;
}

async function writeDataFiles(dir: string): Promise<void> {
  const buffer = new Float32Array(8);
  for (let i = 0; i < 4; i++) {
    buffer[i * 2] = i;
    buffer[i * 2 + 1] = i * 2;
  }
  await Deno.writeFile(
    join(dir, "sample-0.bin"),
    new Uint8Array(buffer.buffer),
  );
}

function captureLogs(): {
  messages: string[];
  cleanupFinished: Promise<void>;
  restore: () => void;
} {
  const messages: string[] = [];
  let finish!: () => void;
  const cleanupFinished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const original = getLogger();
  const push = (level: string) => (...args: unknown[]) => {
    const line = `${level}: ${args.map(String).join(" ")}`;
    messages.push(line);
    if (line.includes("cleanup complete") || line.includes("cleanup failed")) {
      finish();
    }
  };
  const capturing: Logger = {
    debug: push("debug"),
    info: push("info"),
    warn: push("warn"),
    error: push("error"),
  };
  setLogger(capturing);
  return { messages, cleanupFinished, restore: () => setLogger(original) };
}

/**
 * Waits for the background cleanup, bounded so a failure before cleanup starts
 * cannot hang the test or hide the original error.
 */
async function boundedCleanupWait(finished: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      finished,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

Deno.test("recordDirectory answers when an awaited cleanup is draining a read that never settles", async () => {
  await initWasmForTests();
  const tempDir = await Deno.makeTempDir({ prefix: "discovery-pending-" });
  const capture = captureLogs();

  let openGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });
  let armedReads = 0;

  const deps: Partial<DiscoverStructureDeps> = {
    env: awaitCleanupEnv,
    isRustDiscoveryEnabled: () => true,
    isRustLibraryAvailable: () => true,
    recordDiscovery: (input: RustRecordInput): RustRecordResult => {
      const file = `chunk-${crypto.randomUUID()}.parquet`;
      Deno.writeTextFileSync(join(input.temp_dir, file), "placeholder");
      return { success: true, temp_dir: input.temp_dir, file };
    },
    mergeDiscoveryParquet: (
      input: RustMergeParquetInput,
    ): RustMergeParquetResult => {
      Deno.writeTextFileSync(input.outputFile, "merged");
      return { success: true, outputFile: input.outputFile };
    },
    // Native analysis unavailable.
    analyzeParallel: () => null,
    readDiscoveryRecords: async (): Promise<RustReadResult> => {
      armedReads++;
      await gate;
      return { success: true, records: [] };
    },
  };

  let watchdog: ReturnType<typeof setTimeout> | undefined;
  try {
    await writeDataFiles(tempDir);
    const creature = makeCreature();
    const runDirName = CreatureUtil.makeUUID(creature);
    const config = createNeatConfig({
      costName: "MSE",
      costOfGrowth: 0,
      discoverySampleRate: 1,
      discoveryBatchSize: 1,
      discoveryRustFlushRecords: 2,
      discoveryMaxNeurons: 1,
      threads: 1,
      log: 0,
      // Verbose so the background cleanup logs its own completion line.
      verbose: true,
      // createNeatConfig installs its own global logger, so hand it ours.
      logger: getLogger(),
      discoveryBaseDirectory: join(tempDir, "discovery"),
      discoveryFocusNeuronUUIDs: ["hidden-1"],
      discoveryRecordTimeOutMinutes: 1,
      discoveryAnalysisTimeoutMinutes: 0.05,
      discoveryAnalysisPerChunkMaxMs: 0,
    });

    // A hang bound, not a measurement.
    const outcome = await Promise.race([
      recordDirectory(creature, tempDir, config, deps).then((result) => ({
        result,
      })),
      new Promise<"watchdog">((resolve) => {
        watchdog = setTimeout(() => resolve("watchdog"), 20_000);
      }),
    ]);
    clearTimeout(watchdog);

    assert(
      outcome !== "watchdog",
      "recordDirectory never answered while a record read was pending",
    );
    assert(
      armedReads > 0,
      "no read was armed, so cleanup had nothing to wait on",
    );
    assert(
      capture.messages.some((m) =>
        m.startsWith("warn:") && m.includes("cleanup still running") &&
        m.includes("still draining in-flight data reads")
      ),
      `expected a 'cleanup still running' WARN: ${
        JSON.stringify(capture.messages)
      }`,
    );
    // Native analysis was unavailable, so the loop produced nothing and
    // stalled out at the analysis deadline.
    assertEquals(outcome.result.analysisOutcome, "stalled");

    // The barrier must not hold writers for a drain that was abandoned.
    const before = capture.messages.length;
    await awaitDiscoveryCleanup(runDirName, 5_000);
    assertEquals(
      capture.messages.slice(before).filter((m) =>
        m.includes("cleanup still running after")
      ),
      [],
      "barrier still held after the drain was abandoned",
    );
  } finally {
    clearTimeout(watchdog);
    openGate();
    // Wait for the background cleanup to finish before removing the dir.
    await boundedCleanupWait(capture.cleanupFinished);
    capture.restore();
    try {
      // deno-lint-ignore no-sync-fn-in-async-fn
      Deno.removeSync(tempDir, { recursive: true });
    } catch {
      // Ignore cleanup errors
    }
  }
});

Deno.test("recordDirectory rejects with the original error when the error-path cleanup is draining a read that never settles", async () => {
  await initWasmForTests();
  const tempDir = await Deno.makeTempDir({ prefix: "discovery-error-path-" });
  const capture = captureLogs();

  let openGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });
  // Two focus neurons in one chunk. Both the squash and the harmful-neuron
  // analysis read each of them, in an order that is not fixed. Every read of
  // `hidden-1` fails, so the squash analysis always rejects with the original
  // error whichever read comes first (the harmful-neuron analysis catches its
  // own). Every read of `hidden-2` is held open, so the harmful-neuron
  // analysis is still pending when the error reaches cleanup. The failure
  // waits until both `hidden-2` reads are held, so that is always true.
  let heldReads = 0;
  let bothHeld!: () => void;
  const readsHeld = new Promise<void>((resolve) => {
    bothHeld = resolve;
  });

  const deps: Partial<DiscoverStructureDeps> = {
    env: awaitCleanupEnv,
    isRustDiscoveryEnabled: () => true,
    isRustLibraryAvailable: () => true,
    recordDiscovery: (input: RustRecordInput): RustRecordResult => {
      const file = `chunk-${crypto.randomUUID()}.parquet`;
      Deno.writeTextFileSync(join(input.temp_dir, file), "placeholder");
      return { success: true, temp_dir: input.temp_dir, file };
    },
    mergeDiscoveryParquet: (
      input: RustMergeParquetInput,
    ): RustMergeParquetResult => {
      Deno.writeTextFileSync(input.outputFile, "merged");
      return { success: true, outputFile: input.outputFile };
    },
    analyzeParallel: () => null,
    readDiscoveryRecords: async (input): Promise<RustReadResult> => {
      if (input.neuron_uuid === "hidden-1") {
        await readsHeld;
        throw new Error("record read failed");
      }
      if (++heldReads >= 2) bothHeld();
      await gate;
      return { success: true, records: [] };
    },
  };

  let watchdog: ReturnType<typeof setTimeout> | undefined;
  try {
    await writeDataFiles(tempDir);
    const creature = makeCreature(2);
    const config = createNeatConfig({
      costName: "MSE",
      costOfGrowth: 0,
      discoverySampleRate: 1,
      discoveryBatchSize: 1,
      discoveryRustFlushRecords: 2,
      discoveryMaxNeurons: 2,
      discoveryAnalysisChunkSize: 2,
      threads: 1,
      log: 0,
      verbose: true,
      logger: getLogger(),
      discoveryBaseDirectory: join(tempDir, "discovery"),
      discoveryFocusNeuronUUIDs: ["hidden-1", "hidden-2"],
      discoveryRecordTimeOutMinutes: 1,
      discoveryAnalysisTimeoutMinutes: 0.05,
      discoveryAnalysisPerChunkMaxMs: 0,
    });

    // A hang bound, not a measurement.
    const outcome = await Promise.race([
      recordDirectory(creature, tempDir, config, deps).then(
        () => "answered" as const,
        (error: unknown) => ({ error }),
      ),
      new Promise<"watchdog">((resolve) => {
        watchdog = setTimeout(() => resolve("watchdog"), 20_000);
      }),
    ]);
    clearTimeout(watchdog);

    assert(
      outcome !== "watchdog",
      "recordDirectory neither answered nor rejected while a read was pending",
    );
    assert(outcome !== "answered", "expected recordDirectory to reject");
    assert(
      outcome.error instanceof Error &&
        outcome.error.message.includes("record read failed"),
      `expected the original error, got: ${String(outcome.error)}`,
    );
    assert(
      heldReads >= 2,
      "the harmful-neuron read was not left pending, so cleanup had nothing to wait on",
    );
  } finally {
    clearTimeout(watchdog);
    openGate();
    await boundedCleanupWait(capture.cleanupFinished);
    capture.restore();
    try {
      // deno-lint-ignore no-sync-fn-in-async-fn
      Deno.removeSync(tempDir, { recursive: true });
    } catch {
      // Ignore cleanup errors
    }
  }
});

Deno.test("recordDirectory answers when native focus ranking never settles past the analysis deadline", async () => {
  await initWasmForTests();
  const tempDir = await Deno.makeTempDir({ prefix: "discovery-ranking-" });
  const capture = captureLogs();

  let openGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });
  let rankCalls = 0;

  const deps: Partial<DiscoverStructureDeps> = {
    env: awaitCleanupEnv,
    isRustDiscoveryEnabled: () => true,
    isRustLibraryAvailable: () => true,
    recordDiscovery: (input: RustRecordInput): RustRecordResult => {
      const file = `chunk-${crypto.randomUUID()}.parquet`;
      Deno.writeTextFileSync(join(input.temp_dir, file), "placeholder");
      return { success: true, temp_dir: input.temp_dir, file };
    },
    mergeDiscoveryParquet: (
      input: RustMergeParquetInput,
    ): RustMergeParquetResult => {
      Deno.writeTextFileSync(input.outputFile, "merged");
      return { success: true, outputFile: input.outputFile };
    },
    analyzeParallel: () => null,
    readDiscoveryRecords: (): RustReadResult => ({
      success: true,
      records: [],
    }),
    // Native ranking that never settles until the test opens the gate.
    rankFocusNeurons: (async () => {
      rankCalls++;
      await gate;
      throw new Error("ranking released after the test finished");
    }) as unknown as DiscoverStructureDeps["rankFocusNeurons"],
  };

  let watchdog: ReturnType<typeof setTimeout> | undefined;
  try {
    await writeDataFiles(tempDir);
    const creature = makeCreature();
    const config = createNeatConfig({
      costName: "MSE",
      costOfGrowth: 0,
      discoverySampleRate: 1,
      discoveryBatchSize: 1,
      discoveryRustFlushRecords: 2,
      discoveryMaxNeurons: 1,
      threads: 1,
      log: 0,
      verbose: true,
      logger: getLogger(),
      discoveryBaseDirectory: join(tempDir, "discovery"),
      // No discoveryFocusNeuronUUIDs: weighted focus selection runs.
      discoveryRecordTimeOutMinutes: 1,
      discoveryAnalysisTimeoutMinutes: 0.05,
      discoveryAnalysisPerChunkMaxMs: 0,
    });

    // A hang bound, not a measurement.
    const outcome = await Promise.race([
      recordDirectory(creature, tempDir, config, deps).then((result) => ({
        result,
      })),
      new Promise<"watchdog">((resolve) => {
        watchdog = setTimeout(() => resolve("watchdog"), 20_000);
      }),
    ]);
    clearTimeout(watchdog);

    assert(
      outcome !== "watchdog",
      "recordDirectory never answered while native focus ranking was pending",
    );
    assert(
      rankCalls > 0,
      "native focus ranking was never reached, so the test proves nothing",
    );
    assertEquals(outcome.result.analysisOutcome, "analysis-timeout");
    assert(
      capture.messages.some((m) =>
        m.startsWith("warn:") && m.includes("focus selection")
      ),
      `expected a 'focus selection' WARN: ${JSON.stringify(capture.messages)}`,
    );
  } finally {
    clearTimeout(watchdog);
    openGate();
    await boundedCleanupWait(capture.cleanupFinished);
    capture.restore();
    try {
      // deno-lint-ignore no-sync-fn-in-async-fn
      Deno.removeSync(tempDir, { recursive: true });
    } catch {
      // Ignore cleanup errors
    }
  }
});
