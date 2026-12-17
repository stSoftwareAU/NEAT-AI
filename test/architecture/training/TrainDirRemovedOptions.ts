/**
 * Issue #4240: `trainDir` refuses every training option the Rust trainer used
 * to ignore without a word.
 *
 * Each option below was accepted, given a default, and never reached
 * `libneat_ai_backpropagation`. NEAT-AI removed them, and setting one now
 * throws a `REMOVED_OPTION` `ConfigurationError` through both `trainDir` and
 * `trainDirAsync` before anything trains: the creature is left exactly as it
 * was. None of these cases needs the library; the request is refused first.
 */
import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { Creature } from "@creature";
import { Costs } from "@costs";
import type { TrainOptions } from "@config/TrainOptions.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { trainDir, trainDirAsync } from "@architecture/Training.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";

const DATA: DataRecordInterface[] = [
  { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
  { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
];

const MSE = Costs.find("MSE");

/** Each removed option, a value a caller might set, and the reason it names. */
const REMOVED: [string, unknown, string][] = [
  ["log", 1, "does not log per iteration"],
  ["generations", 3, "no generational dampening"],
  ["trainingMutationRate", 0.5, "no training mutation step"],
  ["limitBiasScale", 500, "no bias magnitude limit"],
  ["limitWeightScale", 5000, "no weight magnitude limit"],
  ["disableBiasAdjustment", true, "always adjusts biases"],
  ["disableWeightAdjustment", true, "always adjusts weights"],
  ["batchSize", 32, "no mini-batch size"],
  ["initialLearningRate", 0.1, "starts every learning-rate strategy"],
  ["l1WeightDecay", 0.01, "no L1 or L2 regularisation"],
  ["l2WeightDecay", 0.01, "no L1 or L2 regularisation"],
  ["l1BiasDecay", 0.01, "no L1 or L2 regularisation"],
  ["l2BiasDecay", 0.01, "no L1 or L2 regularisation"],
];

function optionsWith(option: string, value: unknown): TrainOptions {
  return {
    iterations: 1,
    disableRandomSamples: true,
    [option]: value,
  } as unknown as TrainOptions;
}

function assertRemoved(
  error: ConfigurationError,
  option: string,
  why: string,
): void {
  assertEquals(error.reason, "REMOVED_OPTION");
  assertEquals(error.message.startsWith(`${option}:`), true, error.message);
  assertEquals(error.message.includes(why), true, error.message);
}

for (const [option, value, why] of REMOVED) {
  Deno.test(`Issue #4240: trainDir refuses ${option} and trains nothing`, () => {
    const creature = new Creature(2, 1);
    const before = JSON.stringify(creature.exportJSON());
    const dir = makeDataDir(DATA, DATA.length, { input: 2, output: 1 });
    try {
      const error = assertThrows(
        () => trainDir(creature, dir, optionsWith(option, value), MSE),
        ConfigurationError,
      );
      assertRemoved(error, option, why);
    } finally {
      Deno.removeSync(dir, { recursive: true });
    }
    assertEquals(JSON.stringify(creature.exportJSON()), before);
  });

  Deno.test(`Issue #4240: trainDirAsync refuses ${option} and trains nothing`, async () => {
    const creature = new Creature(2, 1);
    const before = JSON.stringify(creature.exportJSON());
    const dir = makeDataDir(DATA, DATA.length, { input: 2, output: 1 });
    try {
      const error = await assertRejects(
        () => trainDirAsync(creature, dir, optionsWith(option, value), MSE),
        ConfigurationError,
      );
      assertRemoved(error, option, why);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
    assertEquals(JSON.stringify(creature.exportJSON()), before);
  });
}
