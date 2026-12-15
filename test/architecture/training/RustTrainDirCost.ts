/**
 * `trainDir` measures its error with the caller's cost on the Rust trainer
 * (Issue #4241): MSE, MAE or RMSE. The cost goes to the library in the
 * request, only when it is not MSE, and only to a library that advertises it;
 * an older library is refused with the fix rather than left to measure MSE
 * under another name. GRQ's CostFX, which the library still advertises, is
 * never sent: it was only reachable through the removed `customCost` option.
 *
 * The native trainer is a double installed through
 * `__installNativeBackpropLibraryForTests`, answering with committed captures
 * from the real engines (test/fixtures/native-backprop/README.md).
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
import type { CostInterface } from "@costs/CostInterface.ts";
import type { TrainOptions } from "@config/TrainOptions.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { trainDir, trainDirAsync } from "@architecture/Training.ts";
import {
  __installNativeBackpropLibraryForTests,
  closeNativeBackpropLibrary,
} from "@architecture/training/NativeBackpropLibrary.ts";
import { RustTrainDirError } from "@errors/RustTrainDirError.ts";
import { nativeBackpropDouble } from "./_nativeBackpropDouble.ts";

const FIXTURE_DIR = new URL("../../fixtures/native-backprop/", import.meta.url);

function readFixture(name: string): string {
  return Deno.readTextFileSync(new URL(name, FIXTURE_DIR));
}

/** Captured from the cost-capable library. */
const COST_CAPABILITIES = readFixture("capabilities-cost.json");
/** Captured from a library that predates the cost capability. */
const NO_COST_CAPABILITIES = readFixture("capabilities-new.json");
const COMPLETED_RESPONSE = readFixture("ffi-response-new-completed.json");
const INPUT_CREATURE_JSON = (JSON.parse(COMPLETED_RESPONSE) as {
  bestCreatureJson: string;
}).bestCreatureJson;
const BEST_MEASURE = (JSON.parse(COMPLETED_RESPONSE) as {
  bestMeasure: { mse: number };
}).bestMeasure.mse;

const OPTIONS: TrainOptions = { iterations: 1, disableRandomSamples: true };

/** GRQ's CostFX as NEAT-AI sees it: a cost known by its name. */
class CostFxNamed implements CostInterface {
  getName(): string {
    return "CostFX";
  }
  calculate(_target: Float32Array, _output: Float32Array): number {
    return 1;
  }
}

/** The completed capture, echoing `cost` as a cost-capable library does. */
function responseFor(cost: string | undefined): string {
  return JSON.stringify({ ...JSON.parse(COMPLETED_RESPONSE), cost });
}

function withCreatureAndData<T>(
  body: (creature: Creature, dataDir: string) => T,
): T {
  const creature = Creature.fromJSON(JSON.parse(INPUT_CREATURE_JSON));
  const dataSet: DataRecordInterface[] = [
    { input: new Float32Array([0.5]), output: new Float32Array([1]) },
    { input: new Float32Array([1]), output: new Float32Array([2]) },
  ];
  const dataDir = makeDataDir(dataSet, dataSet.length, {
    input: creature.input,
    output: creature.output,
  });
  try {
    return body(creature, dataDir);
  } finally {
    closeNativeBackpropLibrary();
    Deno.removeSync(dataDir, { recursive: true });
  }
}

function install(capabilities: string, payload: string) {
  closeNativeBackpropLibrary();
  const double = nativeBackpropDouble({ capabilities, status: 0, payload });
  assert(__installNativeBackpropLibraryForTests(double.handle));
  return double.received;
}

const NON_MSE_COSTS: CostInterface[] = [
  Costs.find("MAE"),
  Costs.find("RMSE"),
];

