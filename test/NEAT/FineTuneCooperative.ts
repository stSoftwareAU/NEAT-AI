import { assert, assertEquals } from "@std/assert";
import { addTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Neat } from "@neat/Neat.ts";
import { Genus } from "@neat/Genus.ts";
import {
  createCooperativeYield,
  type EvolutionWork,
} from "@neat/EvolutionWork.ts";
import {
  createHeartbeatBeat,
  createOperationTracker,
  type EventLoopWatchdogPhase,
} from "@neat/EventLoopWatchdog.ts";
import {
  FindTunePopulation,
  fineTuneWork,
} from "@blackbox/FineTunePopulation.ts";
import {
  __setFineTuneFinaliseExactZeroForTests,
  fineTuneImprovementCooperatively,
} from "@blackbox/FineTune.ts";
import { restoreSource } from "@blackbox/RestoreSource.ts";
import { buildLargeCreatureJSON } from "../fixtures/LargeCreatureFixture.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import {
  getRandomNumberGenerator,
  type RandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

/**
 * Regression tests for Issue #4231: the fine-tune population ran synchronously
 * on the main thread with no yield and no abandonment check, so a generation
 * could freeze the event loop for minutes. Fine-tune now yields between
 * candidates and stops admitting work once the generation is abandoned.
 *
 * The slow-fine-tune tests at the end model cost on a fake clock, because
 * AGENTS.md keeps timing APIs out of test files. Most charge a cost per
 * `work.yield` call, which shows that `make` yields but not how long it holds
 * the thread between yields. The last test charges the cost per random draw
 * inside the candidate work instead, so a synchronous stretch between yields
 * advances the fake clock. It shows that a run which holds the thread breaches
 * the heartbeat-gap bound while the cooperative run stays within it.
 *
 * Issue #4316 extends this: fine-tune yields and re-checks admission before
 * each sub-step (compaction, each tune, fix, exact-zero finalisation, memetic
 * prune, UUID hash), not only between candidates. The tests from Issue #4316 on
 * also charge `fix()`, `compactVariants()` and `finaliseExactZero` on the fake
 * clock, check that no sub-step starts once the end time has passed, and check
 * that each sub-step is reported by name, including the memetic restore.
 */

/** A scored population of four clones of a large forward-only creature. */
function scoredNeat(): Neat {
  const seed = Creature.fromJSON(buildLargeCreatureJSON({
    inputs: 8,
    outputs: 4,
    hidden: 300,
    synapses: 2000,
    seed: 4231,
  }));
  const neat = new Neat(8, 4, {
    seed: 4231,
    populationSize: 4,
    elitism: 2,
    trainPerGen: 0,
    discoverySampleRate: 0,
    creativeThinkingConnectionCount: 0,
    mutationRate: 1,
    mutationAmount: 2,
  }, []);
  neat.population = Array.from({ length: 4 }, (_, i) => {
    const creature = seed.shallowClone();
    creature.synapses[0].weight += i * 0.01;
    delete creature.uuid;
    CreatureUtil.makeUUID(creature);
    creature.score = 0.9 - i * 0.1;
    addTag(creature, "error", "0.1");
    addTag(creature, "score", String(creature.score));
    return creature;
  });
  return neat;
}

Deno.test("evolve: a heartbeat tick during fine-tune reports a stall in fine-tune", async () => {
  const neat = scoredNeat();
  let current: EventLoopWatchdogPhase = "untracked";
  let scheduled = false;
  // A fixed clock: arming reads 0, every later tick reads 20_000, so the first
  // tick is 19 s late. No timers or wall clock are read by the test itself.
  let clockReads = 0;
  const warned: string[] = [];
  const beat = createHeartbeatBeat({
    now: () => (clockReads++ === 0 ? 0 : 20_000),
    heartbeatIntervalMS: 1_000,
    stallReportMS: 10_000,
    readGeneration: () => 0,
    readPhase: () => current,
    readOperations: createOperationTracker(() => 0).takeWindow,
    storeHeartbeat: () => {},
    warn: (line) => warned.push(line),
  });
  neat.setPhaseObserver((phase) => {
    current = phase;
    if (phase === "fine-tune" && !scheduled) {
      scheduled = true;
      setTimeout(beat, 0);
    }
  });

  await neat.evolve();

  assertEquals(scheduled, true, "the fixture must reach fine-tune");
  assertEquals(
    warned.length,
    1,
    `expected exactly one stall line, got ${JSON.stringify(warned)}`,
  );
  assert(
    warned[0].includes("phase now: fine-tune"),
    `the stall must be attributed to fine-tune: ${warned[0]}`,
  );
});

