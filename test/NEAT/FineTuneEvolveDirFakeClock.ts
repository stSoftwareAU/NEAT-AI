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
import { buildLargeCreatureJSON } from "../fixtures/LargeCreatureFixture.ts";
import { initWasmForTests } from "../_initWasm.ts";

const START_MS = 4_000_000_000_000;
/** What each pairing is modelled as costing. */
const PAIRING_MS = 1_500;
const HEARTBEAT_INTERVAL_MS = 100;
const STALL_REPORT_MS = 500;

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

/** How far into the fake clock the capped run's end time falls. */
const END_OFFSET_MS = 5_000;

interface RunResult {
  /** Largest fake-time gap between two heartbeat ticks, including the tail. */
  maxGapMS: number;
  /** Every stall line the production heartbeat logged. */
  stalls: string[];
  /** Fake time when the last fine-tune phase ended. */
  lastFineTuneEndMS: number;
  /** How many creatures the fittest was tuned beside. */
  pairings: number;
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
  { capped }: { capped: boolean },
): Promise<RunResult> {
  await initWasmForTests();
  let t = START_MS;
  let phase: EventLoopWatchdogPhase = "untracked";
  let lastFineTuneEndMS = -1;
  let pairings = 0;
  let runEndTimeMS = 0;
  const stalls: string[] = [];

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
      setPhase(next: EventLoopWatchdogPhase, operation?: string): void {
        if (phase === "fine-tune" && next !== "fine-tune") {
          lastFineTuneEndMS = t;
        }
        phase = next;
        if (operation?.match(/^operation=(fineTuneImprovement|retry) /)) {
          pairings++;
          t += PAIRING_MS;
        }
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
      },
    });
    generation = result.generation;
    // One more task turn, so a tick queued behind the last step fires.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  } finally {
    running = false;
    if (handle !== undefined) clearTimeout(handle);
    await Deno.remove(dataSetDir, { recursive: true });
    await Deno.remove(creatureStore, { recursive: true });
  }
  maxGapMS = Math.max(maxGapMS, t - lastBeat);
  return {
    maxGapMS,
    stalls,
    lastFineTuneEndMS,
    pairings,
    runEndTimeMS,
    generation,
  };
}

Deno.test({
  name:
    "evolveDir: fine-tune starts no pairing after the run's end time, and the heartbeat beats between any two",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const whole = await runEvolveDir({ capped: false });
    assertEquals(whole.generation, ITERATIONS);
    assert(
      whole.pairings * PAIRING_MS > END_OFFSET_MS + PAIRING_MS,
      `only ${whole.pairings} pairings, so the end time would come too late`,
    );
    assert(whole.maxGapMS <= PAIRING_MS, `a gap of ${whole.maxGapMS}ms`);

    const run = await runEvolveDir({ capped: true });

    // The injected clock reached the Neat: its end time is on the fake clock.
    assertEquals(run.runEndTimeMS, START_MS + END_OFFSET_MS);
    const over = run.lastFineTuneEndMS - run.runEndTimeMS;
    assert(over >= 0, `fine-tune ended ${-over}ms before the end time`);
    assert(over <= PAIRING_MS, `fine-tune ended ${over}ms past the end time`);
    assert(run.generation >= 1, "the run must complete a generation");
    assert(run.maxGapMS <= PAIRING_MS, `a gap of ${run.maxGapMS}ms`);

    assert(run.stalls.length > 0, "a slow pairing must be reported");
    for (const line of run.stalls) {
      assert(
        /phase (at last heartbeat|now): fine-tune\b/.test(line),
        `a stall line does not name fine-tune: ${line}`,
      );
    }
  },
});
