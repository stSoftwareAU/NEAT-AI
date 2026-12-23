/**
 * Issue #4316: fine-tune's compaction was one synchronous core call of about
 * 26 s on fleet creatures, holding the main thread. The core call now runs in a
 * worker isolate while the main thread waits, and the candidates are the same
 * as the inline ones.
 */
import { assert, assertEquals, assertExists } from "@std/assert";
import { addTag, getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Neat } from "@neat/Neat.ts";
import { Genus } from "@neat/Genus.ts";
import { scheduleTraining } from "@neat/NeatScheduling.ts";
import { TrainingRegressionTracker } from "@neat/TrainingRegressionTracker.ts";
import type { EvolutionWork } from "@neat/EvolutionWork.ts";
import {
  FindTunePopulation,
  fineTuneWork,
} from "@blackbox/FineTunePopulation.ts";
import { exportJSONWithRuntimeIds } from "@architecture/PopulateRuntimeIdsFromCreature.ts";
import {
  type ResponseData,
  WorkerHandler,
} from "@multithreading/workers/WorkerHandler.ts";
import { WorkerPool } from "@multithreading/WorkerPool.ts";
import {
  compactVariantsFromAnswer,
  compactVariantsRequest,
} from "@compact/CompactCreature.ts";
import { compactOnWorkerPool } from "@compact/OffThreadCompaction.ts";
import {
  coreCompactVariants,
  type CoreCompactVariantsRequest,
} from "@wasm/WasmCompactCreature.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import {
  createSeededRng,
  resetGlobalRandomNumberGeneratorForTesting,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { initWasmForTests } from "../_initWasm.ts";

/** A chain of identity neurons, which compaction folds. */
function foldableJSON(scale = 1): CreatureExport {
  return {
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0.1 * scale },
      { type: "hidden", uuid: "h2", squash: "IDENTITY", bias: 0.2 * scale },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0.3 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 0.5 * scale },
      { fromUUID: "input-1", toUUID: "h1", weight: -0.4 * scale },
      { fromUUID: "h1", toUUID: "h2", weight: 0.8 * scale },
      { fromUUID: "h2", toUUID: "output-0", weight: 0.9 * scale },
    ],
  };
}

function scored(scale: number, score: number): Creature {
  const creature = Creature.fromJSON(foldableJSON(scale));
  CreatureUtil.makeUUID(creature);
  creature.score = score;
  addTag(creature, "error", "0.1");
  addTag(creature, "score", String(score));
  return creature;
}

/** True for a candidate that came from compaction. */
const isCompaction = (creature: Creature) =>
  getTag(creature, "old-neurons") !== null &&
  getTag(creature, "old-neurons") !== undefined;

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** A pool worker whose compaction replies are held until the test sends them. */
function heldWorker() {
  const asked: {
    request: CoreCompactVariantsRequest;
    resolve: (response: ResponseData) => void;
    reject: (error: Error) => void;
  }[] = [];
  const worker = {
    isBusy: () => false,
    compactVariants: (request: CoreCompactVariantsRequest) =>
      new Promise<ResponseData>((resolve, reject) => {
        asked.push({ request, resolve, reject });
      }),
  };
  const answer = (index: number) => {
    const { request, resolve } = asked[index];
    resolve({
      taskID: index + 1,
      duration: 1,
      compactVariants: { answer: coreCompactVariants(request) },
    });
  };
  return { worker, asked, answer };
}

function usePool(neat: Neat, pool: Record<string, unknown>): void {
  Object.assign(neat, { fastWorkerPool: pool, heavyWorkerPool: pool });
}

/** A run whose fittest creature compacts, ready for `FindTunePopulation.make`. */
function population() {
  const neat = new Neat(2, 1, { seed: 4316, populationSize: 20 }, []);
  const fittest = scored(1, 0.75);
  const others = [scored(1.2, 0.25), scored(1.4, 0.2)];
  const genus = new Genus();
  neat.population = [fittest, ...others];
  for (const creature of neat.population) genus.addCreature(creature);
  return { neat, fittest, genus };
}