Deno.test("evolve: abandonment during fine-tune stops the generation before breeding", async () => {
  const neat = scoredNeat();
  const committed = neat.population;
  const before = committed.map((creature) => creature.exportJSON());
  const phases: EventLoopWatchdogPhase[] = [];
  let abandoned = false;
  neat.setPhaseObserver((phase) => {
    phases.push(phase);
    if (phase === "fine-tune" && !abandoned) {
      abandoned = true;
      neat.abandonWedgedFirstGeneration(36 * 60_000 + 1);
    }
  });

  const result = await neat.evolve();

  const fineTuneAt = phases.indexOf("fine-tune");
  assert(fineTuneAt >= 0, "the fixture must reach fine-tune");
  const afterFineTune = phases.slice(fineTuneAt + 1);
  for (const later of ["parent-selection", "breeding", "mutation"] as const) {
    assertEquals(
      afterFineTune.includes(later),
      false,
      `${later} ran after an abandon during fine-tune (phases: ${
        phases.join(", ")
      })`,
    );
  }
  assertEquals(result.constructionAbandoned, true);
  assertEquals(neat.generationsCompleted, 0);
  assert(
    neat.population === committed,
    "abandoned generation replaced the committed population",
  );
  assertEquals(
    neat.population.map((creature) => creature.exportJSON()),
    before,
  );
});

/**
 * True for a phase mark that starts a fine-tune pairing or a retry, the
 * admissions this file counts. Issue #4316 also reports the memetic restore and
 * each sub-step, which are not pairings, so they are not counted here.
 */
function isFineTuneOperation(
  phase: EventLoopWatchdogPhase,
  operation: string | undefined,
): boolean {
  return phase === "fine-tune" && operation !== undefined &&
    /^operation=(fineTuneImprovement|retry) /.test(operation);
}

Deno.test("evolve: an abandon once a fine-tune pairing has started admits no further pairing", async () => {
  const neat = scoredNeat();
  const operations: string[] = [];
  const phases: EventLoopWatchdogPhase[] = [];
  neat.setPhaseObserver((phase, operation) => {
    phases.push(phase);
    if (!isFineTuneOperation(phase, operation)) return;
    operations.push(operation!);
    if (operations.length === 1) {
      neat.abandonWedgedFirstGeneration(36 * 60_000 + 1);
    }
  });

  const result = await neat.evolve();

  assert(
    operations.length > 0,
    `evolve must hand fine-tune its admission, which reports each pairing (phases: ${
      phases.join(", ")
    })`,
  );
  assertEquals(
    operations.length,
    1,
    `fine-tune admitted pairings after the abandon: ${
      JSON.stringify(operations)
    }`,
  );
  assertEquals(result.constructionAbandoned, true);
  assertEquals(neat.generationsCompleted, 0);
});

Deno.test("evolve: a generation past the run's end time admits no fine-tune pairing and still completes", async () => {
  const neat = scoredNeat();
  // The run's end time is in the past, so fine-tune's admission is closed for
  // the whole generation. The hard deadline is untouched, so the generation is
  // not abandoned and must still breed and complete.
  (neat as unknown as { endTimeTS: number }).endTimeTS = 1;
  const operations: string[] = [];
  const phases: EventLoopWatchdogPhase[] = [];
  neat.setPhaseObserver((phase, operation) => {
    phases.push(phase);
    if (isFineTuneOperation(phase, operation)) operations.push(operation!);
  });
  const previousLogger = getLogger();
  const infos: string[] = [];
  setLogger({
    debug: (...args) => previousLogger.debug(...args),
    info: (...args) => infos.push(args.map(String).join(" ")),
    warn: (...args) => previousLogger.warn(...args),
    error: (...args) => previousLogger.error(...args),
  });

  let result;
  try {
    result = await neat.evolve();
  } finally {
    setLogger(previousLogger);
  }

  assert(phases.includes("fine-tune"), "the fixture must reach fine-tune");
  assertEquals(
    operations,
    [],
    "fine-tune admitted a pairing after the run's end time",
  );
  const endTimeLines = infos.filter((line) =>
    line.includes("fine-tune reached the run's end time")
  );
  assertEquals(
    endTimeLines.length,
    1,
    `expected one end-time line, got ${JSON.stringify(endTimeLines)}`,
  );
  assert(
    endTimeLines[0].includes("kept 0 candidate(s)"),
    `fine-tune kept candidates past the run's end time: ${endTimeLines[0]}`,
  );
  assertEquals(result.constructionAbandoned ?? false, false);
  assert(
    phases.includes("breeding"),
    `the generation must still breed (phases: ${phases.join(", ")})`,
  );
  assertEquals(neat.generationsCompleted, 1);
});

