import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { Creature } from "../../src/Creature.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "../../src/architecture/DataSet.ts";
import { evolveDir } from "../../src/creature/CreatureTraining.ts";
import { RustTrainDirError } from "../../src/errors/RustTrainDirError.ts";
import { Neat } from "../../src/NEAT/Neat.ts";

// Issue #4262: with trainPerGen > 0 evolveDir must refuse to start when
// libneat_ai_backpropagation cannot be loaded, before any population exists.
// The populate stub counts calls and fails loudly so a run never really starts.

const OPTIONS = {
  populationSize: 6,
  iterations: 500,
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
  trainPerGen: number,
  missingSearch: boolean,
  check: (
    invoke: () => Promise<unknown>,
    populateCalls: () => number,
    home: string,
  ) => Promise<void>,
): Promise<void> {
  const creature = new Creature(2, 1, { layers: [{ count: 3 }] });
  const dataSetDir = makeDataDir(tinyDataSet(), 2000);
  const creatureStore = await Deno.makeTempDir({ prefix: "neat-4262-" });
  const root = await Deno.makeTempDir({ prefix: "neat-4262-search-" });
  const home = join(root, "home");
  const originalPopulate = Neat.prototype.populatePopulation;
  let populateCalls = 0;
  Neat.prototype.populatePopulation = ((_creature: Creature) => {
    populateCalls++;
    return Promise.reject(new Error("populatePopulation reached"));
  }) as Neat["populatePopulation"];

  const deps = missingSearch
    ? {
      backpropSearch: {
        overridePath: join(root, "override"),
        homeDir: home,
        cwd: join(root, "cwd"),
        siblingDir: join(root, "sibling"),
      },
    }
    : undefined;

  try {
    await check(
      () =>
        evolveDir(
          creature,
          dataSetDir,
          { ...OPTIONS, trainPerGen, creatureStore },
          deps,
        ),
      () => populateCalls,
      home,
    );
  } finally {
    Neat.prototype.populatePopulation = originalPopulate;
    await Deno.remove(dataSetDir, { recursive: true });
    await Deno.remove(creatureStore, { recursive: true });
    await Deno.remove(root, { recursive: true });
  }
}

Deno.test("evolveDir: trainPerGen > 0 with no library stops before the first generation (Issue #4262)", () =>
  run(2, true, async (invoke, populateCalls, home) => {
    const error = await assertRejects(invoke, RustTrainDirError);
    assertEquals(error.reason, "LIBRARY_MISSING");
    assertStringIncludes(error.message, "evolveDir: trainPerGen is 2");
    assertStringIncludes(error.message, join(home, ".cargo", "lib"));
    assertEquals(populateCalls(), 0, "no population may be built");
  }));

Deno.test("evolveDir: trainPerGen 0 evolves without the library (Issue #4262)", () =>
  run(0, true, async (invoke, populateCalls) => {
    await assertRejects(invoke, Error, "populatePopulation reached");
    assertEquals(populateCalls(), 1);
  }));

Deno.test("evolveDir: the default search finds the real library (Issue #4262)", () =>
  run(2, false, async (invoke, populateCalls) => {
    await assertRejects(invoke, Error, "populatePopulation reached");
    assertEquals(populateCalls(), 1);
  }));
