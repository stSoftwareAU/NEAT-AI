import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { Creature } from "../../src/Creature.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "../../src/architecture/DataSet.ts";
import { evolveDir } from "../../src/creature/CreatureTraining.ts";
import { RustTrainDirError } from "../../src/errors/RustTrainDirError.ts";
import { initWasmForTests } from "../_initWasm.ts";

// Issue #4309: with trainPerGen > 0 evolveDir must refuse to start when the cost
// is one the Rust trainer does not take (reason COST), before any evolution
// happens. trainPerGen 0 evolves with any cost.
// Each case is a small bounded run through the real evolveDir.

const OPTIONS = {
  populationSize: 6,
  iterations: 1,
  timeoutMinutes: 5,
  threads: 1,
};

function tinyDataSet(): DataRecordInterface[] {
  return [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([0, 1]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 0]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([0]) },
  ];
}

async function run(
  check: (
    creature: Creature,
    creatureStore: string,
    dataSetDir: string,
  ) => Promise<void>,
): Promise<void> {
  await initWasmForTests();
  const creature = new Creature(2, 1, { layers: [{ count: 3 }] });
  const dataSetDir = makeDataDir(tinyDataSet(), 2000);
  const creatureStore = await Deno.makeTempDir({ prefix: "neat-4262-" });
  try {
    await check(creature, creatureStore, dataSetDir);
  } finally {
    await Deno.remove(dataSetDir, { recursive: true });
    await Deno.remove(creatureStore, { recursive: true });
  }
}

function storeEntries(creatureStore: string): string[] {
  return Array.from(Deno.readDirSync(creatureStore), (entry) => entry.name);
}

Deno.test("evolveDir: trainPerGen > 0 trains inside libneat_ai (Issue #4262)", () =>
  run(async (creature, creatureStore, dataSetDir) => {
    const result = await evolveDir(
      creature,
      dataSetDir,
      { ...OPTIONS, trainPerGen: 2, creatureStore },
    );

    assert(result.generation >= 1, "at least one generation completed");
    assert(Number.isFinite(result.error), "the run reports a finite error");
    assert(Number.isFinite(result.score), "the run reports a finite score");
  }));

Deno.test("evolveDir: trainPerGen > 0 with a cost the Rust trainer does not take stops before the first generation (Issue #4309)", () =>
  run(async (creature, creatureStore, dataSetDir) => {
    const before = JSON.stringify(creature.exportJSON());

    const error = await assertRejects(
      () =>
        evolveDir(
          creature,
          dataSetDir,
          {
            ...OPTIONS,
            costName: "CROSS_ENTROPY",
            trainPerGen: 2,
            creatureStore,
          },
        ),
      RustTrainDirError,
    );

    assertEquals(error.reason, "COST");
    assertStringIncludes(error.message, "evolveDir: trainPerGen is 2");
    assertStringIncludes(error.message, "cost CROSS_ENTROPY");
    assertStringIncludes(error.message, "MSE, MAE, RMSE");
    assertStringIncludes(error.message, "trainPerGen: 0");
    assertEquals(
      JSON.stringify(creature.exportJSON()),
      before,
      "the caller must be left untouched",
    );
    assertEquals(storeEntries(creatureStore), [], "no evolution output");
  }));

Deno.test("evolveDir: trainPerGen 0 evolves with a cost the Rust trainer does not take (Issue #4309)", () =>
  run(async (creature, creatureStore, dataSetDir) => {
    const result = await evolveDir(
      creature,
      dataSetDir,
      {
        ...OPTIONS,
        costName: "CROSS_ENTROPY",
        trainPerGen: 0,
        creatureStore,
      },
    );

    assert(result.generation >= 1, "at least one generation completed");
    assert(Number.isFinite(result.error), "the run reports a finite error");
    assert(Number.isFinite(result.score), "the run reports a finite score");
  }));
