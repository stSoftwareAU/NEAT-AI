/** A lane of an evolution (Issue #4502). Its trainings are in `test/workers/TrainingWorker.ts`. */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import {
  CURRENT_GENERATION_TAG,
  WARMUP_GENERATIONS_TAG,
} from "@architecture/CreatureFactory.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { createNeatConfig, usualConfig } from "@config/NeatConfig.ts";
import { Creature } from "@creature";
import { Costs } from "@costs";
import { DatasetError } from "@errors/DatasetError.ts";
import { EvolutionThreads } from "@multithreading/EvolutionThreads.ts";
import {
  type ScoringRules,
  WorkerHandler,
} from "@multithreading/workers/WorkerHandler.ts";
import { addTag, getTag } from "@stsoftware/tags/mod";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { closeNeatAiLibrary } from "@utils/NeatAiLibrary.ts";
import { WorkerTaskCancelledError } from "@workers/WorkerTaskCancelledError.ts";
import { distantCreature, distantData, ENDLESS } from "../_endlessTraining.ts";
import { initWasmForTests } from "../_initWasm.ts";
import { hold } from "./_hold.ts";

/** What {@link distantCreature} scores with {@link distantData}. */
const ERROR = `${99_999 ** 2}`;

const { racing, rustScorer } = usualConfig();
const RULES: ScoringRules = {
  scored: [],
  costOfGrowth: 0,
  feedbackLoop: false,
  racing,
  rustScorer,
  elitism: 2,
  threads: 1,
};

const CROSSING = {
  geneticCompatibilityThreshold: 0,
  interSpeciesCrossoverThreshold: 0,
  forwardOnly: true,
};

interface Stage {
  lane: WorkerHandler;
  threads: EvolutionThreads;
  dir: string;
  /** What was warned of the lane. The machine's own warnings aren't here. */
  warnings: string[];
}

/** Tries a lane that has one thread, which has ended by the time this has. */
async function onLane(body: (stage: Stage) => Promise<void>) {
  await initWasmForTests();
  const dir = distantData();
  const threads = new EvolutionThreads({ threads: 1, long: 1 });
  const lane = new WorkerHandler(dir, "MSE", threads);
  const warnings: string[] = [];
  const logger = getLogger();
  setLogger({
    ...logger,
    error: () => {},
    warn: (...args: unknown[]) => {
      const text = args.join(" ");
      if (!text.includes("No GPU detected")) warnings.push(text);
    },
  });
  let running = 0;
  try {
    await body({ lane, threads, dir, warnings });
  } finally {
    lane.terminate();
    running = threads.stop(5_000);
    closeNeatAiLibrary();
    setLogger(logger);
    await Deno.remove(dir, { recursive: true });
  }
  assertEquals(running, 0);
}

/** What `lane` says about the error of `creature`. */
async function score(lane: WorkerHandler, creature: Creature): Promise<string> {
  CreatureUtil.makeUUID(creature);
  const { evaluate } = await lane.score([creature], RULES).response;
  return evaluate!.scores[0].error;
}

function creatureOf(hidden: number): Creature {
  return new Creature(1, 1, { layers: [{ count: hidden }] });
}

function discoveryConfig(dir: string) {
  return createNeatConfig({
    costName: "MSE",
    discoverySampleRate: 1,
    discoveryRecordTimeOutMinutes: 1,
    discoveryAnalysisTimeoutMinutes: 1,
    discoveryBaseDirectory: dir,
    // It would set its own otherwise.
    logger: getLogger(),
  });
}

Deno.test("a lane scores creatures as they do themselves", () =>
  onLane(async ({ lane, dir }) => {
    const creatures = [distantCreature(), distantCreature()];
    creatures[1].neurons[1].bias = 99_999;
    creatures.forEach((creature) => CreatureUtil.makeUUID(creature));
    const { taskID, response } = lane.score(creatures, RULES);
    assertEquals(taskID, 1);
    const { evaluate } = await response;
    assertEquals(evaluate?.scores.map(({ error }) => error), [ERROR, "0"]);
    assertEquals(evaluate?.records, 1);
    assertEquals(
      `${
        (await creatures[0].evaluateDir(dir, Costs.find("MSE"), false)).error
      }`,
      ERROR,
    );
  }));