/** Scores a creature the way the fitness pass does: field plus `score` tag. */
function score(creature: Creature, value: number): Creature {
  creature.score = value;
  addTag(creature, "score", value.toString());
  CreatureUtil.makeUUID(creature);
  return creature;
}

function makeCreature(weight: number): Creature {
  return Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      {
        type: "output" as const,
        uuid: "output-0",
        bias: 0.1,
        squash: "BIPOLAR_SIGMOID",
      },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight },
      { fromUUID: "input-1", toUUID: "output-0", weight: 0.8 },
    ],
  }, true);
}

/**
 * The genus and fittest of `FineTunePopulationZeroScore`'s `scenario(0.75, [0.25])`,
 * plus the `Neat`. A `seed` is passed to the `Neat` only when given.
 */
function tuningScenario(options: { seed?: number } = {}): {
  ftp: FindTunePopulation;
  fittest: Creature;
  genus: Genus;
  neat: Neat;
} {
  const neat = new Neat(
    2,
    1,
    {
      populationSize: 10,
      ...(options.seed !== undefined ? { seed: options.seed } : {}),
    },
    [],
  );
  const fittest = score(makeCreature(0.9), 0.75);
  neat.population = [fittest, score(makeCreature(0.1), 0.25)];
  const genus = new Genus();
  for (const creature of neat.population) {
    genus.addCreature(creature);
  }
  return { ftp: new FindTunePopulation(neat), fittest, genus, neat };
}

Deno.test("FindTunePopulation.make stops admitting candidates once its work is abandoned", async () => {
  const { ftp, fittest, genus } = tuningScenario();
  let yields = 0;
  const work: EvolutionWork = {
    abandoned: () => yields >= 3,
    yield: () => {
      yields++;
      return Promise.resolve();
    },
    report: () => {},
  };

  const stopped = await ftp.make(fittest, undefined, genus, work);

  assert(
    stopped.length <= 2,
    `an abandoned make kept ${stopped.length} candidates`,
  );
  assertEquals(yields, 3);
});

Deno.test("FindTunePopulation.make admits more than two candidates when its work is never abandoned", async () => {
  const { ftp, fittest, genus } = tuningScenario();
  let yields = 0;
  const work: EvolutionWork = {
    abandoned: () => false,
    yield: () => {
      yields++;
      return Promise.resolve();
    },
    report: () => {},
  };

  const made = await ftp.make(fittest, undefined, genus, work);

  assert(
    made.length > 2,
    `expected more than 2 candidates, got ${made.length}`,
  );
  assert(
    yields > made.length,
    `expected a yield per candidate step, got ${yields} yields for ${made.length} candidates`,
  );
});

Deno.test("fineTuneWork: abandons once the run's end time passes", () => {
  const neat = new Neat(2, 1, { timeoutMinutes: 1 }, []);
  const epoch = neat.abandonEpoch;
  assertEquals(
    fineTuneWork(neat, epoch, () => neat.endTimeTS).abandoned(),
    true,
  );
  assertEquals(
    fineTuneWork(neat, epoch, () => neat.endTimeTS - 1).abandoned(),
    false,
  );
});

Deno.test("fineTuneWork: a run without an end time is not abandoned by the clock", () => {
  const neat = new Neat(2, 1, { populationSize: 10 }, []);
  assertEquals(neat.endTimeTS, 0);
  assertEquals(
    fineTuneWork(neat, neat.abandonEpoch, () => Number.MAX_SAFE_INTEGER)
      .abandoned(),
    false,
  );
});

Deno.test("fineTuneWork: an epoch captured before an abandon is abandoned even before the end time", () => {
  const neat = new Neat(2, 1, { populationSize: 10 }, []);
  const epoch = neat.abandonEpoch;
  neat.abandonWedgedFirstGeneration(36 * 60_000 + 1);
  assertEquals(fineTuneWork(neat, epoch, () => 0).abandoned(), true);
});

/** Fake milliseconds each work.yield call is modelled as costing. */
const STEP_MS = 250;

