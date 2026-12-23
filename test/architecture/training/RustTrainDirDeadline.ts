/**
 * Deadline forwarding and timed-out results through the native `trainDir`
 * adapter (Issue #4119).
 *
 * `trainDir` runs for real. The native trainer is a double installed through
 * `__installNativeBackpropLibraryForTests`, returning committed captures from
 * the real engines (test/fixtures/native-backprop/README.md). Every deadline is
 * a fixed epoch constant, and no test reads a clock or a timing API (#2888).
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Creature } from "@creature";
import { Costs } from "@costs";
import { addTag } from "@stsoftware/tags/mod";
import type { TrainOptions } from "@config/TrainOptions.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { trainDir } from "@architecture/Training.ts";
import {
  __resetNativeDeadlineDiagnosticsForTests,
  __setFinalisationNowForTests,
} from "@architecture/training/RustTrainDirBridge.ts";
import {
  __installNativeBackpropLibraryForTests,
  closeNativeBackpropLibrary,
  type NativeBackpropHandle,
} from "@architecture/training/NativeBackpropLibrary.ts";
import { prepareTraining } from "@architecture/training/TrainingSetup.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import { getLogger, type Logger, setLogger } from "@utils/Logger.ts";
import { TRAINING_TASK_WATCHDOG_GRACE_MS } from "@neat/PerTaskTrainingTimeout.ts";

const FIXTURE_DIR = new URL("../../fixtures/native-backprop/", import.meta.url);

function readFixture(name: string): string {
  return Deno.readTextFileSync(new URL(name, FIXTURE_DIR));
}

const CAPABILITIES = readFixture("capabilities-new.json");
const LEGACY_RESPONSE = readFixture("ffi-response-legacy.json");
const COMPLETED_RESPONSE = readFixture("ffi-response-new-completed.json");
const EXPIRED_RESPONSE = readFixture("ffi-response-new-timed-out-expired.json");

/** The input creature the captures were produced from (`bestCreatureJson` of the expired run). */
const INPUT_CREATURE_JSON = (JSON.parse(EXPIRED_RESPONSE) as {
  bestCreatureJson: string;
}).bestCreatureJson;

/** A fixed far-future instant (2100-01-01T00:00:00Z). No clock is read. */
const HARD_DEADLINE_TS = 4_102_444_800_000;

/** The fixture creature plus a second inbound edge to `h2` at exact zero. */
function zeroEdgeJson(): CreatureExport {
  const json = JSON.parse(INPUT_CREATURE_JSON) as CreatureExport;
  json.synapses.splice(1, 0, {
    fromUUID: "input-0",
    toUUID: "h2",
    weight: 0,
  });
  return json;
}

/** `zeroEdgeJson` with the `h1 -> h2` weight moved by training. */
function trainedZeroEdgeJson(): CreatureExport {
  const json = zeroEdgeJson();
  const synapse = json.synapses.find((s) =>
    s.fromUUID === "h1" && s.toUUID === "h2"
  );
  assert(synapse !== undefined);
  synapse.weight = 1.25;
  return json;
}

/** A response stopped by the deadline after the trainer moved weights. */
function stoppedPayload(completedEpochs: number): string {
  return withChanges(EXPIRED_RESPONSE, {
    bestCreatureJson: JSON.stringify(trainedZeroEdgeJson()),
    timeout: {
      phase: "candidateEvaluation",
      completedEpochs,
      weightsChanged: true,
      deadlineEpochMs: HARD_DEADLINE_TS,
    },
    completedEpochs,
    // An accepted partial epoch moves weights without counting as completed.
    acceptedEpochs: 1,
  });
}

/** Train `creature` against `payload` with the finalisation clock at `now`. */
function runAt(
  creature: Creature,
  payload: string,
  now: number,
): { result: TrainingResult; warnings: string[]; infos: string[] } {
  const dataDir = makeSingleDataDir(creature);
  try {
    __setFinalisationNowForTests(() => now);
    return captureWarnings(() =>
      withNativeLibrary(
        makeDouble({ capabilities: CAPABILITIES, payload, received: [] }),
        () => trainWith(creature, dataDir),
      )
    );
  } finally {
    __setFinalisationNowForTests();
    Deno.removeSync(dataDir, { recursive: true });
  }
}

