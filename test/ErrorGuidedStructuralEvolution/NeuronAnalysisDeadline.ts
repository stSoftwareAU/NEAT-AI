/**
 * Deadline and per-neuron tracing for the JS-side squash and harmful-neuron
 * analysis (Issue #4280).
 *
 * Background: when native analysis is unavailable the squash and harmful
 * neuron analysers run per neuron in JavaScript. They used to run silently
 * past their deadline. These tests verify that a chunk deadline stops each
 * neuron before its records are loaded, and that every neuron logs its entry
 * and exit so a slow run can be traced.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { stub } from "@std/testing/mock";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import {
  DiscoverStructure,
  type DiscoverStructureDeps,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import { buildWireToRuntimeIdMap } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryWireIdentity.ts";
import {
  runTracedNeuronAnalysis,
} from "@architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts";
import { Creature } from "@creature";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import { getLogger, type Logger, setLogger } from "@utils/Logger.ts";
import { initWasmForTests } from "../_initWasm.ts";

interface CapturedLog {
  level: "debug" | "info" | "warn" | "error";
  message: string;
}

function captureLogs(): { logs: CapturedLog[]; restore: () => void } {
  const logs: CapturedLog[] = [];
  const original = getLogger();
  const capturing: Logger = {
    debug: (...args: unknown[]) =>
      logs.push({ level: "debug", message: args.map(String).join(" ") }),
    info: (...args: unknown[]) =>
      logs.push({ level: "info", message: args.map(String).join(" ") }),
    warn: (...args: unknown[]) =>
      logs.push({ level: "warn", message: args.map(String).join(" ") }),
    error: (...args: unknown[]) =>
      logs.push({ level: "error", message: args.map(String).join(" ") }),
  };
  setLogger(capturing);
  return { logs, restore: () => setLogger(original) };
}

function makeTestCreature(): Creature {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { uuid: "hidden-a", type: "hidden", squash: IDENTITY.NAME, bias: 0 },
      { uuid: "hidden-b", type: "hidden", squash: IDENTITY.NAME, bias: 0 },
      { uuid: "output-0", type: "output", squash: IDENTITY.NAME, bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-a", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "hidden-b", weight: -0.5 },
      { fromUUID: "hidden-a", toUUID: "output-0", weight: 0.5 },
      { fromUUID: "hidden-b", toUUID: "output-0", weight: 0.25 },
    ],
  };
  const creature = Creature.fromJSON(json);
  creature.validate();
  CreatureUtil.makeUUID(creature);
  return creature;
}

function makeTrainingData(): DataRecordInterface[] {
  const samples: DataRecordInterface[] = [];
  for (let i = 0; i < 20; i++) {
    samples.push({
      input: Float32Array.from([i / 20, (i + 1) / 20]),
      output: Float32Array.from([i / 10]),
    });
  }
  return samples;
}

/** Valid per-observation records: value, activation and an error each. */
const SAMPLE_RECORDS = [0, 1, 2, 3].map((i) => ({
  neuron_uuid: "stub-neuron",
  obs_index: i,
  activation: 0.1 * (i + 1),
  value: 0.1 * (i + 1),
  errors: [0.05],
}));

interface PreparedStructure {
  readonly structure: DiscoverStructure;
  readonly tempParquetPath: string;
  /** Runtime id of the `hidden-a` and `hidden-b` neurons. */
  readonly ids: { a: number; b: number };
}

async function prepareStructure(
  options: { readThrows?: boolean; onRead?: () => void } = {},
): Promise<PreparedStructure> {
  await initWasmForTests();

  const creature = makeTestCreature();
  const tempParquetPath = await Deno.makeTempFile({
    prefix: "neuron-analysis-deadline-",
    suffix: ".parquet",
  });

  const deps: Partial<DiscoverStructureDeps> = {
    isRustDiscoveryEnabled: () => true,
    isRustLibraryAvailable: () => true,
    recordDiscovery: () => ({ success: true, file: tempParquetPath }),
    mergeDiscoveryParquet: () => ({
      success: true,
      outputFile: tempParquetPath,
    }),
    analyzeParallel: () => null,
    readDiscoveryRecords: () => {
      options.onRead?.();
      if (options.readThrows) throw new Error("stub read failure");
      return { success: true, records: SAMPLE_RECORDS };
    },
  };

  const structure = new DiscoverStructure(creature, 600, 100, deps);
  const neuronPromises = new Map<number, Promise<void>>();
  structure.initialize(neuronPromises);
  structure.record(makeTrainingData(), neuronPromises);
  await structure.flushRustRecording();

  const wireToId = buildWireToRuntimeIdMap(creature);
  const a = wireToId.get("hidden-a");
  const b = wireToId.get("hidden-b");
  assert(a !== undefined && b !== undefined, "hidden neurons must resolve");

  return { structure, tempParquetPath, ids: { a, b } };
}

function hasLine(logs: CapturedLog[], fragments: string[]): boolean {
  return logs.some((entry) =>
    fragments.every((fragment) => entry.message.includes(fragment))
  );
}