/**
 * Runs `make` against a fake clock that advances STEP_MS at every `work.yield`
 * call, with a real `setTimeout` loop counting the task turns that run while
 * `make` is pending. The cost is charged per yield, not per unit of work done
 * between yields, so this shows that `make` yields and honours the end-time
 * admission; it cannot show how long `make` holds the thread between yields.
 */
async function runSlowFineTune(options: {
  endTimeMS?: number;
} = {}): Promise<{
  clock: number;
  yields: number;
  taskTurns: number;
  candidates: number;
}> {
  const { ftp, fittest, genus, neat } = tuningScenario({ seed: 4231 });
  let t = 0;
  if (options.endTimeMS !== undefined) {
    (neat as unknown as { endTimeTS: number }).endTimeTS = options.endTimeMS;
  }
  let taskTurns = 0;
  let running = true;
  let handle: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    if (!running) return;
    taskTurns++;
    handle = setTimeout(tick, 0);
  };
  handle = setTimeout(tick, 0);

  const sliced = createCooperativeYield(() => t);
  let yields = 0;
  const work: EvolutionWork = {
    ...fineTuneWork(neat, neat.abandonEpoch, () => t),
    yield: async () => {
      yields++;
      t += STEP_MS;
      await sliced();
    },
  };

  let made: Creature[];
  try {
    made = await ftp.make(fittest, undefined, genus, work);
  } finally {
    running = false;
    if (handle !== undefined) clearTimeout(handle);
  }
  return { clock: t, yields, taskTurns, candidates: made.length };
}

Deno.test("FindTunePopulation.make yields a task turn between candidate steps so timers run while it is pending", async () => {
  const run = await runSlowFineTune();

  assert(
    run.yields > run.candidates,
    `expected a yield per candidate step, got ${run.yields} yields for ${run.candidates} candidates`,
  );
  assert(
    run.taskTurns > 1,
    `timers ran ${run.taskTurns} time(s) while make was pending`,
  );
});

Deno.test("FindTunePopulation.make stops within one candidate step of the run's end time", async () => {
  const END = 4 * STEP_MS;
  const uncapped = await runSlowFineTune();
  assert(
    uncapped.clock > END,
    `the uncapped run must outlast the end time, modelled ${uncapped.clock}ms`,
  );

  const capped = await runSlowFineTune({ endTimeMS: END });

  assert(capped.clock >= END, `stopped early at ${capped.clock}ms`);
  assert(
    capped.clock <= END + STEP_MS,
    `ran ${capped.clock - END}ms past the end time`,
  );
  assert(
    capped.candidates < uncapped.candidates,
    `capped kept ${capped.candidates}, uncapped kept ${uncapped.candidates}`,
  );
});

/** Fake milliseconds each random draw inside the candidate work is modelled as costing. */
const DRAW_MS = 1.5;

/** Fake milliseconds each `fix()`, `compactVariants()` and `finaliseExactZero` call is modelled as costing (Issue #4316). */
const SUB_STEP_MS = 1_500;

/** Modelled heartbeat interval, and the lateness at which it reports a stall. */
const STALL_HEARTBEAT_INTERVAL_MS = 100;
const STALL_REPORT_MS = 500;

/**
 * Modelled grace past the run's end time. A fine-tune that stops admitting
 * work at the end time overruns it by at most one candidate step, which must
 * fit inside the grace.
 */
const GRACE_MS = 2_000;

/** The largest gap between two heartbeat ticks that Issue #4231 tolerates. */
const HEARTBEAT_GAP_BOUND_MS = 2_000;

/** Synapses the fittest lacks in the alignment-probe scenario (Issue #4316). */
const MISSING_SYNAPSES = 12;

/**
 * A fittest creature and a partner that differs from it in every synapse
 * weight and every hidden/output bias, so tuning has something to adjust
 * everywhere and each candidate step does real work.
 *
 * With `alignmentProbes`, the fittest also lacks MISSING_SYNAPSES synapses the
 * partner carries. Tuning copies them into each tuned candidate as zero-weight
 * alignment probes, so every accepted tuned candidate goes through
 * `finaliseExactZero` (Issue #4316). Only synapses whose source keeps another
 * outward synapse and whose target keeps another inward one are dropped.
 */
