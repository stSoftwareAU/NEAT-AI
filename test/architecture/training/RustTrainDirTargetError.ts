/**
 * `trainDir` hands `targetError` to the Rust trainer (Issue #4241): the
 * TypeScript loop stopped once the best error met `targetError`, and the Rust
 * trainer now does the same when the library advertises the `targetError`
 * capability. A library without it is never sent the field (it rejects
 * unknown request fields); the run trains every epoch and warns once that the
 * target is not honoured.
 *
 * The native trainer is a double installed through
 * `__installNativeBackpropLibraryForTests`, answering with committed captures
 * from the real engines (test/fixtures/native-backprop/README.md).
 */
import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { Creature } from "@creature";
import { Costs } from "@costs";
import type { TrainOptions } from "@config/TrainOptions.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import { trainDir } from "@architecture/Training.ts";
import {
  __installNativeBackpropLibraryForTests,
  closeNativeBackpropLibrary,
  nativeBackpropTrain,
  type NativeBackpropTrainRequest,
  parseNativeBackpropCapabilities,
} from "@architecture/training/NativeBackpropLibrary.ts";
import { __resetNativeDeadlineDiagnosticsForTests } from "@architecture/training/RustTrainDirBridge.ts";
import { getLogger, type Logger, setLogger } from "@utils/Logger.ts";
import { nativeBackpropDouble } from "./_nativeBackpropDouble.ts";

const FIXTURE_DIR = new URL("../../fixtures/native-backprop/", import.meta.url);

function readFixture(name: string): string {
  return Deno.readTextFileSync(new URL(name, FIXTURE_DIR));
}

/** Captured from the library that advertises `targetError`. */
const TARGET_ERROR_CAPABILITIES = readFixture(
  "capabilities-target-error.json",
);
/** Captured from a library that predates the `targetError` capability. */
const NO_TARGET_ERROR_CAPABILITIES = readFixture("capabilities-cost.json");
const COMPLETED_RESPONSE = readFixture("ffi-response-new-completed.json");
const INPUT_CREATURE_JSON = (JSON.parse(COMPLETED_RESPONSE) as {
  bestCreatureJson: string;
}).bestCreatureJson;

const NOT_HONOURED = "does not advertise the targetError capability";

function install(capabilities: string) {
  closeNativeBackpropLibrary();
  const double = nativeBackpropDouble({
    capabilities,
    status: 0,
    payload: COMPLETED_RESPONSE,
  });
  assert(__installNativeBackpropLibraryForTests(double.handle));
  return double.received;
}

/** Train once against `capabilities`; returns the request and the warnings. */
function trainWith(
  capabilities: string,
  options: TrainOptions,
): { request: Record<string, unknown>; warnings: string[] } {
  const creature = Creature.fromJSON(JSON.parse(INPUT_CREATURE_JSON));
  const dataSet = [
    { input: new Float32Array([0.5]), output: new Float32Array([1]) },
    { input: new Float32Array([1]), output: new Float32Array([2]) },
  ];
  const dataDir = makeDataDir(dataSet, dataSet.length, {
    input: creature.input,
    output: creature.output,
  });
  const previous = getLogger();
  const warnings: string[] = [];
  const recorder: Logger = {
    debug() {},
    info() {},
    warn(...args: unknown[]) {
      warnings.push(args.map((arg) => String(arg)).join(" "));
    },
    error() {},
  };
  setLogger(recorder);
  try {
    const received = install(capabilities);
    trainDir(creature, dataDir, options, Costs.find("MSE"));
    assertEquals(received.length, 1);
    return { request: received[0], warnings };
  } finally {
    setLogger(previous);
    closeNativeBackpropLibrary();
    __resetNativeDeadlineDiagnosticsForTests();
    Deno.removeSync(dataDir, { recursive: true });
  }
}

