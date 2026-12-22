/**
 * `trainDir` trains with the weighted MSE / RMSE on the Rust trainer: the
 * request carries `outputWeights` only when they are set and only to a library
 * that advertises the output-weights capability for the cost; any other
 * library is refused rather than left to train unweighted.
 *
 * The native trainer is a double installed through
 * `__installNativeBackpropLibraryForTests`. The capability payload is the
 * committed capture of the cost-capable library plus the `outputWeights`
 * entry of the NEAT-AI-Backpropagation contract; no release carries it yet, so
 * there is no real capture of it to commit.
 */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { Creature } from "@creature";
import { Costs } from "@costs";
import type { TrainOptions } from "@config/TrainOptions.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import { trainDir, trainDirAsync } from "@architecture/Training.ts";
import {
  __installNativeBackpropLibraryForTests,
  closeNativeBackpropLibrary,
  type NativeBackpropOutputWeightsCapability,
  nativeBackpropOutputWeightsCapability,
  nativeBackpropTrain,
  type NativeBackpropTrainRequest,
  parseNativeBackpropCapabilities,
} from "@architecture/training/NativeBackpropLibrary.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { RustTrainDirError } from "@errors/RustTrainDirError.ts";
import { nativeBackpropDouble } from "./_nativeBackpropDouble.ts";

const FIXTURE_DIR = new URL("../../fixtures/native-backprop/", import.meta.url);

function readFixture(name: string): string {
  return Deno.readTextFileSync(new URL(name, FIXTURE_DIR));
}

/** Captured from the cost-capable library, which has no output weights. */
const COST_CAPABILITIES = readFixture("capabilities-cost.json");
const COMPLETED_RESPONSE = readFixture("ffi-response-new-completed.json");
const INPUT_CREATURE_JSON = (JSON.parse(COMPLETED_RESPONSE) as {
  bestCreatureJson: string;
}).bestCreatureJson;

const OUTPUT_WEIGHTS_ENTRY: NativeBackpropOutputWeightsCapability = {
  version: 1,
  requestField: "outputWeights",
  cliFlag: "--output-weights",
  costs: ["MSE", "RMSE"],
};

/** The cost-capable capture plus an `outputWeights` entry. */
function capabilitiesWith(outputWeights: unknown): string {
  const parsed = JSON.parse(COST_CAPABILITIES);
  return JSON.stringify({
    ...parsed,
    capabilities: { ...parsed.capabilities, outputWeights },
  });
}

const OUTPUT_WEIGHTS_CAPABILITIES = capabilitiesWith(OUTPUT_WEIGHTS_ENTRY);

/** The fixture creature has one output, so one weight. */
const WEIGHTS = [2];

const OPTIONS: TrainOptions = { iterations: 1, disableRandomSamples: true };

/** The completed capture, echoing what the request asked for. */
function responseEchoing(echo: Record<string, unknown>): string {
  return JSON.stringify({ ...JSON.parse(COMPLETED_RESPONSE), ...echo });
}

function install(capabilities: string, payload: string) {
  closeNativeBackpropLibrary();
  const double = nativeBackpropDouble({ capabilities, status: 0, payload });
  assert(__installNativeBackpropLibraryForTests(double.handle));
  return double.received;
}

function withCreatureAndData<T>(
  body: (creature: Creature, dataDir: string) => T,
): T {
  const creature = Creature.fromJSON(JSON.parse(INPUT_CREATURE_JSON));
  const dataDir = makeDataDir(
    [
      { input: new Float32Array([0.5]), output: new Float32Array([1]) },
      { input: new Float32Array([1]), output: new Float32Array([2]) },
    ],
    2,
    { input: creature.input, output: creature.output },
  );
  try {
    return body(creature, dataDir);
  } finally {
    closeNativeBackpropLibrary();
    Deno.removeSync(dataDir, { recursive: true });
  }
}

// --- the request ------------------------------------------------------------