Deno.test("a lane works with the creature as it was when it was given", () =>
  onLane(async ({ lane, threads }) => {
    await using held = await hold(threads);
    const creature = distantCreature();
    const scored = score(lane, creature);
    creature.neurons[1].bias = 5;
    creature.dispose();
    await held.letGo();
    assertEquals(await scored, ERROR);
  }));

Deno.test("a lane is busy while a task of it has no answer", () =>
  onLane(async ({ lane, threads }) => {
    assertEquals([lane.isBusy(), lane.getCumulativeBusyMs()], [false, 0]);
    await using held = await hold(threads);
    const tasks = [
      score(lane, distantCreature()),
      score(lane, distantCreature()),
    ];
    assertEquals([lane.isBusy(), lane.getPendingTaskCount()], [true, 2]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert(lane.getCumulativeBusyMs() >= 10);
    await held.letGo();
    await Promise.all(tasks);
    assertEquals([lane.isBusy(), lane.getPendingTaskCount()], [false, 0]);
    const busy = lane.getCumulativeBusyMs();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assertEquals(lane.getCumulativeBusyMs(), busy);
  }));

Deno.test("a lane searches for what would improve a creature", () =>
  onLane(async ({ lane, dir }) => {
    const base = `${dir}/discovery`;
    const task = lane.discover(distantCreature(), discoveryConfig(base));
    assertEquals(lane.hasDiscoveryInFlight(), true);
    const { discover, error } = await task;
    assertEquals(error, undefined);
    assert(discover);
    assert(
      // Without a GPU there is only what the creature's own shape suggests.
      ["completed", "native-analysis-unavailable"].includes(
        discover.analysisOutcome ?? "",
      ),
    );
    assertEquals(lane.hasDiscoveryInFlight(), false);
  }));

Deno.test("a training leaves out how warm its creature is (Issue #2911)", () =>
  onLane(async ({ lane }) => {
    const creature = distantCreature();
    addTag(creature, WARMUP_GENERATIONS_TAG, "1440");
    addTag(creature, CURRENT_GENERATION_TAG, "12");
    addTag(creature, "error", "0.5");
    creature.score = 1.23;
    const { train, error } = await lane.train(creature, {
      ...ENDLESS,
      iterations: 1,
    });
    assertEquals(error, undefined);
    assert(train);
    assertEquals(
      [
        WARMUP_GENERATIONS_TAG,
        CURRENT_GENERATION_TAG,
        "untrained-error",
        "untrained-score",
      ].map((name) => getTag(train.creature, name)),
      [null, null, "0.5", "1.23"],
    );
  }));

Deno.test("a task that fails says why, each in its own way (Issue #1761)", () =>
  onLane(async ({ threads, dir }) => {
    const gone = `${dir}/gone`;
    const lane = new WorkerHandler(gone, "MSE", threads);
    const unreadable = Object.assign(distantCreature(), {
      exportJSON: () => ({ input: -1 }),
    });
    const answers = await Promise.all([
      lane.train(distantCreature(), { iterations: 1 }),
      lane.discover(distantCreature(), discoveryConfig(`${dir}/discovery`)),
      lane.breed(
        unreadable as unknown as Creature,
        distantCreature(),
        CROSSING,
      ),
    ]);
    const outcomes = answers.map(
      ({ taskID: _, duration: __, error, ...outcome }) => {
        assert(error?.message, "a failure has its reason");
        return outcome;
      },
    );
    assertEquals(outcomes, [
      {},
      { discover: { ID: "error" } },
      { breed: { success: false } },
    ]);
    // Without scores there is no next generation, so this one is thrown.
    await assertRejects(
      () => score(lane, distantCreature()),
      DatasetError,
      gone,
    );
  }));

Deno.test("a task that was cancelled before it began never runs (GRQ #4489)", () =>
  onLane(async ({ lane, threads, warnings }) => {
    await using held = await hold(threads);
    const { taskID, response } = lane.trainTracked(
      distantCreature(),
      ENDLESS,
      "wanted",
    );
    const refused = assertRejects(() => response, WorkerTaskCancelledError);
    const scored = score(lane, distantCreature());
    const cause = new Error("the deadline");

    assertEquals(lane.cancelTask(taskID, "it took too long", cause), true);
    assertEquals(lane.cancelTask(taskID, "it took too long"), false);
    const error = await refused;
    assertEquals(
      [error.taskID, error.workerID, error.reason, error.cause],
      [taskID, lane.workerID, "it took too long", cause],
    );
    assertEquals(warnings.length, 1);
    assertStringIncludes(warnings[0], "it took too long");

    // The lane goes on, and so do its other tasks.
    assertEquals([lane.isHealthy(), lane.getPendingTaskCount()], [true, 1]);
    await held.letGo();
    assertEquals(await scored, ERROR);
  }));

Deno.test("a quarantine names each task as one that was in the way (Issue #4095)", () =>
  onLane(async ({ lane, threads, dir, warnings }) => {
    await using held = await hold(threads);
    const creatures = [creatureOf(2), creatureOf(3), creatureOf(4)];
    const uuids = creatures.map((creature) => CreatureUtil.makeUUID(creature));
    const tasks = [
      lane.train(creatures[0], ENDLESS),
      lane.trainTracked(creatures[1], ENDLESS, uuids[1]).response,
      lane.discover(creatures[2], discoveryConfig(`${dir}/discovery`)),
      score(lane, distantCreature()),
    ];
    assertEquals(lane.hasDiscoveryInFlight(), true);

    const why = "the culprit never returned";
    lane.quarantine(why);
    lane.quarantine("it is out already");
    const reasons = (await Promise.allSettled(tasks)).map((outcome) => {
      assert(outcome.status === "rejected");
      assert(outcome.reason instanceof WorkerTaskCancelledError);
      return outcome.reason.reason;
    });
    assertEquals(reasons, [
      ...uuids.map((uuid) =>
        `task ${uuid} was queued on worker-${lane.workerID} when it was ` +
        `quarantined, so it never got a result of its own: ${why}`
      ),
      // It has no name of its own.
      why,
    ]);
    assertEquals([lane.isHealthy(), lane.isBusy()], [false, false]);
    assertEquals(lane.hasDiscoveryInFlight(), false);
    assertEquals(
      warnings.filter((line) => line.includes("] quarantined")).length,
      1,
    );
    await assertRejects(
      () => score(lane, distantCreature()),
      Error,
      `takes no more tasks: it was quarantined: ${why}`,
    );

    // The threads go on with the work of other lanes.
    const other = new WorkerHandler(dir, "MSE", threads);
    const scored = score(other, distantCreature());
    await held.letGo();
    assertEquals(await scored, ERROR);
  }));

Deno.test("a lane that takes no more tasks finishes those that it has", () =>
  onLane(async ({ lane, threads }) => {
    await using held = await hold(threads);
    const scored = score(lane, distantCreature());
    lane.beginTeardown();
    await assertRejects(
      () => score(lane, distantCreature()),
      Error,
      "takes no more tasks: the run is ending",
    );
    await held.letGo();
    assertEquals(await scored, ERROR);
  }));

Deno.test("a lane that ends says which tasks are lost (GRQ #4489)", () =>
  onLane(async ({ lane, threads, warnings }) => {
    await using held = await hold(threads);
    let settled = false;
    for (const creature of [distantCreature(), distantCreature()]) {
      score(lane, creature).finally(() => settled = true);
    }
    // Neither has begun, so nothing of them runs.
    assertEquals(await lane.awaitNativeIdle(0), true);
    lane.terminate();
    lane.terminate();
    assertEquals(warnings, [
      `[worker-${lane.workerID}] terminated with 2 task(s) still in flight ` +
      "(1, 2) — their results are lost (GRQ #4489)",
    ]);
    assertEquals(lane.isBusy(), false);
    await held.letGo();
    await held.job.answer;
    assertEquals(settled, false);
  }));

Deno.test("a training that never began says so when it is overdue", () =>
  onLane(async ({ lane, threads }) => {
    await using held = await hold(threads);
    const { taskID, response } = lane.trainTracked(
      distantCreature(),
      { ...ENDLESS, iterations: 1 },
      "late",
    );
    assertEquals(
      lane.trainingTimeoutReason(taskID, "it was slow"),
      "training task late was queued and had not started before its response " +
        "deadline",
    );
    await held.letGo();
    await response;
    assertEquals(
      lane.trainingTimeoutReason(taskID, "it was slow"),
      "it was slow",
    );
  }));