Deno.test("Rust trainDir deadline: 0 epochs, weights unchanged, returns the input creature untouched (Issue #4394)", () => {
  const json = zeroEdgeJson();
  const creature = Creature.fromJSON(json);
  addTag(creature, "error", "0.37");
  const before = creature.exportJSON();
  const { result, infos } = runAt(
    creature,
    withChanges(EXPIRED_RESPONSE, { bestCreatureJson: JSON.stringify(json) }),
    HARD_DEADLINE_TS,
  );

  assertEquals(result.timedOut, true);
  assertEquals(creature.exportJSON(), before);
  assertEquals(result.compact, undefined);
  assertEquals(result.error, 0.37);
  const stopped = infos.filter((m) =>
    m.includes("stopped by the native deadline")
  );
  assertEquals(stopped.length, 1);
  assert(stopped[0].endsWith("; returning the input creature"), stopped[0]);
});

for (const completedEpochs of [1, 0]) {
  for (
    const [label, late, settled] of [
      ["inside", 1, 0],
      ["past", TRAINING_TASK_WATCHDOG_GRACE_MS + 1, 1],
    ] as const
  ) {
    Deno.test(`Rust trainDir deadline: ${completedEpochs} epoch(s), weights changed, ${label} the window, returns trained weights without compaction (Issue #4394)`, () => {
      const creature = Creature.fromJSON(zeroEdgeJson());
      const { result, warnings, infos } = runAt(
        creature,
        stoppedPayload(completedEpochs),
        HARD_DEADLINE_TS + late,
      );

      assertEquals(result.timedOut, true);
      assertEquals(
        creature.exportJSON().synapses.map((s) => s.weight),
        trainedZeroEdgeJson().synapses.map((s) => s.weight),
      );
      assertEquals(result.compact, undefined);
      assert(result.trace !== undefined, "the trace is still returned");
      assertEquals(
        warnings.filter((w) =>
          w.includes(
            "native adapter finalisation settled after the watchdog window",
          )
        ).length,
        settled,
      );
      const stopped = infos.filter((m) =>
        m.includes("stopped by the native deadline")
      );
      assertEquals(stopped.length, 1);
      assert(
        stopped[0].endsWith(
          "; returning the trained weights without a compacted copy",
        ),
        stopped[0],
      );
    });
  }
}

Deno.test("Rust trainDir deadline: a completed run still compacts and loses the zero edge", () => {
  const creature = Creature.fromJSON(zeroEdgeJson());
  const { result } = runAt(
    creature,
    withChanges(COMPLETED_RESPONSE, {
      bestCreatureJson: JSON.stringify(trainedZeroEdgeJson()),
    }),
    HARD_DEADLINE_TS,
  );

  assertEquals(result.timedOut, false);
  assert(result.compact !== undefined);
  assertEquals(creature.synapses.length, 3);
});

/** Shallow-override fields of a JSON fixture and re-serialise it. */
function withChanges(fixture: string, change: Record<string, unknown>): string {
  return JSON.stringify({ ...JSON.parse(fixture), ...change });
}