for (const cost of NON_MSE_COSTS) {
  Deno.test(`Issue #4241: trainDir sends cost ${cost.getName()} to the Rust trainer and reports its measure`, () => {
    withCreatureAndData((creature, dataDir) => {
      const received = install(COST_CAPABILITIES, responseFor(cost.getName()));
      const result = trainDir(creature, dataDir, OPTIONS, cost);
      assertEquals(received.length, 1);
      assertEquals(received[0].cost, cost.getName());
      // The trainer's measure is in the caller's cost; it is reported as is.
      assertEquals(result.error, BEST_MEASURE);
    });
  });
}

Deno.test("Issue #4241: trainDirAsync sends the cost too", async () => {
  const creature = Creature.fromJSON(JSON.parse(INPUT_CREATURE_JSON));
  const dataDir = makeDataDir(
    [{ input: new Float32Array([0.5]), output: new Float32Array([1]) }],
    1,
    { input: creature.input, output: creature.output },
  );
  try {
    const received = install(COST_CAPABILITIES, responseFor("RMSE"));
    await trainDirAsync(creature, dataDir, OPTIONS, Costs.find("RMSE"));
    assertEquals(received[0].cost, "RMSE");
  } finally {
    closeNativeBackpropLibrary();
    await Deno.remove(dataDir, { recursive: true });
  }
});

Deno.test("trainDir refuses CostFX even on a library that advertises it, before any training", () => {
  withCreatureAndData((creature, dataDir) => {
    const received = install(COST_CAPABILITIES, responseFor("CostFX"));
    const before = JSON.stringify(creature.exportJSON());
    const error = assertThrows(
      () => trainDir(creature, dataDir, OPTIONS, new CostFxNamed()),
      RustTrainDirError,
    );
    assertEquals(error.reason, "COST");
    assertStringIncludes(error.message, "cost CostFX is not supported");
    assertEquals(received.length, 0);
    assertEquals(JSON.stringify(creature.exportJSON()), before);
  });
});

Deno.test("Issue #4241: MSE sends no cost field, so a library without the cost capability still trains", () => {
  for (const capabilities of [COST_CAPABILITIES, NO_COST_CAPABILITIES]) {
    withCreatureAndData((creature, dataDir) => {
      const received = install(capabilities, COMPLETED_RESPONSE);
      trainDir(creature, dataDir, OPTIONS, Costs.find("MSE"));
      assertEquals(received.length, 1);
      assertEquals("cost" in received[0], false);
    });
  }
});

Deno.test("Issue #4241: a non-MSE cost on a library without the cost capability is refused with the fix, before any training", () => {
  withCreatureAndData((creature, dataDir) => {
    const received = install(NO_COST_CAPABILITIES, COMPLETED_RESPONSE);
    const before = JSON.stringify(creature.exportJSON());
    const error = assertThrows(
      () => trainDir(creature, dataDir, OPTIONS, Costs.find("MAE")),
      RustTrainDirError,
    );
    assertEquals(error.reason, "COST");
    assertStringIncludes(error.message, "cost MAE");
    assertStringIncludes(error.message, "Update NEAT-AI-Backpropagation");
    assertEquals(received.length, 0);
    assertEquals(JSON.stringify(creature.exportJSON()), before);
  });
});

Deno.test("Issue #4241: trainDirAsync refuses a non-MSE cost on a library without the cost capability", async () => {
  const creature = Creature.fromJSON(JSON.parse(INPUT_CREATURE_JSON));
  const dataDir = makeDataDir(
    [{ input: new Float32Array([0.5]), output: new Float32Array([1]) }],
    1,
    { input: creature.input, output: creature.output },
  );
  try {
    install(NO_COST_CAPABILITIES, COMPLETED_RESPONSE);
    const error = await assertRejects(
      () => trainDirAsync(creature, dataDir, OPTIONS, Costs.find("MAE")),
      RustTrainDirError,
    );
    assertEquals(error.reason, "COST");
  } finally {
    closeNativeBackpropLibrary();
    await Deno.remove(dataDir, { recursive: true });
  }
});