Deno.test("trainDir sends outputWeights to a library that advertises them", () => {
  withCreatureAndData((creature, dataDir) => {
    const received = install(
      OUTPUT_WEIGHTS_CAPABILITIES,
      responseEchoing({ outputWeights: WEIGHTS }),
    );
    trainDir(
      creature,
      dataDir,
      { ...OPTIONS, outputWeights: WEIGHTS },
      Costs.find("MSE"),
    );
    assertEquals(received.length, 1);
    assertEquals(received[0].outputWeights, WEIGHTS);
    // MSE stays the trainer's default, so no cost field goes with it.
    assertEquals("cost" in received[0], false);
  });
});

Deno.test("trainDir sends outputWeights with cost RMSE", () => {
  withCreatureAndData((creature, dataDir) => {
    const received = install(
      OUTPUT_WEIGHTS_CAPABILITIES,
      responseEchoing({ cost: "RMSE", outputWeights: WEIGHTS }),
    );
    trainDir(
      creature,
      dataDir,
      { ...OPTIONS, outputWeights: WEIGHTS },
      Costs.find("RMSE"),
    );
    assertEquals(received[0].cost, "RMSE");
    assertEquals(received[0].outputWeights, WEIGHTS);
  });
});

Deno.test("trainDir sends no outputWeights field when none are set", () => {
  for (const capabilities of [OUTPUT_WEIGHTS_CAPABILITIES, COST_CAPABILITIES]) {
    withCreatureAndData((creature, dataDir) => {
      const received = install(capabilities, COMPLETED_RESPONSE);
      trainDir(creature, dataDir, OPTIONS, Costs.find("MSE"));
      assertEquals(received.length, 1);
      assertEquals("outputWeights" in received[0], false);
    });
  }
});

Deno.test("trainDirAsync sends outputWeights too", async () => {
  const creature = Creature.fromJSON(JSON.parse(INPUT_CREATURE_JSON));
  const dataDir = makeDataDir(
    [{ input: new Float32Array([0.5]), output: new Float32Array([1]) }],
    1,
    { input: creature.input, output: creature.output },
  );
  try {
    const received = install(
      OUTPUT_WEIGHTS_CAPABILITIES,
      responseEchoing({ outputWeights: WEIGHTS }),
    );
    await trainDirAsync(
      creature,
      dataDir,
      { ...OPTIONS, outputWeights: WEIGHTS },
      Costs.find("MSE"),
    );
    assertEquals(received[0].outputWeights, WEIGHTS);
  } finally {
    closeNativeBackpropLibrary();
    await Deno.remove(dataDir, { recursive: true });
  }
});

// --- refusals ---------------------------------------------------------------

Deno.test("trainDir refuses outputWeights on a library without the capability, before training", () => {
  withCreatureAndData((creature, dataDir) => {
    const received = install(COST_CAPABILITIES, COMPLETED_RESPONSE);
    const error = assertThrows(
      () =>
        trainDir(
          creature,
          dataDir,
          { ...OPTIONS, outputWeights: WEIGHTS },
          Costs.find("MSE"),
        ),
      RustTrainDirError,
    );
    assertEquals(error.reason, "OUTPUT_WEIGHTS");
    assertStringIncludes(error.message, "NEAT-AI-Backpropagation");
    assertEquals(received.length, 0);
  });
});

Deno.test("trainDir refuses outputWeights with a cost the library does not weight", () => {
  withCreatureAndData((creature, dataDir) => {
    const received = install(
      capabilitiesWith({ ...OUTPUT_WEIGHTS_ENTRY, costs: ["MSE"] }),
      COMPLETED_RESPONSE,
    );
    const error = assertThrows(
      () =>
        trainDir(
          creature,
          dataDir,
          { ...OPTIONS, outputWeights: WEIGHTS },
          Costs.find("RMSE"),
        ),
      RustTrainDirError,
    );
    assertEquals(error.reason, "OUTPUT_WEIGHTS");
    assertStringIncludes(error.message, "RMSE");
    assertEquals(received.length, 0);
  });
});