function drawChargedScenario({ alignmentProbes = false }: {
  alignmentProbes?: boolean;
} = {}): {
  ftp: FindTunePopulation;
  fittest: Creature;
  genus: Genus;
  neat: Neat;
} {
  const neat = new Neat(8, 4, {
    seed: 4231,
    populationSize: 20,
    elitism: 1,
    trainPerGen: 0,
    discoverySampleRate: 0,
  }, []);
  const json = buildLargeCreatureJSON({
    inputs: 8,
    outputs: 4,
    hidden: 60,
    synapses: 500,
    seed: 4231,
  });
  const shifted = Creature.fromJSON(json);
  shifted.synapses.forEach((synapse, i) => {
    synapse.weight += 0.05 * ((i % 7) - 3) + 0.01;
  });
  shifted.neurons.forEach((neuron, i) => {
    if (neuron.type !== "input") neuron.bias += 0.05 * ((i % 7) - 3) + 0.01;
  });
  const fittestJSON = structuredClone(json);
  if (alignmentProbes) {
    const outward = new Map<string, number>();
    const inward = new Map<string, number>();
    for (const synapse of fittestJSON.synapses) {
      outward.set(synapse.fromUUID!, (outward.get(synapse.fromUUID!) ?? 0) + 1);
      inward.set(synapse.toUUID!, (inward.get(synapse.toUUID!) ?? 0) + 1);
    }
    let dropped = 0;
    fittestJSON.synapses = fittestJSON.synapses.filter((synapse, i) => {
      if (dropped >= MISSING_SYNAPSES || i % 9 !== 4) return true;
      if (outward.get(synapse.fromUUID!)! < 2) return true;
      if (inward.get(synapse.toUUID!)! < 2) return true;
      outward.set(synapse.fromUUID!, outward.get(synapse.fromUUID!)! - 1);
      inward.set(synapse.toUUID!, inward.get(synapse.toUUID!)! - 1);
      dropped++;
      return false;
    });
    assertEquals(
      dropped,
      MISSING_SYNAPSES,
      "the alignment-probe scenario must drop every synapse it names",
    );
  }
  const fittest = Creature.fromJSON(fittestJSON);
  const population = [score(fittest, 0.75), score(shifted, 0.25)];
  for (const creature of population) {
    addTag(creature, "error", "0.1");
  }
  neat.population = population;
  const genus = new Genus();
  for (const creature of population) genus.addCreature(creature);
  return { ftp: new FindTunePopulation(neat), fittest, genus, neat };
}

/**
 * Runs `make` with the production cooperative slicer on a fake clock that
 * advances DRAW_MS at every random draw the fine-tune work makes, so the clock
 * measures work done rather than yields taken. A real `setTimeout` loop stands
 * in for the main-loop heartbeat and records the largest fake-time gap between
 * its ticks, including the tail after the last tick.
 *
 * With `holdThread` the work's `yield` resolves on a microtask only, never
 * handing the thread back for a task turn, which models the pre-fix
 * synchronous fine-tune. Otherwise it is the production cooperative yield.
 */