// ── squash analysis ──────────────────────────────────────────────────────

Deno.test("squash analysis - an already-past chunk deadline skips every neuron before load", async () => {
  const prepared = await prepareStructure();
  const { logs, restore } = captureLogs();
  try {
    prepared.structure.configureLogging({
      verbose: true,
      discoveryID: "deadline-squash",
    });
    const result = await prepared.structure.analyzeSelectedNeuronsSquashes(
      [prepared.ids.a],
      undefined,
      undefined,
      1,
    );

    assertEquals(result, []);
    assert(
      hasLine(logs, [
        "analysis=squash",
        "neuron=hidden-a",
        "phase=entered",
      ]),
      "entry line must be logged for the focus neuron",
    );
    assert(
      hasLine(logs, [
        "analysis=squash",
        "neuron=hidden-a",
        "phase=exited",
        "outcome=skipped-deadline stage=before-load",
      ]),
      "deadline skip must be logged for the focus neuron",
    );
  } finally {
    restore();
    await prepared.structure.cleanUp();
    await Deno.remove(prepared.tempParquetPath);
  }
});

Deno.test("squash analysis - without a chunk deadline each neuron is analysed and logs its outcome", async () => {
  const prepared = await prepareStructure();
  const { logs, restore } = captureLogs();
  try {
    prepared.structure.configureLogging({
      verbose: true,
      discoveryID: "no-deadline-squash",
    });
    const result = await prepared.structure.analyzeSelectedNeuronsSquashes([
      prepared.ids.a,
      prepared.ids.b,
    ]);

    assertEquals(
      (result ?? []).map((candidate) => candidate.neuronUuid).sort(),
      ["hidden-a", "hidden-b"],
      "each neuron's records suggest a better squash, so both are returned",
    );
    assert(
      hasLine(logs, ["analysis=squash", "neuron=hidden-a", "phase=entered"]),
    );
    assert(
      hasLine(logs, [
        "analysis=squash",
        "neuron=hidden-b",
        "phase=entered",
      ]),
    );
    assert(
      hasLine(logs, [
        "analysis=squash",
        "neuron=hidden-a",
        "phase=exited",
        "outcome=candidate",
      ]) &&
        hasLine(logs, [
          "analysis=squash",
          "neuron=hidden-b",
          "phase=exited",
          "outcome=candidate",
        ]),
      "each neuron must log the candidate outcome, not a deadline skip",
    );
  } finally {
    restore();
    await prepared.structure.cleanUp();
    await Deno.remove(prepared.tempParquetPath);
  }
});

Deno.test("squash analysis - with discovery logging off a failing load logs no trace line", async () => {
  const prepared = await prepareStructure({ readThrows: true });
  const { logs, restore } = captureLogs();
  try {
    prepared.structure.configureLogging({
      verbose: false,
      discoveryID: "quiet-squash",
    });
    await assertRejects(() =>
      prepared.structure.analyzeSelectedNeuronsSquashes([prepared.ids.a])
    );

    assertEquals(
      logs.filter((entry) => entry.message.includes("[discovery-analysis]")),
      [],
      "no per-neuron trace line may be logged with discovery logging off",
    );
  } finally {
    restore();
    await prepared.structure.cleanUp();
    await Deno.remove(prepared.tempParquetPath);
  }
});

// ── harmful-neuron analysis ──────────────────────────────────────────────

Deno.test("harmful-neuron analysis - an already-past chunk deadline skips every neuron before load", async () => {
  const prepared = await prepareStructure();
  const { logs, restore } = captureLogs();
  try {
    prepared.structure.configureLogging({
      verbose: true,
      discoveryID: "deadline-harmful",
    });
    const result = await prepared.structure
      .analyzeSelectedNeuronsForHarmfulRemoval(
        [prepared.ids.a],
        undefined,
        1,
      );

    assertEquals(result, undefined);
    assert(
      hasLine(logs, [
        "analysis=harmful-neuron",
        "neuron=hidden-a",
        "phase=entered",
      ]),
    );
    assert(
      hasLine(logs, [
        "analysis=harmful-neuron",
        "neuron=hidden-a",
        "phase=exited",
        "outcome=skipped-deadline stage=before-load",
      ]),
    );
  } finally {
    restore();
    await prepared.structure.cleanUp();
    await Deno.remove(prepared.tempParquetPath);
  }
});

Deno.test("harmful-neuron analysis - without a chunk deadline each neuron is analysed and logs its outcome", async () => {
  const prepared = await prepareStructure();
  const { logs, restore } = captureLogs();
  try {
    prepared.structure.configureLogging({
      verbose: true,
      discoveryID: "no-deadline-harmful",
    });
    const result = await prepared.structure
      .analyzeSelectedNeuronsForHarmfulRemoval([
        prepared.ids.a,
        prepared.ids.b,
      ]);

    assertEquals(result, undefined, "neither neuron is harmful");
    assert(
      hasLine(logs, [
        "analysis=harmful-neuron",
        "neuron=hidden-b",
        "phase=entered",
      ]),
    );
    assert(
      hasLine(logs, [
        "analysis=harmful-neuron",
        "neuron=hidden-a",
        "phase=exited",
        "outcome=none",
      ]) &&
        hasLine(logs, [
          "analysis=harmful-neuron",
          "neuron=hidden-b",
          "phase=exited",
          "outcome=none",
        ]),
      "each neuron must log that it was analysed with no candidate",
    );
  } finally {
    restore();
    await prepared.structure.cleanUp();
    await Deno.remove(prepared.tempParquetPath);
  }
});