Deno.test("trainDir refuses outputWeights with a cost other than MSE or RMSE", () => {
  withCreatureAndData((creature, dataDir) => {
    const received = install(OUTPUT_WEIGHTS_CAPABILITIES, COMPLETED_RESPONSE);
    const error = assertThrows(
      () =>
        trainDir(
          creature,
          dataDir,
          { ...OPTIONS, outputWeights: WEIGHTS },
          Costs.find("MAE"),
        ),
      ConfigurationError,
    );
    assertStringIncludes(error.message, "MAE");
    assertEquals(received.length, 0);
  });
});

Deno.test("trainDir refuses a weight count that differs from the creature's outputs", () => {
  withCreatureAndData((creature, dataDir) => {
    const received = install(OUTPUT_WEIGHTS_CAPABILITIES, COMPLETED_RESPONSE);
    const error = assertThrows(
      () =>
        trainDir(
          creature,
          dataDir,
          { ...OPTIONS, outputWeights: [2, 1] },
          Costs.find("MSE"),
        ),
      ConfigurationError,
    );
    assertStringIncludes(error.message, "2 weight(s)");
    assertStringIncludes(error.message, "1 output(s)");
    assertEquals(received.length, 0);
  });
});

Deno.test("trainDir refuses invalid weights before training", () => {
  for (const weights of [[], [0], [-1], [Number.NaN], [Infinity]]) {
    withCreatureAndData((creature, dataDir) => {
      const received = install(
        OUTPUT_WEIGHTS_CAPABILITIES,
        COMPLETED_RESPONSE,
      );
      assertThrows(
        () =>
          trainDir(
            creature,
            dataDir,
            { ...OPTIONS, outputWeights: weights },
            Costs.find("MSE"),
          ),
        ConfigurationError,
      );
      assertEquals(received.length, 0, JSON.stringify(weights));
    });
  }
});

Deno.test("trainDir validates the native Float32 weight boundary before training", () => {
  for (const weight of [2 ** -150, 2 ** 128]) {
    withCreatureAndData((creature, dataDir) => {
      install(OUTPUT_WEIGHTS_CAPABILITIES, COMPLETED_RESPONSE);
      const before = creature.exportJSON();
      const error = assertThrows(
        () =>
          trainDir(
            creature,
            dataDir,
            { ...OPTIONS, outputWeights: [weight] },
            Costs.find("MSE"),
          ),
        ConfigurationError,
      );
      assertEquals(error.reason, "OUT_OF_RANGE");
      assertStringIncludes(error.message, "outputWeights[0]");
      assertEquals(creature.exportJSON(), before);
      const accepted = [2 ** -149];
      install(
        OUTPUT_WEIGHTS_CAPABILITIES,
        responseEchoing({ outputWeights: accepted }),
      );
      const result = trainDir(creature, dataDir, {
        ...OPTIONS,
        outputWeights: accepted,
      }, Costs.find("MSE"));
      assertEquals(result.error, 0.3845915356043993);
    });
  }
});

Deno.test("trainDir refuses a response that did not apply the requested weights", async () => {
  for (const echoed of [undefined, [1]]) {
    withCreatureAndData((creature, dataDir) => {
      install(
        OUTPUT_WEIGHTS_CAPABILITIES,
        responseEchoing({ outputWeights: echoed }),
      );
      const error = assertThrows(
        () =>
          trainDir(
            creature,
            dataDir,
            { ...OPTIONS, outputWeights: WEIGHTS },
            Costs.find("MSE"),
          ),
        Error,
      );
      assertStringIncludes(error.message, '"outputWeights"');
    });
  }
  const creature = Creature.fromJSON(JSON.parse(INPUT_CREATURE_JSON));
  const dataDir = makeDataDir(
    [{ input: new Float32Array([0.5]), output: new Float32Array([1]) }],
    1,
    { input: creature.input, output: creature.output },
  );
  try {
    install(OUTPUT_WEIGHTS_CAPABILITIES, COMPLETED_RESPONSE);
    const error = await assertRejects(
      () =>
        trainDirAsync(
          creature,
          dataDir,
          { ...OPTIONS, outputWeights: WEIGHTS },
          Costs.find("MSE"),
        ),
      Error,
    );
    assertStringIncludes(error.message, '"outputWeights"');
  } finally {
    closeNativeBackpropLibrary();
    await Deno.remove(dataDir, { recursive: true });
  }
});

