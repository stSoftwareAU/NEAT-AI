import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { evolveDir } from "../../src/creature/CreatureTraining.ts";
import {
  createHeartbeatBeat,
  createOperationTracker,
  type EventLoopWatchdog,
  type EventLoopWatchdogOptions,
  type EventLoopWatchdogPhase,
} from "@neat/EventLoopWatchdog.ts";
import type { Neat } from "@neat/Neat.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import type { Logger } from "@utils/Logger.ts";
import {
  getRandomNumberGenerator,
  type RandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { buildLargeCreatureJSON } from "../fixtures/LargeCreatureFixture.ts";
import { initWasmForTests } from "../_initWasm.ts";

const START_MS = 4_000_000_000_000;
const DRAW_MS = 300;
const HEARTBEAT_INTERVAL_MS = 100;
const STALL_REPORT_MS = 500;
const HEARTBEAT_GAP_BOUND_MS = 2_000;

const QUIET_LOGGER: Logger = {
  debug(): void {},
  info(): void {},
  warn(): void {},
  error(): void {},
};

function tinyDataSet(): DataRecordInterface[] {
  return [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([0, 1]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 0]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([0]) },
  ];
}

/** Generations per run. Later ones have a previous fittest, so fine-tune has work. */
const ITERATIONS = 6;

/** Modelled grace past the run's end time, which one candidate step fits inside. */
const GRACE_MS = 2_000;

/** How far into the fake clock the capped run's end time falls. */
const END_OFFSET_MS = 5_000;

interface RunResult {
  /** Largest fake-time gap between two heartbeat ticks, including the tail. */
  maxGapMS: number;
  /** Every stall line the production heartbeat logged. */
  stalls: string[];
  /** Fake time when the last fine-tune phase ended. */
  lastFineTuneEndMS: number;
  /** Fake time at the end of the run. */
  endMS: number;
  /** The Neat's end time on the fake clock (0 if none). */
  runEndTimeMS: number;
  generation: number;
}

/**
 * Runs `evolveDir` for ITERATIONS generations on the fake clock. `capped`
 * sets a one-minute timeout whose start is placed so the run's end time falls
 * END_OFFSET_MS into the fake clock; otherwise the end time is far away.
 */
async function runEvolveDir(
  { holdThread, capped }: { holdThread: boolean; capped: boolean },
): Promise<RunResult> {
  await initWasmForTests();
  let t = START_MS;
  let phase: EventLoopWatchdogPhase = "untracked";
  let lastFineTuneEndMS = -1;
  let runEndTimeMS = 0;
  const stalls: string[] = [];

  // `evolveDir` installs its seeded RNG through `createNeatConfig`, so the
  // generator to wrap can only be read inside `onNeatReady`. Keep the one in
  // place before the run to restore afterwards.
  const before = getRandomNumberGenerator();
  const charge = () => {
    if (phase === "fine-tune") t += DRAW_MS;
  };
  const chargeAround = (
    inner: RandomNumberGenerator,
  ): RandomNumberGenerator => ({
    random: () => (charge(), inner.random()),
    randomInt: (min, max) => (charge(), inner.randomInt(min, max)),
    choice: <T>(array: readonly T[]): T => (charge(), inner.choice(array)),
    seeded: inner.seeded,
    seed: inner.seed,
  });

  const beat = createHeartbeatBeat({
    now: () => t,
    heartbeatIntervalMS: HEARTBEAT_INTERVAL_MS,
    stallReportMS: STALL_REPORT_MS,
    readGeneration: () => 0,
    readPhase: () => phase,
    readOperations: createOperationTracker(() => t).takeWindow,
    storeHeartbeat: () => {},
    warn: (line) => stalls.push(line),
  });
  let lastBeat = t;
  let maxGapMS = 0;
  let running = false;
  let handle: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    if (!running) return;
    maxGapMS = Math.max(maxGapMS, t - lastBeat);
    lastBeat = t;
    beat();
    handle = setTimeout(tick, 0);
  };
  const armWatchdog = (
    _options: EventLoopWatchdogOptions,
  ): EventLoopWatchdog => {
    if (!running) {
      running = true;
      lastBeat = t;
      handle = setTimeout(tick, 0);
    }
    return {
      disarm(): void {},
      setGeneration(): void {},
      setPhase(next: EventLoopWatchdogPhase): void {
        if (phase === "fine-tune" && next !== "fine-tune") {
          lastFineTuneEndMS = t;
        }
        phase = next;
      },
    };
  };

  const dataSetDir = makeDataDir(tinyDataSet(), 2000);
  const creatureStore = await Deno.makeTempDir({ prefix: "neat-4231-" });
  const options: NeatOptions = {
    populationSize: 8,
    iterations: ITERATIONS,
    timeoutMinutes: capped ? 1 : 30,
    threads: 1,
    creatureStore,
    logger: QUIET_LOGGER,
    seed: 4231,
    trainPerGen: 0,
    discoverySampleRate: 0,
  };
  const seed = Creature.fromJSON(buildLargeCreatureJSON({
    inputs: 2,
    outputs: 1,
    hidden: 60,
    synapses: 500,
    seed: 4231,
  }));
  // A one-minute timeout started 55 s before the fake clock does ends
  // END_OFFSET_MS after it.
  const startTimeMS = capped ? START_MS - 55_000 : START_MS;
  let generation = -1;
  try {
    const result = await evolveDir(seed, dataSetDir, options, {
      startTimeMS,
      now: () => t,
      armWatchdog,
      onNeatReady: (neat: Neat) => {
        runEndTimeMS = neat.endTimeTS;
        setRandomNumberGenerator(chargeAround(getRandomNumberGenerator()));
        if (holdThread) {
          const original = neat.evolutionWork.bind(neat);
          neat.evolutionWork = (source, epoch) => ({
            ...original(source, epoch),
            yield: () => Promise.resolve(),
          });
        }
      },
    });
    generation = result.generation;
    // One more task turn, so a tick queued behind the last step fires.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  } finally {
    running = false;
    if (handle !== undefined) clearTimeout(handle);
    setRandomNumberGenerator(before);
    await Deno.remove(dataSetDir, { recursive: true });
    await Deno.remove(creatureStore, { recursive: true });
  }
  maxGapMS = Math.max(maxGapMS, t - lastBeat);
  return {
    maxGapMS,
    stalls,
    lastFineTuneEndMS,
    endMS: t,
    runEndTimeMS,
    generation,
  };
}