async function runDrawChargedFineTune(
  { holdThread = false, endTimeMS, chargeSubSteps = false }: {
    holdThread?: boolean;
    endTimeMS?: number;
    /**
     * Also charge each `fix()`, `compactVariants()` and `finaliseExactZero`
     * call, on a scenario whose tuned candidates carry alignment probes so
     * exact-zero finalisation runs (Issue #4316).
     */
    chargeSubSteps?: boolean;
  } = {},
): Promise<{
  maxGapMS: number;
  ticks: number;
  candidates: number;
  clock: number;
  stalls: string[];
  /** Every `operation=` detail the watchdog observed during `make`. */
  operations: string[];
  /** Each `fine-tune-*` sub-step label `make` reported, with its fake time. */
  labels: FineTuneLabel[];
  /** The fake clock at the moment `make` resolved. */
  resolvedAt: number;
}> {
  // The Neat's seed installs the global RNG, so wrap it only after construction.
  const { ftp, fittest, genus, neat } = drawChargedScenario({
    alignmentProbes: chargeSubSteps,
  });
  let t = 0;
  const inner = getRandomNumberGenerator();
  const charged: RandomNumberGenerator = {
    random: () => {
      t += DRAW_MS;
      return inner.random();
    },
    randomInt: (min, max) => {
      t += DRAW_MS;
      return inner.randomInt(min, max);
    },
    choice: <T>(array: readonly T[]): T => {
      t += DRAW_MS;
      return inner.choice(array);
    },
    seeded: inner.seeded,
    seed: inner.seed,
  };
  setRandomNumberGenerator(charged);
  if (endTimeMS !== undefined) {
    (neat as unknown as { endTimeTS: number }).endTimeTS = endTimeMS;
  }

  // The production heartbeat on the fake clock, reading the phase the way the
  // watchdog does: from the markers the evolve loop sets.
  let phase: EventLoopWatchdogPhase = "untracked";
  const operations: string[] = [];
  neat.setPhaseObserver((next, operation) => {
    phase = next;
    if (operation !== undefined) operations.push(operation);
  });
  neat.markPhase("fine-tune");
  const stalls: string[] = [];
  const beat = createHeartbeatBeat({
    now: () => t,
    heartbeatIntervalMS: STALL_HEARTBEAT_INTERVAL_MS,
    stallReportMS: STALL_REPORT_MS,
    readGeneration: () => 0,
    readPhase: () => phase,
    readOperations: createOperationTracker(() => 0).takeWindow,
    storeHeartbeat: () => {},
    warn: (line) => stalls.push(line),
  });

  let lastBeat = t;
  let maxGapMS = 0;
  let ticks = 0;
  let running = true;
  let handle: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    if (!running) return;
    ticks++;
    maxGapMS = Math.max(maxGapMS, t - lastBeat);
    lastBeat = t;
    beat();
    handle = setTimeout(tick, 0);
  };
  handle = setTimeout(tick, 0);

  const work: EvolutionWork = {
    ...fineTuneWork(neat, neat.abandonEpoch, () => t),
    yield: holdThread
      ? () => Promise.resolve()
      : createCooperativeYield(() => t),
  };
  const labels: FineTuneLabel[] = [];
  const reportBase = work.report;
  work.report = (operation, creature, progress) => {
    if (operation.startsWith("fine-tune-")) {
      labels.push({ label: operation, at: t });
    }
    reportBase(operation, creature, progress);
  };

  const restoreSubSteps = chargeSubSteps
    ? patchSubSteps({ advance: (ms) => (t += ms) })
    : () => {};
  if (chargeSubSteps) {
    __setFineTuneFinaliseExactZeroForTests((real) => (creature, probes) => {
      t += SUB_STEP_MS;
      real(creature, probes);
    });
  }

  let made: Creature[];
  let resolvedAt = 0;
  try {
    made = await ftp.make(fittest, undefined, genus, work);
    resolvedAt = t;
    // One more task turn, so the tick queued behind a thread-holding run fires
    // while the phase still reads fine-tune.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  } finally {
    restoreSubSteps();
    __setFineTuneFinaliseExactZeroForTests();
    neat.markPhase("untracked");
    running = false;
    if (handle !== undefined) clearTimeout(handle);
    setRandomNumberGenerator(inner);
  }
  maxGapMS = Math.max(maxGapMS, t - lastBeat);
  return {
    maxGapMS,
    ticks,
    candidates: made.length,
    clock: t,
    stalls,
    operations,
    labels,
    resolvedAt,
  };
}

/** A `fine-tune-*` sub-step label `make` reported, and the fake time it was reported (Issue #4316). */
interface FineTuneLabel {
  label: string;
  at: number;
}

/** The sub-steps that do charged work on the fake clock (Issue #4316). */
const WORK_LABELS = [
  "fine-tune-compact",
  "fine-tune-tune",
  "fine-tune-fix",
  "fine-tune-exact-zero",
];

/**
 * The longest fake time one sub-step took in a run: the gap between each label
 * and the next, or between the last label and `make` resolving.
 */
function longestSubStepMS(
  run: { labels: FineTuneLabel[]; resolvedAt: number },
): number {
  let longest = 0;
  run.labels.forEach((label, i) => {
    const next = run.labels[i + 1]?.at ?? run.resolvedAt;
    longest = Math.max(longest, next - label.at);
  });
  return longest;
}

type SubStepName = "fix" | "compactVariants";

/**
 * Patches `Creature.prototype.fix` and `Creature.prototype.compactVariants` so
 * each call advances the fake clock by SUB_STEP_MS (Issue #4316). This is the
 * cost model only; the assertions read the labels `make` reports. Returns the
 * function that restores both methods. The patch is file-local: `deno test`
 * runs each file in its own worker.
 */
function patchSubSteps(clock: { advance: (ms: number) => void }): () => void {
  type Method = (...args: unknown[]) => unknown;
  const proto = Creature.prototype as unknown as Record<SubStepName, Method>;
  const originals: Record<SubStepName, Method> = {
    fix: proto.fix,
    compactVariants: proto.compactVariants,
  };
  for (const name of ["fix", "compactVariants"] as const) {
    const original = originals[name];
    proto[name] = function (this: unknown, ...args: unknown[]): unknown {
      clock.advance(SUB_STEP_MS);
      return original.apply(this, args);
    };
  }
  return () => {
    proto.fix = originals.fix;
    proto.compactVariants = originals.compactVariants;
  };
}

