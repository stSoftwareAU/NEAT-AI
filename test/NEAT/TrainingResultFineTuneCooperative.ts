/**
 * Issue #4316: a settling training result ran two fine-tunes synchronously on
 * the main thread, each compacting the same creature. Cost is modelled on a fake
 * clock charged by `compactVariants()` and `fix()`; a real `setTimeout` loop
 * stands in for the main-loop heartbeat.
 */
import { assert, assertEquals } from "@std/assert";
import { addTag, getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Neat } from "@neat/Neat.ts";
import { Genus } from "@neat/Genus.ts";
import { scheduleTraining } from "@neat/NeatScheduling.ts";
import { TrainingRegressionTracker } from "@neat/TrainingRegressionTracker.ts";
import { exportJSONWithRuntimeIds } from "@architecture/PopulateRuntimeIdsFromCreature.ts";
import type { ResponseData } from "@multithreading/workers/WorkerHandler.ts";
import {
  createCooperativeYield,
  type EvolutionWork,
} from "@neat/EvolutionWork.ts";
import {
  createHeartbeatBeat,
  createOperationTracker,
  type EventLoopWatchdogPhase,
} from "@neat/EventLoopWatchdog.ts";
import { FindTunePopulation } from "@blackbox/FineTunePopulation.ts";
import {
  createCompactOnce,
  fineTuneImprovementCooperatively,
} from "@blackbox/FineTune.ts";
import { calculate as calculateScore } from "@architecture/Score.ts";
import {
  createSeededRng,
  resetGlobalRandomNumberGeneratorForTesting,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { buildLargeCreatureJSON } from "../fixtures/LargeCreatureFixture.ts";
import { initWasmForTests } from "../_initWasm.ts";

const COMPACT_MS = 1_000;
const FIX_MS = 100;

interface Clock {
  t: number;
}

/**
 * Charges the fake clock for each compaction and repair, noting when each
 * outermost one starts; returns the undo.
 */
function charge(
  clock: Clock,
  onFix: () => void = () => {},
  compactMS = COMPACT_MS,
  starts: number[] = [],
): () => void {
  type Method = (...args: unknown[]) => unknown;
  const proto = Creature.prototype as unknown as Record<string, Method>;
  const { compactVariants, fix } = proto;
  let depth = 0;
  const timed = (
    method: Method,
    self: unknown,
    args: unknown[],
    costMS: number,
  ) => {
    if (depth === 0) starts.push(clock.t);
    clock.t += costMS;
    depth++;
    try {
      return method.apply(self, args);
    } finally {
      depth--;
    }
  };
  proto.compactVariants = function (this: unknown, ...args: unknown[]) {
    return timed(compactVariants, this, args, compactMS);
  };
  proto.fix = function (this: unknown, ...args: unknown[]) {
    onFix();
    return timed(fix, this, args, FIX_MS);
  };
  return () => {
    proto.compactVariants = compactVariants;
    proto.fix = fix;
  };
}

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
  clock: Clock,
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
    selectShortTaskWorker: () => undefined,
    getIdleWorkers: () => [],
    hasHealthyWorker: () => true,
  };
  Object.assign(neat, {
    heavyWorkerPool: pool,
    fastWorkerPool: pool,
    trainingRegressionTracker: new TrainingRegressionTracker(),
  });
  const realWork = neat.evolutionWork.bind(neat);
  neat.evolutionWork = (phase, epoch): EvolutionWork => ({
    ...realWork(phase, epoch),
    yield: createCooperativeYield(() => clock.t),
  });
  return { neat, incumbent, trained };
}

/** Runs `body` with a heartbeat loop; returns the largest fake-time gap. */
async function largestGap(
  clock: Clock,
  body: () => Promise<void>,
): Promise<number> {
  let last = clock.t;
  let gap = 0;
  let handle: ReturnType<typeof setTimeout>;
  const tick = () => {
    gap = Math.max(gap, clock.t - last);
    last = clock.t;
    handle = setTimeout(tick, 0);
  };
  handle = setTimeout(tick, 0);
  try {
    await body();
  } finally {
    clearTimeout(handle!);
  }
  return Math.max(gap, clock.t - last);
}