// ── runTracedNeuronAnalysis directly ─────────────────────────────────────

Deno.test("harmful-neuron analysis - with discovery logging off a failing load logs no trace line", async () => {
  const prepared = await prepareStructure({ readThrows: true });
  const { logs, restore } = captureLogs();
  try {
    prepared.structure.configureLogging({
      verbose: false,
      discoveryID: "quiet-harmful",
    });
    // The harmful-neuron analysis may swallow or rethrow the read failure;
    // either way it must not log a per-neuron trace line.
    await prepared.structure
      .analyzeSelectedNeuronsForHarmfulRemoval([prepared.ids.a])
      .catch(() => undefined);

    assertEquals(
      logs.filter((entry) => entry.message.includes("[discovery-analysis]")),
      [],
      "no per-neuron trace line may be logged with discovery logging off",
    );
  } finally {
    restore();
    await prepared.structure.cleanUp();
    await Deno.remove(prepared.tempParquetPath);
  }
});

/**
 * Run `analyse` with a controllable clock. The analysis starts inside its
 * budget, and the external record read moves the clock past the deadline, so
 * the deadline expires while the load is in flight.
 */
async function withDeadlineExpiringDuringLoad<T>(
  analyse: (
    prepared: PreparedStructure,
    chunkDeadlineMs: number,
  ) => Promise<T>,
): Promise<T> {
  const start = 1_000_000;
  let clock = start;
  const prepared = await prepareStructure({
    onRead: () => {
      clock = start + 10_000;
    },
  });
  const nowStub = stub(Date, "now", () => clock);
  try {
    return await analyse(prepared, start + 5_000);
  } finally {
    nowStub.restore();
    await prepared.structure.cleanUp();
    await Deno.remove(prepared.tempParquetPath);
  }
}

Deno.test("squash analysis - a deadline passing during the record load yields no candidate", async () => {
  const { logs, restore } = captureLogs();
  try {
    const result = await withDeadlineExpiringDuringLoad(
      async (prepared, chunkDeadlineMs) => {
        prepared.structure.configureLogging({
          verbose: true,
          discoveryID: "expiry-squash",
        });
        return await prepared.structure.analyzeSelectedNeuronsSquashes(
          [prepared.ids.a],
          undefined,
          undefined,
          chunkDeadlineMs,
        );
      },
    );

    assertEquals(result, [], "an expired analysis yields no candidate");
    assert(
      hasLine(logs, [
        "analysis=squash",
        "neuron=hidden-a",
        "phase=exited",
        "outcome=skipped-deadline stage=after-load",
      ]),
      "the expiry during the load must be logged as an after-load skip",
    );
  } finally {
    restore();
  }
});

Deno.test("harmful-neuron analysis - a deadline passing during the record load yields no candidate", async () => {
  const { logs, restore } = captureLogs();
  try {
    const result = await withDeadlineExpiringDuringLoad(
      async (prepared, chunkDeadlineMs) => {
        prepared.structure.configureLogging({
          verbose: true,
          discoveryID: "expiry-harmful",
        });
        return await prepared.structure
          .analyzeSelectedNeuronsForHarmfulRemoval(
            [prepared.ids.a],
            undefined,
            chunkDeadlineMs,
          );
      },
    );

    assertEquals(result, undefined, "an expired analysis yields no candidate");
    assert(
      hasLine(logs, [
        "analysis=harmful-neuron",
        "neuron=hidden-a",
        "phase=exited",
        "outcome=skipped-deadline stage=after-load",
      ]),
      "the expiry during the load must be logged as an after-load skip",
    );
  } finally {
    restore();
  }
});

Deno.test("runTracedNeuronAnalysis - a throwing compute rejects and logs an error outcome", async () => {
  const logs: CapturedLog[] = [];

  await assertRejects(
    () =>
      runTracedNeuronAnalysis<number[], number>({
        kind: "harmful-neuron",
        neuronUuid: "hidden-b",
        isPastDeadline: () => false,
        log: (level, message) => logs.push({ level, message }),
        load: () => Promise.resolve([1]),
        compute: () => {
          throw new Error("compute exploded");
        },
      }),
    Error,
    "compute exploded",
  );

  assert(
    logs.some((entry) =>
      entry.level === "warn" &&
      entry.message.includes("analysis=harmful-neuron") &&
      entry.message.includes("outcome=error") &&
      entry.message.includes("error=compute exploded")
    ),
    "an error outcome must be logged at warn level",
  );
});