Deno.test("FindTunePopulation.make keeps the heartbeat gap within one sub-step when fix(), compactVariants() and finaliseExactZero cost time (Issue #4316)", async () => {
  const held = await runDrawChargedFineTune({
    holdThread: true,
    chargeSubSteps: true,
  });
  assert(
    held.maxGapMS > HEARTBEAT_GAP_BOUND_MS,
    `holding the thread gapped only ${held.maxGapMS}ms, so it must breach the ${HEARTBEAT_GAP_BOUND_MS}ms bound`,
  );

  const run = await runDrawChargedFineTune({ chargeSubSteps: true });
  assert(
    run.labels.some((l) => l.label === "fine-tune-exact-zero"),
    `the scenario's tuned candidates must carry alignment probes, so exact-zero finalisation runs and is charged: ${
      JSON.stringify(run.labels)
    }`,
  );
  assert(
    run.maxGapMS <= HEARTBEAT_GAP_BOUND_MS,
    `the heartbeat gapped ${run.maxGapMS}ms, over the ${HEARTBEAT_GAP_BOUND_MS}ms bound (one fix(), compactVariants() or finaliseExactZero is modelled as ${SUB_STEP_MS}ms)`,
  );
  assert(
    run.candidates > 2,
    `expected more than 2 candidates, got ${run.candidates}`,
  );
  assertEquals(
    run.candidates,
    held.candidates,
    "yielding before each sub-step must not change which candidates fine-tune makes",
  );
});

Deno.test("FindTunePopulation.make starts no fine-tune sub-step once the run's end time has passed (Issue #4316)", async () => {
  const END = 4_000;
  // Positive control: uncapped, make reports a sub-step at or after the end time.
  const uncapped = await runDrawChargedFineTune({ chargeSubSteps: true });
  assert(
    uncapped.labels.some((l) => l.at >= END),
    `positive control: the uncapped run must report a sub-step at or after ${END}ms, reports were ${
      JSON.stringify(uncapped.labels)
    }`,
  );
  const subStepMS = longestSubStepMS(uncapped);

  const run = await runDrawChargedFineTune({
    chargeSubSteps: true,
    endTimeMS: END,
  });

  // (a) The run does charged work before the end time.
  assert(
    run.labels.some((l) => WORK_LABELS.includes(l.label) && l.at < END),
    `no work sub-step was reported before the ${END}ms end time: ${
      JSON.stringify(run.labels)
    }`,
  );

  // (b) Admission is checked right after each label is reported, so the first
  // label at or past the end time is the last one: nothing is reported after
  // it, and make resolves at the clock it was reported at.
  const firstLate = run.labels.findIndex((l) => l.at >= END);
  assert(
    firstLate !== -1,
    `the capped run must report a sub-step at or after ${END}ms, so the cap is tested`,
  );
  assertEquals(
    run.labels.slice(firstLate + 1),
    [],
    `sub-steps were reported after the first one at or past the ${END}ms end time`,
  );
  assertEquals(
    run.resolvedAt,
    run.labels[firstLate].at,
    `make resolved at ${run.resolvedAt}ms, not at the ${
      run.labels[firstLate].at
    }ms it stopped at`,
  );

  // (c) The last sub-step admitted before the end time ends at most one
  // sub-step past it, as the uncapped run charges sub-steps.
  assert(
    run.resolvedAt < END + subStepMS,
    `make resolved at ${run.resolvedAt}ms, ${
      run.resolvedAt - END
    }ms past the ${END}ms end time, over one sub-step of ${subStepMS}ms`,
  );
});

Deno.test("FindTunePopulation.make reports each fine-tune sub-step by name, with its creature's size (Issue #4316)", async () => {
  const run = await runDrawChargedFineTune({ chargeSubSteps: true });
  for (
    const label of [
      "fine-tune-compact",
      "fine-tune-tune",
      "fine-tune-fix",
      "fine-tune-exact-zero",
      "fine-tune-prune",
      "fine-tune-uuid",
    ]
  ) {
    const lines = run.operations.filter((op) =>
      op.startsWith(`operation=${label} `)
    );
    assert(
      lines.length > 0,
      `no operation=${label} was reported; operations were ${
        JSON.stringify([...new Set(run.operations)])
      }`,
    );
    const unsized = lines.filter((op) => !op.includes(" neurons="));
    assertEquals(
      unsized,
      [],
      `operation=${label} was reported without neurons=`,
    );
  }
});