async function settle(
  {
    onFix,
    compactMS,
    endTimeMS,
    tiedScore,
    prepare,
    onScheduled,
    ...options
  }:
    & ScenarioOptions
    & {
      /** Runs on the run before the training is scheduled. */
      prepare?: (neat: Neat) => void;
      /** Runs once the task is with the worker, before it answers. */
      onScheduled?: (incumbent: Creature) => void;
      onFix?: (neat: Neat, incumbent: Creature) => void;
      compactMS?: number;
      /** The run's end time on the fake clock. */
      endTimeMS?: number;
      /** Give the incumbent the trained score, so no variant can be made. */
      tiedScore?: boolean;
    } = {},
) {
  await initWasmForTests();
  const clock = { t: 0 };
  const { neat, incumbent, trained } = scenario(clock, options);
  if (tiedScore) {
    incumbent.score = calculateScore(
      Creature.fromJSON(exportJSONWithRuntimeIds(trained)),
      options.error!,
      neat.config.costOfGrowth,
    );
  }
  let fixes = 0;
  const starts: number[] = [];
  const restore = charge(
    clock,
    () => {
      fixes++;
      onFix?.(neat, incumbent);
    },
    compactMS,
    starts,
  );
  try {
    const gap = await largestGap(clock, async () => {
      prepare?.(neat);
      scheduleTraining(neat, incumbent, 5);
      onScheduled?.(incumbent);
      // Set after dispatch, so the task's own deadline is not on the fake clock.
      if (endTimeMS !== undefined) {
        Object.assign(neat, { endTimeTS: endTimeMS, runNow: () => clock.t });
      }
      await Promise.all(neat.trainingInProgress.values());
    });
    const regressions = neat.trainingRegressionTracker.entries.get(
      incumbent.uuid!,
    )?.consecutiveRegressions ?? 0;
    return {
      neat,
      incumbent,
      gap,
      fixes,
      starts,
      regressions,
      elapsed: clock.t,
    };
  } finally {
    restore();
  }
}

Deno.test("training result: fine-tune never holds the thread for more than one sub-step (Issue #4316)", async () => {
  const { neat, gap } = await settle();
  assert(gap <= COMPACT_MS, `the thread was held for ${gap}ms`);
  assertEquals(neat.trainingComplete.length, 1);
  const train = neat.trainingComplete[0].train!;
  assertEquals(getTag(train.backtracked!, "trainVariant"), "overshot");
  assertEquals(getTag(train.forward!, "trainVariant"), "undershot");
});

Deno.test("training result: the two fine-tunes pay for one compaction (Issue #4316)", async () => {
  const free = await settle({ compactMS: 0 });
  const charged = await settle();
  assertEquals(charged.elapsed - free.elapsed, COMPACT_MS);
});

Deno.test("training result: a run abandoned mid fine-tune records nothing and starts no further sub-step (Issue #4316)", async () => {
  const allowed = await settle();
  assertEquals(allowed.neat.trainingComplete.length, 1);
  assert(allowed.fixes > 1);

  let abandoned = false;
  const stopped = await settle({
    onFix: (neat) => {
      if (abandoned) return;
      abandoned = true;
      neat.abandonEpoch++;
    },
  });
  assertEquals(stopped.fixes, 1);
  assertEquals(stopped.neat.trainingComplete.length, 0);
});

Deno.test("training result: a task replaced mid fine-tune records nothing against its replacement (Issue #4316)", async () => {
  const replacement = new Promise<void>(() => {});
  let replaced: string | undefined;
  const { neat } = await settle({
    onFix: (neat, incumbent) => {
      const uuid = incumbent.uuid!;
      // An infinite deadline marks an answered task that is being fine-tuned.
      if (
        replaced !== undefined ||
        neat.trainingDeadlines.get(uuid) !== Number.POSITIVE_INFINITY
      ) return;
      replaced = uuid;
      neat.trainingInProgress.set(uuid, replacement);
    },
  });
  assert(replaced, "the task must be replaced during its fine-tune");
  assertEquals(neat.trainingComplete.length, 0);
  assert(neat.trainingInProgress.get(replaced) === replacement);
});