/** Runs `make`, reporting the latest operation and whether it has settled. */
function startMake(
  { neat, fittest, genus }: ReturnType<typeof population>,
  work: EvolutionWork = neat.evolutionWork("fine-tune", neat.abandonEpoch),
) {
  const state = { operation: "", settled: false };
  const made = new FindTunePopulation(neat).make(
    fittest,
    undefined,
    genus,
    {
      ...work,
      report: (operation, creature, progress) => {
        state.operation = operation;
        work.report(operation, creature, progress);
      },
    },
  ).finally(() => state.settled = true);
  return { state, made };
}

/** Waits until the worker has been asked `count` times, or the work settled. */
async function untilAsked(
  asked: unknown[],
  state: { settled: boolean },
  count = 1,
) {
  while (asked.length < count && !state.settled) {
    // deno-lint-ignore no-await-in-loop
    await tick(5);
  }
  assert(asked.length >= count, "the worker was not asked to compact");
}

async function seeded(body: () => Promise<void>) {
  await initWasmForTests();
  setRandomNumberGenerator(createSeededRng(4316));
  try {
    await body();
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
}

Deno.test("compaction in a worker isolate gives the inline candidates (Issue #4316)", async () => {
  await initWasmForTests();
  const dataSetDir = await Deno.makeTempDir();
  const worker = new WorkerHandler(dataSetDir, "MSE", false);
  try {
    await worker.waitUntilReady();
    const compacts = Creature.fromJSON(foldableJSON());
    const inline = compacts.compactVariants(false);
    assertExists(inline.safe, "the fixture must compact");
    const request = compactVariantsRequest(compacts, false);
    const response = await worker.compactVariants(request);
    assertEquals(response.error, undefined);
    const offThread = compactVariantsFromAnswer(
      request,
      response.compactVariants!.answer,
    );
    assertEquals(offThread.safe?.exportJSON(), inline.safe.exportJSON());
    assertEquals(
      offThread.aggressive?.exportJSON(),
      inline.aggressive?.exportJSON(),
    );

    const minimal = new Creature(2, 1);
    assertEquals(minimal.compactVariants(false), {});
    const nothing = compactVariantsRequest(minimal, false);
    const reply = await worker.compactVariants(nothing);
    assertEquals(
      compactVariantsFromAnswer(nothing, reply.compactVariants!.answer),
      {},
    );
  } finally {
    worker.terminate();
    await Deno.remove(dataSetDir, { recursive: true });
  }
});

Deno.test("FindTunePopulation.make leaves the event loop running while a worker compacts, and asks once (Issue #4316)", () =>
  seeded(async () => {
    const run = population();
    const { worker, asked, answer } = heldWorker();
    usePool(run.neat, { selectShortTaskWorker: () => worker });
    let pairings = 0;
    run.neat.setPhaseObserver((_phase, operation) => {
      if (operation?.startsWith("operation=fineTuneImprovement ")) pairings++;
    });
    const { state, made } = startMake(run);
    await untilAsked(asked, state);
    // Timers fire while the reply is outstanding.
    let ticks = 0;
    const interval = setInterval(() => ticks++, 1);
    await tick(50);
    clearInterval(interval);
    assert(ticks > 1, `only ${ticks} timer(s) fired`);
    assertEquals(state.settled, false);
    assertEquals(state.operation, "fine-tune-yield");
    answer(0);
    const result = await made;
    assert(result.some(isCompaction), "the compaction candidate is missing");
    assert(pairings > 1, "the scenario must pair several partners");
    assertEquals(asked.length, 1);
  }));

Deno.test("retry pairing: its compaction runs in a worker too (Issue #4316)", () =>
  seeded(async () => {
    const run = population();
    const drifted = scored(1.7, 0.5);
    drifted.memetic = { generation: 1, score: 0.1, biases: {}, weights: {} };
    run.genus.addCreature(drifted);
    const { worker, asked, answer } = heldWorker();
    usePool(run.neat, { selectShortTaskWorker: () => worker });
    const { state, made } = startMake(run);
    await untilAsked(asked, state);
    answer(0);
    await untilAsked(asked, state, 2);
    assertEquals(state.operation, "fine-tune-yield");
    answer(1);
    const result = await made;
    assert(
      result.some((c) => isCompaction(c) && getTag(c, "approach") === "retry"),
      "the retry compaction candidate is missing",
    );
  }));

Deno.test("training result: its compaction runs in a worker (Issue #4316)", () =>
  seeded(async () => {
    const neat = new Neat(2, 1, { seed: 4316, populationSize: 4 }, []);
    const incumbent = scored(1, -0.5);
    const trained = Creature.fromJSON(foldableJSON(1.3));
    const reply: ResponseData = {
      taskID: 1,
      duration: 10,
      train: {
        ID: incumbent.uuid!,
        creature: exportJSONWithRuntimeIds(trained),
        error: 0.05,
        trace: { input: 2, output: 1, neurons: [], synapses: [] },
      },
    };
    const { worker, asked, answer } = heldWorker();
    const training = {
      trainTracked: () => ({ taskID: 1, response: Promise.resolve(reply) }),
    };
    usePool(neat, {
      selectWorker: () => training,
      getIdleWorkers: () => [],
      hasHealthyWorker: () => true,
      selectShortTaskWorker: () => worker,
    });
    Object.assign(neat, {
      trainingRegressionTracker: new TrainingRegressionTracker(),
    });
    const state = { settled: false };
    scheduleTraining(neat, incumbent, 5);
    const done = Promise.all(neat.trainingInProgress.values())
      .finally(() => state.settled = true);
    await untilAsked(asked, state);
    await tick(5);
    assertEquals(state.settled, false);
    answer(0);
    await done;
    const backtracked = neat.trainingComplete[0].train!.backtracked!;
    assert(getTag(backtracked, "old-neurons"), "not the compaction candidate");
    assertEquals(asked.length, 1);
  }));

/** A run whose end time is on a fake clock. */
function endingRun() {
  const run = population();
  const clock = { t: 0 };
  Object.assign(run.neat, { endTimeTS: 1_000, runNow: () => clock.t });
  const held = heldWorker();
  usePool(run.neat, { selectShortTaskWorker: () => held.worker });
  const work = fineTuneWork(run.neat, run.neat.abandonEpoch);
  return { run, clock, work, ...held };
}

Deno.test("end time: fine-tune waits for the worker until the end time, then goes on without it (Issue #4316)", async () => {
  await seeded(async () => {
    const before = endingRun();
    const { state, made } = startMake(before.run, before.work);
    await untilAsked(before.asked, state);
    // Longer than one poll of the end time.
    await tick(400);
    assertEquals(state.settled, false);
    before.answer(0);
    assert((await made).some(isCompaction));
  });
  await seeded(async () => {
    const after = endingRun();
    const { state, made } = startMake(after.run, after.work);
    await untilAsked(after.asked, state);
    after.clock.t = 2_000;
    assertEquals((await made).filter(isCompaction), []);
    // The late failure is dropped; an unhandled rejection would fail the test.
    after.asked[0].reject(new Error("late crash"));
    await tick(10);
  });
});

for (const failure of ["error reply", "rejection"] as const) {
  Deno.test(`a worker compaction failure (${failure}) is logged and fine-tune goes on (Issue #4316)`, () =>
    seeded(async () => {
      const run = population();
      const { worker, asked } = heldWorker();
      usePool(run.neat, { selectShortTaskWorker: () => worker });
      const previous = getLogger();
      const errors: string[] = [];
      setLogger({
        debug: (...args) => previous.debug(...args),
        info: (...args) => previous.info(...args),
        warn: (...args) => previous.warn(...args),
        error: (...args) => errors.push(args.map(String).join(" ")),
      });
      try {
        const { state, made } = startMake(run);
        await untilAsked(asked, state);
        if (failure === "rejection") {
          asked[0].reject(new Error("compaction blew up"));
        } else {
          asked[0].resolve({
            taskID: 1,
            duration: 1,
            error: { message: "compaction blew up" },
          });
        }
        const result = await made;
        assert(result.length > 0, "no tuned candidates");
        assertEquals(result.filter(isCompaction), []);
        assertEquals(asked.length, 1);
        assert(
          errors.some((line) => line.includes("compaction blew up")),
          JSON.stringify(errors),
        );
      } finally {
        setLogger(previous);
      }
    }));
}

interface StubState {
  busy?: boolean;
  healthy?: boolean;
  longTask?: boolean;
  discovery?: boolean;
  pending?: number;
}

function stub(state: StubState): WorkerHandler {
  return {
    isBusy: () => state.busy === true,
    isHealthy: () => state.healthy !== false,
    isRunningLongTask: () => state.longTask === true,
    hasDiscoveryInFlight: () => state.discovery === true,
    getPendingTaskCount: () => state.pending ?? 0,
  } as unknown as WorkerHandler;
}

Deno.test("selectShortTaskWorker takes an idle, else least loaded, eligible worker (Issue #4316)", () => {
  const unfit = [
    stub({ healthy: false }),
    stub({ busy: true, longTask: true }),
    stub({ discovery: true }),
  ];
  const loaded = stub({ busy: true, pending: 3 });
  const lighter = stub({ busy: true, pending: 1 });
  const idle = stub({});
  const select = (workers: WorkerHandler[]) =>
    new WorkerPool(workers).selectShortTaskWorker();
  assert(select([...unfit, loaded, idle]) === idle);
  assert(select([...unfit, loaded, lighter]) === lighter);
  assertEquals(select(unfit), undefined);
  assertEquals(select([]), undefined);
});

Deno.test("compactOnWorkerPool chooses between the fast and heavy pools (Issue #4316)", async () => {
  await initWasmForTests();
  const creature = Creature.fromJSON(foldableJSON());
  const cases: {
    name: string;
    fast: StubState;
    heavy: StubState;
    asked: string[];
  }[] = [
    { name: "fast idle", fast: {}, heavy: {}, asked: ["fast"] },
    {
      name: "fast none, heavy idle",
      fast: { discovery: true },
      heavy: {},
      asked: ["heavy"],
    },
    {
      name: "fast none, heavy busy",
      fast: { discovery: true },
      heavy: { busy: true },
      asked: ["heavy"],
    },
    {
      name: "fast busy, heavy idle",
      fast: { busy: true },
      heavy: {},
      asked: ["heavy"],
    },
    {
      name: "both busy",
      fast: { busy: true },
      heavy: { busy: true },
      asked: ["fast"],
    },
    {
      name: "neither eligible",
      fast: { discovery: true },
      heavy: { healthy: false },
      asked: [],
    },
  ];
  for (const { name, fast, heavy, asked } of cases) {
    const got: string[] = [];
    const pool = (label: string, state: StubState) =>
      new WorkerPool([Object.assign(stub(state), {
        compactVariants: () => {
          got.push(label);
          // Never answers: only who was asked matters here.
          return new Promise<ResponseData>(() => {});
        },
      })]);
    const sent = compactOnWorkerPool({
      fastWorkerPool: pool("fast", fast),
      heavyWorkerPool: pool("heavy", heavy),
    })(creature, false);
    assertEquals(got, asked, name);
    assertEquals(sent === undefined, asked.length === 0, name);
  }
});

Deno.test("with no eligible worker fine-tune still offers the compaction candidate (Issue #4316)", () =>
  seeded(async () => {
    const run = population();
    usePool(run.neat, { selectShortTaskWorker: () => undefined });
    const { made } = startMake(run);
    assert((await made).some(isCompaction));
  }));
