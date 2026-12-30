/**
 * A settling training result is fine-tuned towards the trained creature and away
 * from it (Issue #4316). These hold what becomes of the result when something
 * happens to the run, the task or the creature meanwhile.
 */
import { assert, assertEquals } from "@std/assert";
import { addTag, getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Neat } from "@neat/Neat.ts";
import { scheduleTraining } from "@neat/NeatScheduling.ts";
import { TrainingRegressionTracker } from "@neat/TrainingRegressionTracker.ts";
import { exportJSONWithRuntimeIds } from "@architecture/PopulateRuntimeIdsFromCreature.ts";
import type { ResponseData } from "@multithreading/workers/WorkerHandler.ts";
import type { EventLoopWatchdogPhase } from "@neat/EventLoopWatchdog.ts";
import { calculate as calculateScore } from "@architecture/Score.ts";
import { buildLargeCreatureJSON } from "../fixtures/LargeCreatureFixture.ts";
import { initWasmForTests } from "../_initWasm.ts";

function creatures(): { incumbent: Creature; trained: Creature } {
  const json = buildLargeCreatureJSON({
    inputs: 4,
    outputs: 2,
    hidden: 30,
    synapses: 200,
    seed: 4316,
  });
  const incumbent = Creature.fromJSON(json);
  CreatureUtil.makeUUID(incumbent);
  addTag(incumbent, "error", "0.5");
  incumbent.score = -0.5;
  const trained = Creature.fromJSON(json);
  trained.synapses.forEach((s, i) => s.weight += 0.05 * ((i % 7) - 3) + 0.01);
  trained.neurons.forEach((n, i) => {
    if (n.type !== "input") n.bias += 0.05 * ((i % 7) - 3) + 0.01;
  });
  return { incumbent, trained };
}

interface ScenarioOptions {
  /** The error the stub worker reports; the incumbent's is 0.5. */
  error?: number;
  traceStore?: string;
  /** The worker rejects with this instead of answering. */
  failure?: Error;
}

/** A real Neat with a stub training worker answering with `trained`. */
function scenario(
  { error = 0.25, traceStore, failure }: ScenarioOptions = {},
) {
  const neat = new Neat(
    4,
    2,
    { seed: 4316, populationSize: 4, traceStore },
    [],
  );
  const { incumbent, trained } = creatures();
  const reply: ResponseData = {
    taskID: 1,
    duration: 10,
    train: {
      ID: incumbent.uuid!,
      creature: exportJSONWithRuntimeIds(trained),
      error,
      trace: traceStore
        ? trained.traceJSON()
        : { input: 4, output: 2, neurons: [], synapses: [] },
    },
  };
  const worker = {
    trainTracked: () => ({
      taskID: 1,
      response: failure ? Promise.reject(failure) : Promise.resolve(reply),
    }),
  };
  const pool = {
    selectWorker: () => worker,
    getIdleWorkers: () => [],
    hasHealthyWorker: () => true,
  };
  Object.assign(neat, {
    heavyWorkerPool: pool,
    fastWorkerPool: pool,
    trainingRegressionTracker: new TrainingRegressionTracker(),
  });
  return { neat, incumbent, trained };
}

const isFineTune = (operation: string | undefined) =>
  operation?.startsWith("operation=training-fine-tune ") === true;

type Published = [EventLoopWatchdogPhase, string | undefined];

async function settle(
  { onTune, tiedScore, prepare, onScheduled, ...options }:
    & ScenarioOptions
    & {
      /** Runs on the run before the training is scheduled. */
      prepare?: (neat: Neat) => void;
      /** Runs once the task is with the worker, before it answers. */
      onScheduled?: (incumbent: Creature, neat: Neat) => void;
      /** Runs when the fine-tune has been reported, before Rust starts on it. */
      onTune?: (neat: Neat, incumbent: Creature) => void;
      /** Give the incumbent the trained score, so no variant can be made. */
      tiedScore?: boolean;
    } = {},
) {
  await initWasmForTests();
  const { neat, incumbent, trained } = scenario(options);
  if (tiedScore) {
    incumbent.score = calculateScore(
      Creature.fromJSON(exportJSONWithRuntimeIds(trained)),
      options.error!,
      neat.config.costOfGrowth,
    );
  }
  const published: Published[] = [];
  neat.setPhaseObserver((phase, operation) => {
    published.push([phase, operation]);
    if (isFineTune(operation)) onTune?.(neat, incumbent);
  });
  prepare?.(neat);
  scheduleTraining(neat, incumbent, 5);
  onScheduled?.(incumbent, neat);
  await Promise.all(neat.trainingInProgress.values());
  const regressions = neat.trainingRegressionTracker.entries.get(
    incumbent.uuid!,
  )?.consecutiveRegressions ?? 0;
  const tunings = published.filter(([, operation]) => isFineTune(operation));
  return { neat, incumbent, regressions, published, tunings: tunings.length };
}

/** Ends the run's time, by the clock that fine-tune goes by. */
function endTime(neat: Neat) {
  Object.assign(neat, { endTimeTS: 1, runNow: () => 1 });
}

Deno.test("training result: it is fine-tuned both ways", async () => {
  const { neat, tunings } = await settle();
  assertEquals(tunings, 1);
  assertEquals(neat.trainingComplete.length, 1);
  const train = neat.trainingComplete[0].train!;
  assertEquals(getTag(train.backtracked!, "trainVariant"), "overshot");
  assertEquals(getTag(train.forward!, "trainVariant"), "undershot");
});