Deno.test("training result: disposing the creature mid fine-tune keeps the result (Issue #4316)", async () => {
  let disposed = false;
  const { neat } = await settle({
    onFix: (_neat, incumbent) => {
      if (disposed) return;
      disposed = true;
      incumbent.dispose();
    },
  });
  assert(disposed);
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
    onFix: (neat) => {
      swept ??= neat.abandonStuckTrainingTasks(Number.MAX_SAFE_INTEGER);
    },
  });
  assertEquals(swept, []);
  assertEquals(neat.trainingComplete.length, 1);
});

Deno.test("training result: no sub-step starts once the end time has passed, and the result is still recorded (Issue #4316)", async () => {
  // The first repair runs from 0 to FIX_MS, across the end time.
  const endTimeMS = FIX_MS / 2;
  const cut = await settle({ error: 0.75, endTimeMS });
  assertEquals(cut.starts, [0]);
  assertEquals(cut.neat.trainingComplete.length, 1);
  const train = cut.neat.trainingComplete[0].train!;
  assertEquals(train.backtracked, undefined);
  assertEquals(train.forward, undefined);
  assertEquals(cut.regressions, 0);

  const open = await settle({
    error: 0.75,
    endTimeMS: Number.MAX_SAFE_INTEGER,
  });
  assert(open.starts.some((at) => at >= endTimeMS));
  assert(open.neat.trainingComplete[0].train?.backtracked);
  assert(open.neat.trainingComplete[0].train?.forward);
});

Deno.test("training result: a higher error with no variant and the end time not reached is a regression (Issue #4316)", async () => {
  const { neat, regressions } = await settle({
    error: 0.75,
    endTimeMS: Number.MAX_SAFE_INTEGER,
    tiedScore: true,
  });
  assertEquals(neat.trainingComplete[0].train?.backtracked, undefined);
  assertEquals(neat.trainingComplete[0].train?.forward, undefined);
  assertEquals(regressions, 1);
});

const AWAIT_BREEDING = "operation=await-breeding generation=0";

/** Settles a training result while the run is awaiting breeding. */
async function publishedWhileAwaitingBreeding(
  onFirstFix: (neat: Neat) => void = () => {},
) {
  const published: [EventLoopWatchdogPhase, string | undefined][] = [];
  let fixed = false;
  const { neat } = await settle({
    prepare: (neat) => {
      neat.setPhaseObserver((phase, operation) =>
        published.push([phase, operation])
      );
      neat.markPhase("breeding", AWAIT_BREEDING);
    },
    onFix: (neat) => {
      if (fixed) return;
      fixed = true;
      onFirstFix(neat);
    },
  });
  assertEquals(neat.trainingComplete.length, 1);
  return published;
}

const isTrainingFineTune = (operation: string | undefined) =>
  operation?.startsWith("operation=training-fine-tune-") === true;

Deno.test("training result: the operation the run is waiting in is published again after the fine-tune (Issue #4316)", async () => {
  const published = await publishedWhileAwaitingBreeding();
  const labels = published.filter(([, op]) => isTrainingFineTune(op));
  assert(labels.length > 0, JSON.stringify(published));
  assert(labels.every(([phase]) => phase === "breeding"));
  assertEquals(published.at(-1), ["breeding", AWAIT_BREEDING]);
});