Deno.test("FindTunePopulation.make reports fine-tune-restore before the first compaction when the fittest carries a memetic record (Issue #4316)", async () => {
  const { ftp, fittest, neat } = tuningScenario({ seed: 4231 });
  const lower = neat.population[1];
  // A candidate from a tuning pass carries the memetic record restoreSource needs.
  const [tuned] = await fineTuneImprovementCooperatively(
    undefined,
    fittest,
    lower,
    neat.config.feedbackLoop,
    4,
    false,
    neat.config.quantumStep,
  );
  assert(tuned?.memetic, "a tuning pass must yield a memetic candidate");
  const memeticFittest = score(tuned, 0.75);
  assert(
    restoreSource(memeticFittest),
    "the fixture's fittest must carry a memetic record that restoreSource accepts",
  );

  const genus = new Genus();
  genus.addCreature(memeticFittest);
  genus.addCreature(lower);
  neat.population = [memeticFittest, lower];

  const operations: string[] = [];
  neat.setPhaseObserver((_phase, operation) => {
    if (operation !== undefined) operations.push(operation);
  });
  await ftp.make(
    memeticFittest,
    undefined,
    genus,
    fineTuneWork(neat, neat.abandonEpoch),
  );

  const restoreAt = operations.findIndex((op) =>
    op.startsWith("operation=fine-tune-restore ")
  );
  const compactAt = operations.findIndex((op) =>
    op.startsWith("operation=fine-tune-compact ")
  );
  assert(
    restoreAt >= 0,
    `fine-tune-restore was not reported: ${JSON.stringify(operations)}`,
  );
  assert(
    compactAt >= 0,
    `fine-tune-compact was not reported: ${JSON.stringify(operations)}`,
  );
  assert(
    restoreAt < compactAt,
    `fine-tune-restore (operation ${restoreAt}) came after the first fine-tune-compact (operation ${compactAt})`,
  );
});

Deno.test("FindTunePopulation.make never holds the thread for more than the heartbeat bound while each candidate step's work is slow", async () => {
  const held = await runDrawChargedFineTune({ holdThread: true });
  assert(
    held.maxGapMS > HEARTBEAT_GAP_BOUND_MS,
    `holding the thread gapped only ${held.maxGapMS}ms, so it must breach the ${HEARTBEAT_GAP_BOUND_MS}ms bound; otherwise the modelled cost is too small for the bound to mean anything`,
  );

  const run = await runDrawChargedFineTune();
  assert(
    run.maxGapMS <= HEARTBEAT_GAP_BOUND_MS,
    `the heartbeat gapped ${run.maxGapMS}ms, over the ${HEARTBEAT_GAP_BOUND_MS}ms bound`,
  );
  assert(
    run.candidates > 2,
    `expected more than 2 candidates, got ${run.candidates}`,
  );
  assertEquals(
    run.candidates,
    held.candidates,
    "yielding must not change which candidates fine-tune makes",
  );
});

Deno.test("FindTunePopulation.make ends within the run's end time plus grace, and every stall line names fine-tune", async () => {
  const END = 5_000;
  const held = await runDrawChargedFineTune({ holdThread: true });
  assert(
    held.clock > END + GRACE_MS,
    `the uncapped run must outlast the end time plus grace, modelled ${held.clock}ms`,
  );
  assert(
    held.stalls.length > 0,
    "a run that holds the thread must be reported by the heartbeat",
  );

  const run = await runDrawChargedFineTune({ endTimeMS: END });

  // (b) It ends within the end time plus grace.
  assert(run.clock >= END, `stopped early at ${run.clock}ms`);
  assert(
    run.clock <= END + GRACE_MS,
    `ended ${
      run.clock - END
    }ms past the end time, over the ${GRACE_MS}ms grace`,
  );
  assert(
    run.candidates < held.candidates,
    `capped kept ${run.candidates}, uncapped kept ${held.candidates}`,
  );

  // (a) The heartbeat never gaps by more than the bound.
  assert(
    run.maxGapMS <= HEARTBEAT_GAP_BOUND_MS,
    `the heartbeat gapped ${run.maxGapMS}ms, over the ${HEARTBEAT_GAP_BOUND_MS}ms bound`,
  );

  // (c) Every stall line, in either run, names fine-tune.
  for (const line of [...held.stalls, ...run.stalls]) {
    assert(
      /phase (at last heartbeat|now): fine-tune\b/.test(line),
      `a stall line does not name fine-tune: ${line}`,
    );
  }
});