Deno.test({
  name:
    "evolveDir: fine-tune never gaps the heartbeat by more than the bound while each candidate step's work is slow",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const held = await runEvolveDir({ holdThread: true, capped: false });
    assert(
      held.maxGapMS > HEARTBEAT_GAP_BOUND_MS,
      `a run that holds the thread gapped only ${held.maxGapMS}ms, so it must breach the ${HEARTBEAT_GAP_BOUND_MS}ms bound; otherwise the modelled cost is too small for the bound to mean anything`,
    );

    const run = await runEvolveDir({ holdThread: false, capped: false });
    assert(
      run.maxGapMS <= HEARTBEAT_GAP_BOUND_MS,
      `the heartbeat gapped ${run.maxGapMS}ms, over the ${HEARTBEAT_GAP_BOUND_MS}ms bound`,
    );
    assertEquals(
      run.generation,
      ITERATIONS,
      "the run must still complete every generation",
    );
  },
});

Deno.test({
  name:
    "evolveDir: fine-tune ends within the run's end time plus grace, and every stall line names fine-tune",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const held = await runEvolveDir({ holdThread: true, capped: false });
    assert(
      held.endMS > START_MS + END_OFFSET_MS + GRACE_MS,
      `the uncapped run must outlast the end time plus grace, modelled ${
        held.endMS - START_MS
      }ms`,
    );

    const run = await runEvolveDir({ holdThread: false, capped: true });

    // The injected clock reached the Neat: its end time is on the fake clock.
    assertEquals(run.runEndTimeMS, START_MS + END_OFFSET_MS);

    // (b) Fine-tune stops within the end time plus grace.
    assert(
      run.lastFineTuneEndMS >= run.runEndTimeMS,
      `fine-tune stopped at ${
        run.lastFineTuneEndMS - START_MS
      }ms, before the end time`,
    );
    assert(
      run.lastFineTuneEndMS <= run.runEndTimeMS + GRACE_MS,
      `fine-tune ended ${
        run.lastFineTuneEndMS - run.runEndTimeMS
      }ms past the end time, over the ${GRACE_MS}ms grace`,
    );
    assert(run.generation >= 1, "the run must complete a generation");

    // (a) The heartbeat never gaps by more than the bound.
    assert(
      run.maxGapMS <= HEARTBEAT_GAP_BOUND_MS,
      `the heartbeat gapped ${run.maxGapMS}ms, over the ${HEARTBEAT_GAP_BOUND_MS}ms bound`,
    );

    // (c) Every stall line names fine-tune.
    assert(
      run.stalls.length > 0,
      "a step slower than the stall threshold must be reported",
    );
    for (const line of run.stalls) {
      assert(
        /phase (at last heartbeat|now): fine-tune\b/.test(line),
        `a stall line does not name fine-tune: ${line}`,
      );
    }
  },
});