/** Run `fn` and return the error it throws; fails the test if it does not throw. */
function captureError(fn: () => unknown): Error {
  try {
    fn();
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error("expected the function to throw");
}

// Keeps every buffer handed to the native side reachable while a double reads it.
const keepAlive: Uint8Array[] = [];

function writeOwnedBuffer(out: Uint8Array, bytes: Uint8Array): void {
  keepAlive.push(bytes);
  const address = Deno.UnsafePointer.value(Deno.UnsafePointer.of(bytes));
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setBigUint64(0, address, true);
  view.setBigUint64(8, BigInt(bytes.byteLength), true);
  view.setBigUint64(16, BigInt(bytes.byteLength), true);
}

/**
 * A `NativeBackpropHandle` double that records each decoded request and
 * answers every train call with `payload`. `capabilities` omitted means a
 * legacy library: the `neat_backprop_capabilities` symbol is null.
 */
function makeDouble(options: {
  capabilities?: string;
  payload: string;
  received: Record<string, unknown>[];
}): NativeBackpropHandle {
  const capabilityBytes = options.capabilities === undefined
    ? null
    : new TextEncoder().encode(`${options.capabilities}\0`);
  if (capabilityBytes !== null) keepAlive.push(capabilityBytes);
  const payloadBytes = new TextEncoder().encode(options.payload);
  const handle = {
    symbols: {
      neat_backprop_abi_version: () => 1,
      neat_backprop_version: () => null,
      neat_backprop_capabilities: capabilityBytes === null
        ? null
        : () => Deno.UnsafePointer.of(capabilityBytes),
      neat_backprop_train: (
        request: Uint8Array,
        _len: bigint,
        out: Uint8Array,
      ) => {
        options.received.push(
          JSON.parse(new TextDecoder().decode(request)) as Record<
            string,
            unknown
          >,
        );
        writeOwnedBuffer(out, payloadBytes);
        return 0;
      },
      neat_backprop_buffer_free: () => {},
    },
    close: () => {},
  };
  // The double mirrors the C ABI shape only; see NativeBackpropCapabilities.ts.
  return handle as unknown as NativeBackpropHandle;
}

/** Install `double` as the native library for `body`, then restore everything. */
function withNativeLibrary<T>(double: NativeBackpropHandle, body: () => T): T {
  closeNativeBackpropLibrary();
  try {
    assert(
      __installNativeBackpropLibraryForTests(double),
      "the double must pass the ABI check",
    );
    return body();
  } finally {
    closeNativeBackpropLibrary();
  }
}

/** Collect every `warn` and `info` message emitted while `body` runs; restores the logger. */
function captureWarnings<T>(
  body: () => T,
): { result: T; warnings: string[]; infos: string[] } {
  const previous = getLogger();
  const warnings: string[] = [];
  const infos: string[] = [];
  const recorder: Logger = {
    debug() {},
    info(...args: unknown[]) {
      infos.push(args.map((arg) => String(arg)).join(" "));
    },
    warn(...args: unknown[]) {
      warnings.push(args.map((arg) => String(arg)).join(" "));
    },
    error() {},
  };
  setLogger(recorder);
  try {
    return { result: body(), warnings, infos };
  } finally {
    setLogger(previous);
  }
}

/** The trained creature: the fixture's input (input 1, output 1, identity chain). */
function fixtureCreature(): Creature {
  return Creature.fromJSON(JSON.parse(INPUT_CREATURE_JSON));
}

function makeSingleDataDir(creature: Creature): string {
  const dataSet: DataRecordInterface[] = [
    { input: new Float32Array([0.5]), output: new Float32Array([1]) },
    { input: new Float32Array([1]), output: new Float32Array([2]) },
  ];
  return makeDataDir(dataSet, dataSet.length, {
    input: creature.input,
    output: creature.output,
  });
}

function trainWith(
  creature: Creature,
  dataDir: string,
  extra: Partial<TrainOptions> = {},
): TrainingResult {
  return trainDir(
    creature,
    dataDir,
    {
      iterations: 1,
      disableRandomSamples: true,
      hardDeadlineTS: HARD_DEADLINE_TS,
      ...extra,
    },
    Costs.find("MSE"),
  );
}

/** Biases and synapse weights, the parts a training run can change. */
function weightsOf(creature: Creature): string {
  const json = creature.exportJSON();
  return JSON.stringify({
    biases: json.neurons.map((n) => [n.uuid, n.bias]),
    weights: json.synapses.map((s) => [s.fromUUID, s.toUUID, s.weight]),
  });
}

// --- (a) a deadline-capable library receives the one absolute deadline -----

Deno.test("Rust trainDir deadline: a capable library receives the hard deadline unchanged", () => {
  const received: Record<string, unknown>[] = [];
  const creature = fixtureCreature();
  const dataDir = makeSingleDataDir(creature);
  try {
    const expected = JSON.parse(COMPLETED_RESPONSE) as { bestMse: number };
    const results = withNativeLibrary(
      makeDouble({
        capabilities: CAPABILITIES,
        payload: COMPLETED_RESPONSE,
        received,
      }),
      () => [
        trainWith(creature, dataDir),
        // A relative budget far beyond 2100 leaves the absolute deadline the earlier limit.
        trainWith(creature, dataDir, {
          trainingTimeOutMinutes: 1_000_000_000,
        }),
      ],
    );

    assertEquals(received.length, 2);
    for (const request of received) {
      assertEquals(request.deadlineEpochMs, HARD_DEADLINE_TS);
    }
    for (const result of results) {
      assertEquals(result.timedOut, false);
      assertEquals(result.bestMeasure, "full");
      assertEquals(result.error, expected.bestMse);
    }
  } finally {
    Deno.removeSync(dataDir, { recursive: true });
  }
});

for (const hardDeadline of [true, false]) {
  Deno.test(`Rust trainDir deadline: a relative budget is forwarded ${hardDeadline ? "with" : "without"} a hard deadline`, () => {
    const received: Record<string, unknown>[] = [];
    const creature = fixtureCreature();
    const dataDir = makeSingleDataDir(creature);
    try {
      withNativeLibrary(
        makeDouble({
          capabilities: CAPABILITIES,
          payload: COMPLETED_RESPONSE,
          received,
        }),
        () =>
          trainWith(creature, dataDir, {
            trainingTimeOutMinutes: 1,
            hardDeadlineTS: hardDeadline ? HARD_DEADLINE_TS : undefined,
          }),
      );
      assertEquals(received.length, 1);
      for (const request of received) {
        const deadline = request.deadlineEpochMs;
        assert(typeof deadline === "number" && Number.isSafeInteger(deadline));
        assert(deadline > 0 && deadline < HARD_DEADLINE_TS);
      }
    } finally {
      Deno.removeSync(dataDir, { recursive: true });
    }
  });
}

// --- (b) a timed-out run returns on the normal result path -------------------

Deno.test("Rust trainDir deadline: a deadline already passed goes to the trainer and returns timed out (Issue #4241)", () => {
  const received: Record<string, unknown>[] = [];
  const creature = fixtureCreature();
  const before = weightsOf(creature);
  const dataDir = makeSingleDataDir(creature);
  try {
    const result = withNativeLibrary(
      makeDouble({
        capabilities: CAPABILITIES,
        payload: EXPIRED_RESPONSE,
        received,
      }),
      () => trainWith(creature, dataDir, { hardDeadlineTS: 1 }),
    );

    assertEquals(received.length, 1);
    assertEquals(received[0].deadlineEpochMs, 1);
    assertEquals(result.timedOut, true);
    assertEquals(weightsOf(creature), before);
  } finally {
    Deno.removeSync(dataDir, { recursive: true });
  }
});

Deno.test("Rust trainDir deadline: a timed-out run without a pre-training error tag yields NaN", () => {
  const creature = fixtureCreature();
  const before = weightsOf(creature);
  const dataDir = makeSingleDataDir(creature);
  try {
    const result = withNativeLibrary(
      makeDouble({
        capabilities: CAPABILITIES,
        payload: EXPIRED_RESPONSE,
        received: [],
      }),
      () => trainWith(creature, dataDir),
    );

    assertEquals(result.timedOut, true);
    assertEquals(result.bestMeasure, "unmeasured");
    assert(result.iteration >= 1);
    assert(
      Number.isNaN(result.error),
      "error must be NaN, got " + result.error,
    );
    assertEquals(weightsOf(creature), before);
  } finally {
    Deno.removeSync(dataDir, { recursive: true });
  }
});

Deno.test("Rust trainDir deadline: a timed-out run carries the pre-training error tag", () => {
  const creature = fixtureCreature();
  addTag(creature, "error", "0.37");
  const dataDir = makeSingleDataDir(creature);
  try {
    const result = withNativeLibrary(
      makeDouble({
        capabilities: CAPABILITIES,
        payload: EXPIRED_RESPONSE,
        received: [],
      }),
      () => trainWith(creature, dataDir),
    );

    assertEquals(result.timedOut, true);
    assertEquals(result.bestMeasure, "unmeasured");
    assertEquals(result.error, 0.37);
  } finally {
    Deno.removeSync(dataDir, { recursive: true });
  }
});

Deno.test("Rust trainDir deadline: a timed-out run carries the untrained-error tag the worker sends", () => {
  const creature = fixtureCreature();
  addTag(creature, "untrained-error", "0.25");
  const dataDir = makeSingleDataDir(creature);
  try {
    const result = withNativeLibrary(
      makeDouble({
        capabilities: CAPABILITIES,
        payload: EXPIRED_RESPONSE,
        received: [],
      }),
      () => trainWith(creature, dataDir),
    );

    assertEquals(result.timedOut, true);
    assertEquals(result.bestMeasure, "unmeasured");
    assertEquals(result.error, 0.25);
  } finally {
    Deno.removeSync(dataDir, { recursive: true });
  }
});

Deno.test("Rust trainDir deadline: the error tag wins over the untrained-error tag", () => {
  const creature = fixtureCreature();
  addTag(creature, "error", "0.5");
  addTag(creature, "untrained-error", "0.25");
  const dataDir = makeSingleDataDir(creature);
  try {
    const result = withNativeLibrary(
      makeDouble({
        capabilities: CAPABILITIES,
        payload: EXPIRED_RESPONSE,
        received: [],
      }),
      () => trainWith(creature, dataDir),
    );

    assertEquals(result.timedOut, true);
    assertEquals(result.bestMeasure, "unmeasured");
    assertEquals(result.error, 0.5);
  } finally {
    Deno.removeSync(dataDir, { recursive: true });
  }
});

Deno.test('Rust trainDir deadline: the literal "undefined" untrained-error tag yields NaN', () => {
  const creature = fixtureCreature();
  // What the worker dispatch sends when the creature had no `error` tag.
  addTag(creature, "untrained-error", "undefined");
  const dataDir = makeSingleDataDir(creature);
  try {
    const result = withNativeLibrary(
      makeDouble({
        capabilities: CAPABILITIES,
        payload: EXPIRED_RESPONSE,
        received: [],
      }),
      () => trainWith(creature, dataDir),
    );

    assertEquals(result.timedOut, true);
    assertEquals(result.bestMeasure, "unmeasured");
    assert(
      Number.isNaN(result.error),
      "error must be NaN, got " + result.error,
    );
  } finally {
    Deno.removeSync(dataDir, { recursive: true });
  }
});

// --- (c) the error comes only from a full measure ----------------------------

Deno.test("Rust trainDir deadline: a partial measure never supplies the error", () => {
  const partialPayload = withChanges(EXPIRED_RESPONSE, {
    timedOut: true,
    timeout: {
      phase: "baselineEvaluation",
      completedEpochs: 0,
      weightsChanged: false,
      deadlineEpochMs: HARD_DEADLINE_TS,
    },
    baselineMeasure: { kind: "partial", mse: 123.456, records: 40 },
    bestMeasure: { kind: "partial", mse: 123.456, records: 40 },
  });
  const plain = fixtureCreature();
  const withTag = fixtureCreature();
  addTag(withTag, "error", "0.5");
  const dataDirs = [makeSingleDataDir(plain), makeSingleDataDir(withTag)];
  try {
    const results = withNativeLibrary(
      makeDouble({
        capabilities: CAPABILITIES,
        payload: partialPayload,
        received: [],
      }),
      () => [
        trainWith(plain, dataDirs[0]),
        trainWith(withTag, dataDirs[1]),
      ],
    );

    assertEquals(results[0].timedOut, true);
    assertEquals(results[0].bestMeasure, "partial");
    assert(Number.isNaN(results[0].error), "no tag: error must be NaN");
    assertEquals(results[1].bestMeasure, "partial");
    assertEquals(results[1].error, 0.5);
    assert(results[1].error !== 123.456, "the partial mse must never be used");
  } finally {
    for (const dir of dataDirs) Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("Rust trainDir deadline: a full measure on a timed-out run is the error", () => {
  const fullPayload = withChanges(EXPIRED_RESPONSE, {
    timedOut: true,
    timeout: {
      phase: "candidateEvaluation",
      completedEpochs: 1,
      weightsChanged: true,
      deadlineEpochMs: HARD_DEADLINE_TS,
    },
    completedEpochs: 1,
    baselineMeasure: { kind: "full", mse: 0.6, records: 100 },
    baselineMse: 0.6,
    bestMeasure: { kind: "full", mse: 0.42, records: 100 },
    bestMse: 0.42,
  });
  const creature = fixtureCreature();
  // A pre-training tag must not override a full measure.
  addTag(creature, "error", "0.9");
  const dataDir = makeSingleDataDir(creature);
  try {
    const result = withNativeLibrary(
      makeDouble({
        capabilities: CAPABILITIES,
        payload: fullPayload,
        received: [],
      }),
      () => trainWith(creature, dataDir),
    );

    assertEquals(result.timedOut, true);
    assertEquals(result.bestMeasure, "full");
    assertEquals(result.error, 0.42);
    assertEquals(result.iteration, 1);
  } finally {
    Deno.removeSync(dataDir, { recursive: true });
  }
});

// --- (d) a capable library with a legacy-shaped response is refused ----------

Deno.test("Rust trainDir deadline: a capable library's legacy-shaped response is refused", () => {
  const creature = fixtureCreature();
  const dataDir = makeSingleDataDir(creature);
  try {
    const error = captureError(() =>
      withNativeLibrary(
        makeDouble({
          capabilities: CAPABILITIES,
          payload: LEGACY_RESPONSE,
          received: [],
        }),
        () => trainWith(creature, dataDir),
      )
    );
    // The first missing deadline field is named; nothing fell back to WASM.
    assertStringIncludes(error.message, '"timedOut"');
  } finally {
    Deno.removeSync(dataDir, { recursive: true });
  }
});

// --- (e) a legacy library is never sent the deadline, and is warned once ---

Deno.test("Rust trainDir deadline: a legacy library never receives the deadline and is warned once", () => {
  __resetNativeDeadlineDiagnosticsForTests();
  const received: Record<string, unknown>[] = [];
  const creature = fixtureCreature();
  const dataDir = makeSingleDataDir(creature);
  try {
    const { result: results, warnings } = captureWarnings(() =>
      withNativeLibrary(
        makeDouble({ payload: LEGACY_RESPONSE, received }),
        () => [trainWith(creature, dataDir), trainWith(creature, dataDir)],
      )
    );

    assertEquals(received.length, 2);
    for (const request of received) {
      assertEquals(
        "deadlineEpochMs" in request,
        false,
        "a legacy library must not receive deadlineEpochMs",
      );
    }
    for (const result of results) {
      assertEquals("timedOut" in result, false);
      assertEquals("bestMeasure" in result, false);
      assertEquals(
        result.error,
        (JSON.parse(LEGACY_RESPONSE) as { bestMse: number }).bestMse,
      );
    }

    const deadlineWarnings = warnings.filter((message) =>
      message.includes("does not advertise the native deadline capability")
    );
    assertEquals(deadlineWarnings.length, 1);
    assertStringIncludes(
      deadlineWarnings[0],
      "libneat_ai_backpropagation at ",
    );
    assertStringIncludes(
      deadlineWarnings[0],
      "the per-task deadline is NOT enforced natively",
    );
    assertStringIncludes(
      deadlineWarnings[0],
      "stuck-task watchdog (deadline + 30 s) is the only stop",
    );
    assertStringIncludes(
      deadlineWarnings[0],
      "upgrade NEAT-AI-Backpropagation (issue #214)",
    );
  } finally {
    __resetNativeDeadlineDiagnosticsForTests();
    Deno.removeSync(dataDir, { recursive: true });
  }
});

// --- (f) prepareTraining computes the one timeout ---------------------------

Deno.test("prepareTraining: timeoutTS is the hard deadline when it is the earlier limit", () => {
  const creature = new Creature(1, 1);
  const setup = prepareTraining(
    creature,
    { iterations: 1, trainingTimeOutMinutes: 5, hardDeadlineTS: 1 },
    "deadln01",
  );
  assertEquals(setup.timeoutTS, 1);
});

Deno.test("prepareTraining: timeoutTS is 0 when there is no budget and no deadline", () => {
  const creature = new Creature(1, 1);
  const setup = prepareTraining(creature, { iterations: 1 }, "deadln02");
  assertEquals(setup.timeoutTS, 0);
});

Deno.test("prepareTraining: timeoutTS is the hard deadline when there is no relative budget", () => {
  const creature = new Creature(1, 1);
  const setup = prepareTraining(
    creature,
    { iterations: 1, hardDeadlineTS: HARD_DEADLINE_TS },
    "deadln03",
  );
  assertEquals(setup.timeoutTS, HARD_DEADLINE_TS);
});

Deno.test("prepareTraining: a far relative budget leaves the hard deadline as timeoutTS", () => {
  const creature = new Creature(1, 1);
  const setup = prepareTraining(
    creature,
    {
      iterations: 1,
      trainingTimeOutMinutes: 1_000_000_000,
      hardDeadlineTS: HARD_DEADLINE_TS,
    },
    "deadln04",
  );
  assertEquals(setup.timeoutTS, HARD_DEADLINE_TS);
});

Deno.test("prepareTraining: a relative budget earlier than the hard deadline sets timeoutTS", () => {
  const setup = prepareTraining(
    new Creature(1, 1),
    {
      iterations: 1,
      trainingTimeOutMinutes: 5,
      hardDeadlineTS: HARD_DEADLINE_TS,
    },
    "deadln05",
  );
  assert(Number.isSafeInteger(setup.timeoutTS));
  assert(setup.timeoutTS > 0 && setup.timeoutTS < HARD_DEADLINE_TS);
});
