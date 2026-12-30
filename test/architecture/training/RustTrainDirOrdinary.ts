/** Ordinary trainer selection and capability negotiation. */
import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { Creature } from "@creature";
import { Costs } from "@costs";
import { makeDataDir } from "@architecture/DataSet.ts";
import { trainDir, trainDirAsync } from "@architecture/Training.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import {
  __installNativeBackpropLibraryForTests,
  closeNativeBackpropLibrary,
  nativeBackpropTrain,
  type NativeBackpropTrainRequest,
  parseNativeBackpropCapabilities,
} from "@architecture/training/NativeBackpropLibrary.ts";
import { RustTrainDirError } from "@errors/RustTrainDirError.ts";
import { nativeBackpropDouble } from "./_nativeBackpropDouble.ts";

const fixtures = new URL("../../fixtures/native-backprop/", import.meta.url);
const legacy = Deno.readTextFileSync(
  new URL("capabilities-target-error.json", fixtures),
);
const response = Deno.readTextFileSync(
  new URL("ffi-response-new-completed.json", fixtures),
);
const current = Deno.readTextFileSync(
  new URL("capabilities-variational.json", fixtures),
);
const legacyResponse = Deno.readTextFileSync(
  new URL("ffi-response-legacy.json", fixtures),
);
const entry = JSON.parse(current).capabilities.variational;
function capabilities(variational: unknown): string {
  const parsed = JSON.parse(current);
  parsed.capabilities.variational = variational;
  return JSON.stringify(parsed);
}

async function run(
  options: TrainOptions,
  advertised: string | undefined,
  async: boolean,
) {
  const creature = Creature.fromJSON(
    JSON.parse(JSON.parse(response).bestCreatureJson),
  );
  const dir = makeDataDir(
    [{ input: new Float32Array([1]), output: new Float32Array([2]) }],
    1,
    { input: 1, output: 1 },
  );
  const double = nativeBackpropDouble({
    capabilities: advertised,
    status: 0,
    payload: advertised === undefined ? legacyResponse : response,
  });
  assert(__installNativeBackpropLibraryForTests(double.handle));
  const before = creature.exportJSON();
  try {
    const trainOptions = { iterations: 1, ...options };
    if (async) {
      await trainDirAsync(creature, dir, trainOptions, Costs.find("MSE"));
    } else trainDir(creature, dir, trainOptions, Costs.find("MSE"));
    return double.received;
  } catch (error) {
    assertEquals(double.received.length, 0);
    assertEquals(creature.exportJSON(), before);
    throw error;
  } finally {
    closeNativeBackpropLibrary();
    await Deno.remove(dir, { recursive: true });
  }
}

for (const async of [false, true]) {
  Deno.test(`ordinary trainer is forwarded through trainDir (async=${async})`, async () => {
    const received = await run(
      { trainer: "ordinary" },
      capabilities(entry),
      async,
    );
    assertEquals(received[0].variational, { mode: "ordinary" });
  });
  for (
    const [index, advertised] of [capabilities(entry), legacy, undefined]
      .entries()
  ) {
    Deno.test(`omitted trainer omits the wire field (async=${async}, library=${index})`, async () => {
      const received = await run({}, advertised, async);
      assertEquals("variational" in received[0], false);
    });
  }
  for (
    const [library, advertised] of [
      ["legacy", legacy],
      [
        "no ordinary mode",
        capabilities({ ...entry, modes: ["variational"] }),
      ],
    ]
  ) {
    Deno.test(`unsupported ordinary trainer is refused before training (async=${async}, library=${library})`, async () => {
      try {
        await run({ trainer: "ordinary" }, advertised, async);
        throw new Error("expected refusal");
      } catch (error) {
        assert(error instanceof RustTrainDirError);
        assertEquals(error.reason, "VARIATIONAL");
        assertStringIncludes(error.message, "ordinary");
      }
    });
  }
}

Deno.test("variational capability validates the version-1 contract", () => {
  assertEquals(
    parseNativeBackpropCapabilities(capabilities(entry)).variational,
    ["ordinary", "variational", "jitter", "pointEstimate"],
  );
  assertEquals(
    parseNativeBackpropCapabilities(
      capabilities({ ...entry, modes: ["variational"] }),
    ).variational,
    ["variational"],
  );
  assertEquals(parseNativeBackpropCapabilities(legacy).variational, []);
  assertEquals(
    parseNativeBackpropCapabilities(capabilities({ version: 2 })).variational,
    [],
  );
  for (
    const [field, value] of [
      ["requestField", "mode"],
      ["cliFlag", "--mode"],
      ["resultFile", "other.json"],
      ["modes", "ordinary"],
      ["modes", [1]],
      ["version", "1"],
    ]
  ) {
    const error = assertThrows(
      () =>
        parseNativeBackpropCapabilities(
          capabilities({ ...entry, [field as string]: value }),
        ),
      Error,
    );
    assertStringIncludes(error.message, `capabilities.variational.${field}`);
  }
  for (const value of [null, [], "ordinary"]) {
    const error = assertThrows(
      () => parseNativeBackpropCapabilities(capabilities(value)),
      Error,
    );
    assertStringIncludes(error.message, "capabilities.variational");
  }
});

Deno.test("native request validates ordinary selection before calling the trainer", () => {
  const request: NativeBackpropTrainRequest = {
    creatureJson: "{}",
    trainingData: "unused",
    outputDir: "unused",
    epochs: 1,
    seed: 1,
    disableRandomSamples: true,
    learningRate: 0.1,
    learningRateStrategy: "fixed",
    learningRateDecay: 0,
    normaliseGradients: false,
    maximumBiasAdjustmentScale: 1,
    maximumWeightAdjustmentScale: 1,
    stepScale: 0.1,
  };
  for (const advertised of [current, legacy, undefined]) {
    const double = nativeBackpropDouble({
      capabilities: advertised,
      status: 0,
      payload: advertised === undefined
        ? Deno.readTextFileSync(new URL("ffi-response-legacy.json", fixtures))
        : response,
    });
    assert(__installNativeBackpropLibraryForTests(double.handle));
    try {
      for (
        const invalid of [null, {}, { mode: "jitter" }, {
          mode: "ordinary",
          extra: true,
        }]
      ) {
        assertThrows(
          () =>
            nativeBackpropTrain(
              {
                ...request,
                variational: invalid,
              } as NativeBackpropTrainRequest,
            ),
          Error,
          "variational must be",
        );
      }
      assertEquals(double.received.length, 0);
      if (advertised !== current) {
        assertThrows(
          () =>
            nativeBackpropTrain({
              ...request,
              variational: { mode: "ordinary" },
            }),
          Error,
          "requires the variational capability",
        );
        assertEquals(double.received.length, 0);
        nativeBackpropTrain(request);
        assertEquals("variational" in double.received[0], false);
      } else {
        nativeBackpropTrain({ ...request, variational: { mode: "ordinary" } });
        assertEquals(double.received[0].variational, { mode: "ordinary" });
      }
    } finally {
      closeNativeBackpropLibrary();
    }
  }
});