Deno.test("training result: a phase the run enters during the fine-tune is the one published again (Issue #4316)", async () => {
  const published = await publishedWhileAwaitingBreeding((neat) =>
    neat.markPhase("mutation")
  );
  const entered = published.findIndex(([phase]) => phase === "mutation");
  const later = published.slice(entered + 1).filter(([, op]) =>
    isTrainingFineTune(op)
  );
  assert(later.length > 0, JSON.stringify(published));
  assert(later.every(([phase]) => phase === "mutation"));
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

Deno.test("FindTunePopulation.make pays for one compaction across its partners, with unchanged candidates (Issue #4316)", async () => {
  await initWasmForTests();
  const run = async (compactMS: number) => {
    const clock = { t: 0 };
    const { incumbent, trained } = creatures();
    const neat = new Neat(4, 2, { seed: 4316, populationSize: 20 }, []);
    const other = Creature.fromJSON(trained.exportJSON());
    other.synapses.forEach((s) => s.weight *= 1.1);
    incumbent.score = 0.75;
    trained.score = 0.25;
    other.score = 0.2;
    const genus = new Genus();
    neat.population = [incumbent, trained, other];
    for (const creature of neat.population) {
      CreatureUtil.makeUUID(creature);
      addTag(creature, "error", "0.1");
      addTag(creature, "score", String(creature.score));
      genus.addCreature(creature);
    }
    setRandomNumberGenerator(createSeededRng(4316));
    let pairings = 0;
    neat.setPhaseObserver((_phase, operation) => {
      if (operation?.startsWith("operation=fine-tune-compact ")) pairings++;
    });
    const restore = charge(clock, () => {}, compactMS);
    try {
      const made = await new FindTunePopulation(neat).make(
        incumbent,
        undefined,
        genus,
        neat.evolutionWork("fine-tune", neat.abandonEpoch),
      );
      return {
        uuids: made.map((c) => CreatureUtil.makeUUID(c)).sort(),
        pairings,
        elapsed: clock.t,
      };
    } finally {
      restore();
      resetGlobalRandomNumberGeneratorForTesting();
    }
  };
  const free = await run(0);
  const charged = await run(COMPACT_MS);
  assert(charged.pairings > 1, "the scenario must pair several partners");
  assertEquals(charged.elapsed - free.elapsed, COMPACT_MS);
  assertEquals(charged.uuids, free.uuids);

  // The same pairings, each compacting for itself, make the same candidates.
  const { incumbent, trained } = creatures();
  incumbent.score = 0.75;
  trained.score = 0.25;
  const pair = async (share: boolean) => {
    const once = share ? createCompactOnce(incumbent, false) : undefined;
    setRandomNumberGenerator(createSeededRng(7));
    const made: string[] = [];
    for (let i = 0; i < 2; i++) {
      // Pairings run one after the other, as in `make`.
      // deno-lint-ignore no-await-in-loop
      const tuned = await fineTuneImprovementCooperatively(
        undefined,
        incumbent,
        trained,
        false,
        3,
        false,
        undefined,
        once,
      );
      made.push(...tuned.map((c) => CreatureUtil.makeUUID(c)));
    }
    return made;
  };
  try {
    assertEquals(await pair(true), await pair(false));
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
});

/** One cooperative fine-tune with a slow task or a slow sub-step. */
async function stallLine(slow: "other-task" | "fix"): Promise<string> {
  await initWasmForTests();
  const clock = { t: 0 };
  const { incumbent, trained } = creatures();
  incumbent.score = 0.75;
  trained.score = 0.25;
  const tracker = createOperationTracker(() => clock.t);
  const lines: string[] = [];
  const beat = createHeartbeatBeat({
    now: () => clock.t,
    heartbeatIntervalMS: 1_000,
    stallReportMS: 10_000,
    readGeneration: () => 0,
    readPhase: (): EventLoopWatchdogPhase => "fine-tune",
    readOperations: tracker.takeWindow,
    storeHeartbeat: () => {},
    warn: (line) => lines.push(line),
  });
  let slowed = false;
  let yields = 0;
  const restore = charge(clock, () => {
    if (slow === "fix" && !slowed) {
      slowed = true;
      clock.t += 20_000;
    }
  });
  try {
    await fineTuneImprovementCooperatively(
      {
        abandoned: () => false,
        report: (operation) => tracker.publish(operation),
        yield: () => {
          // The third yield, so a sub-step has already been reported.
          if (slow === "other-task" && ++yields === 3) {
            clock.t += 20_000;
          }
          return Promise.resolve();
        },
      },
      incumbent,
      trained,
      false,
      1,
    );
  } finally {
    restore();
  }
  beat();
  assertEquals(lines.length, 1);
  return lines[0];
}

Deno.test("fine-tune attribution: time another task spends during a yield is billed to fine-tune-yield (Issue #4316)", async () => {
  const line = await stallLine("other-task");
  assert(line.includes("longestOperation=fine-tune-yield"), line);
});

Deno.test("fine-tune attribution: a slow sub-step is still named (Issue #4316)", async () => {
  const line = await stallLine("fix");
  assert(line.includes("longestOperation=fine-tune-fix"), line);
});