Deno.test("training result: a run abandoned mid fine-tune records nothing (Issue #4316)", async () => {
  const { neat, tunings } = await settle({
    onTune: (neat) => neat.abandonEpoch++,
  });
  assertEquals(tunings, 1);
  assertEquals(neat.trainingComplete.length, 0);
});

Deno.test("training result: a task replaced mid fine-tune records nothing against its replacement (Issue #4316)", async () => {
  const replacement = new Promise<void>(() => {});
  let replaced: string | undefined;
  const { neat } = await settle({
    onTune: (neat, incumbent) => {
      replaced = incumbent.uuid!;
      // An infinite deadline marks an answered task that is being fine-tuned.
      assertEquals(
        neat.trainingDeadlines.get(replaced),
        Number.POSITIVE_INFINITY,
      );
      neat.trainingInProgress.set(replaced, replacement);
    },
  });
  assert(replaced, "the task must be replaced during its fine-tune");
  assertEquals(neat.trainingComplete.length, 0);
  assert(neat.trainingInProgress.get(replaced) === replacement);
});

Deno.test("training result: disposing the creature mid fine-tune keeps the result (Issue #4316)", async () => {
  const { neat, tunings } = await settle({
    onTune: (_neat, incumbent) => incumbent.dispose(),
  });
  assertEquals(tunings, 1);
  assertEquals(neat.trainingComplete.length, 1);
  assert(neat.trainingComplete[0].train?.backtracked);
  assert(neat.trainingComplete[0].train?.forward);
});

Deno.test("training result: disposing the creature before the worker answers keeps the result (Issue #4524)", async () => {
  const kept = await settle();
  const { neat } = await settle({ onScheduled: (c) => c.dispose() });
  assertEquals(neat.trainingComplete.length, 1);
  const { backtracked, forward } = neat.trainingComplete[0].train!;
  const expected = kept.neat.trainingComplete[0].train!;
  assert(backtracked && forward);
  assertEquals(backtracked, expected.backtracked);
  assertEquals(forward, expected.forward);
});

Deno.test("training result: a failed training still records the creature that was disposed meanwhile (Issue #4524)", async () => {
  const { neat, incumbent } = await settle({
    failure: new Error("the worker failed"),
    onScheduled: (c) => c.dispose(),
  });
  assertEquals(incumbent.neurons.length, 0);
  assertEquals(neat.trainingComplete.length, 1);
  const { creature } = neat.trainingComplete[0].train!;
  assertEquals(creature.synapses.length, creatures().incumbent.synapses.length);
});

Deno.test("training result: the stuck-task watchdog leaves an answered task that is being fine-tuned (Issue #4316)", async () => {
  let swept: string[] | undefined;
  const { neat } = await settle({
    onTune: (neat) => {
      swept = neat.abandonStuckTrainingTasks(Number.MAX_SAFE_INTEGER);
    },
  });
  assertEquals(swept, []);
  assertEquals(neat.trainingComplete.length, 1);
});

Deno.test("training result: past the end time it is recorded with no variant, and is no regression (Issue #4316)", async () => {
  const { neat, tunings, regressions } = await settle({
    error: 0.75,
    onScheduled: (_incumbent, neat) => endTime(neat),
  });
  assertEquals(tunings, 0);
  assertEquals(neat.trainingComplete.length, 1);
  const train = neat.trainingComplete[0].train!;
  assertEquals(train.backtracked, undefined);
  assertEquals(train.forward, undefined);
  assertEquals(regressions, 0);

  const open = await settle({ error: 0.75 });
  assert(open.neat.trainingComplete[0].train?.backtracked);
  assert(open.neat.trainingComplete[0].train?.forward);
});

Deno.test("training result: a higher error with no variant and the end time not reached is a regression (Issue #4316)", async () => {
  const { neat, regressions } = await settle({ error: 0.75, tiedScore: true });
  assertEquals(neat.trainingComplete[0].train?.backtracked, undefined);
  assertEquals(neat.trainingComplete[0].train?.forward, undefined);
  assertEquals(regressions, 1);
});

const AWAIT_BREEDING = "operation=await-breeding generation=0";

Deno.test("training result: the operation the run is waiting in is published again after the fine-tune (Issue #4316)", async () => {
  const { published, tunings } = await settle({
    prepare: (neat) => neat.markPhase("breeding", AWAIT_BREEDING),
  });
  assertEquals(tunings, 1);
  assertEquals(published.at(-2)?.[0], "breeding");
  assert(isFineTune(published.at(-2)?.[1]), JSON.stringify(published));
  assertEquals(published.at(-1), ["breeding", AWAIT_BREEDING]);
});

Deno.test("training result: a phase the run enters during the fine-tune is the one published again (Issue #4316)", async () => {
  const { published } = await settle({
    prepare: (neat) => neat.markPhase("breeding", AWAIT_BREEDING),
    onTune: (neat) => neat.markPhase("mutation"),
  });
  assertEquals(published.at(-1), ["mutation", undefined]);
});

Deno.test("training result: the trace is on disk when the training promise settles (Issue #4316)", async () => {
  const traceStore = await Deno.makeTempDir();
  try {
    await settle({ traceStore });
    const files = (await Array.fromAsync(Deno.readDir(traceStore))).map(
      (entry) => entry.name,
    );
    assertEquals(files.length, 1, JSON.stringify(files));
    assert(files[0].endsWith(".json"));
  } finally {
    await Deno.remove(traceStore, { recursive: true });
  }
});