// --- the library ------------------------------------------------------------

function trainRequest(
  extra: Partial<NativeBackpropTrainRequest> = {},
): NativeBackpropTrainRequest {
  return {
    creatureJson: "{}",
    trainingData: "/nonexistent/training",
    outputDir: "/nonexistent/output",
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

Deno.test("nativeBackpropTrain refuses outputWeights on a library without the capability", () => {
  try {
    const received = install(COST_CAPABILITIES, COMPLETED_RESPONSE);
    assertEquals(nativeBackpropOutputWeightsCapability(), undefined);
    const error = assertThrows(
      () => nativeBackpropTrain(trainRequest({ outputWeights: WEIGHTS })),
      Error,
    );
    assertStringIncludes(error.message, "outputWeights");
    assertStringIncludes(error.message, "NEAT-AI-Backpropagation");
    assertEquals(received.length, 0);
  } finally {
    closeNativeBackpropLibrary();
  }
});

Deno.test("nativeBackpropTrain forwards outputWeights to a capable library and accepts the echo", () => {
  try {
    const received = install(
      OUTPUT_WEIGHTS_CAPABILITIES,
      responseEchoing({ outputWeights: [3, 1, 0.5] }),
    );
    const response = nativeBackpropTrain(
      trainRequest({ outputWeights: [3, 1, 0.5] }),
    );
    assertEquals(received[0].outputWeights, [3, 1, 0.5]);
    assertEquals(response.outputWeights, [3, 1, 0.5]);
  } finally {
    closeNativeBackpropLibrary();
  }
});

Deno.test("parseNativeBackpropCapabilities reads the outputWeights contract and its costs", () => {
  const parsed = parseNativeBackpropCapabilities(OUTPUT_WEIGHTS_CAPABILITIES);
  assertEquals(parsed.outputWeights, OUTPUT_WEIGHTS_ENTRY);
  // The other capabilities are read as before.
  assertEquals(parsed.costs, ["MSE", "MAE", "RMSE", "CostFX"]);
});

Deno.test("parseNativeBackpropCapabilities reports no outputWeights when absent or at another version", () => {
  assertEquals(
    parseNativeBackpropCapabilities(COST_CAPABILITIES).outputWeights,
    undefined,
  );
  const later = capabilitiesWith({ version: 2, costs: ["MSE"] });
  assertEquals(parseNativeBackpropCapabilities(later).outputWeights, undefined);
});

Deno.test("parseNativeBackpropCapabilities refuses a version-1 outputWeights entry whose contract differs, naming the field", () => {
  const wrong: [string, unknown][] = [
    ["requestField", "weights"],
    ["cliFlag", "--weights"],
    ["costs", "MSE"],
    ["costs", [1]],
    ["version", "1"],
  ];
  for (const [field, value] of wrong) {
    const raw = capabilitiesWith({ ...OUTPUT_WEIGHTS_ENTRY, [field]: value });
    const error = assertThrows(
      () => parseNativeBackpropCapabilities(raw),
      Error,
    );
    assertStringIncludes(error.message, `capabilities.outputWeights.${field}`);
  }
  const notObject = capabilitiesWith(["MSE"]);
  const error = assertThrows(
    () => parseNativeBackpropCapabilities(notObject),
    Error,
  );
  assertStringIncludes(error.message, "capabilities.outputWeights");
});