Deno.test("Issue #4241: the capability parser reads the targetError contract", () => {
  assertEquals(
    parseNativeBackpropCapabilities(TARGET_ERROR_CAPABILITIES).targetError,
    true,
  );
  assertEquals(
    parseNativeBackpropCapabilities(NO_TARGET_ERROR_CAPABILITIES).targetError,
    false,
  );
});

Deno.test("Issue #4241: a targetError entry at another version is not the capability", () => {
  const raw = JSON.stringify({
    abiVersion: 1,
    version: "x",
    capabilities: { targetError: { version: 2 } },
  });
  assertEquals(parseNativeBackpropCapabilities(raw).targetError, false);
});

Deno.test("Issue #4241: a version-1 targetError entry with another contract is refused", () => {
  const raw = JSON.stringify({
    abiVersion: 1,
    version: "x",
    capabilities: {
      targetError: {
        version: 1,
        requestField: "target",
        cliFlag: "--target-error",
      },
    },
  });
  const error = assertThrows(() => parseNativeBackpropCapabilities(raw));
  assertStringIncludes(String(error), "capabilities.targetError.requestField");
});

Deno.test("Issue #4241: trainDir sends targetError to a library that advertises it", () => {
  const { request, warnings } = trainWith(TARGET_ERROR_CAPABILITIES, {
    iterations: 3,
    targetError: 0.02,
    disableRandomSamples: true,
  });
  assertEquals(request.targetError, 0.02);
  assertEquals(warnings.filter((w) => w.includes(NOT_HONOURED)), []);
});

Deno.test("Issue #4241: an unset targetError sends the documented default, 0.05", () => {
  const { request } = trainWith(TARGET_ERROR_CAPABILITIES, {
    iterations: 3,
    disableRandomSamples: true,
  });
  assertEquals(request.targetError, 0.05);
});

Deno.test("Issue #4241: a library without the capability gets no targetError and the run warns once", () => {
  const { request, warnings } = trainWith(NO_TARGET_ERROR_CAPABILITIES, {
    iterations: 3,
    targetError: 0.02,
    disableRandomSamples: true,
  });
  assertEquals("targetError" in request, false);
  const notHonoured = warnings.filter((w) => w.includes(NOT_HONOURED));
  assertEquals(notHonoured.length, 1);
  assertStringIncludes(notHonoured[0], "every epoch");
});

function minimalRequest(
  extra: Partial<NativeBackpropTrainRequest>,
): NativeBackpropTrainRequest {
  return {
    creatureJson: INPUT_CREATURE_JSON,
    trainingData: "/nonexistent",
    outputDir: "/nonexistent",
    epochs: 1,
    seed: 1,
    disableRandomSamples: true,
    learningRate: 0.01,
    learningRateStrategy: "fixed",
    learningRateDecay: 0,
    normaliseGradients: false,
    maximumBiasAdjustmentScale: 1,
    maximumWeightAdjustmentScale: 1,
    stepScale: 0.01,
    ...extra,
  };
}

Deno.test("Issue #4241: nativeBackpropTrain never sends targetError to a library without the capability", () => {
  const received = install(NO_TARGET_ERROR_CAPABILITIES);
  try {
    const error = assertThrows(() =>
      nativeBackpropTrain(minimalRequest({ targetError: 0.02 }))
    );
    assertStringIncludes(String(error), "targetError capability");
    assertEquals(received.length, 0);
  } finally {
    closeNativeBackpropLibrary();
  }
});

Deno.test("Issue #4241: nativeBackpropTrain refuses a negative or non-finite targetError", () => {
  const received = install(TARGET_ERROR_CAPABILITIES);
  try {
    for (const targetError of [-0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const error = assertThrows(() =>
        nativeBackpropTrain(minimalRequest({ targetError }))
      );
      assertStringIncludes(String(error), "targetError");
    }
    assertEquals(received.length, 0);
  } finally {
    closeNativeBackpropLibrary();
  }
});
