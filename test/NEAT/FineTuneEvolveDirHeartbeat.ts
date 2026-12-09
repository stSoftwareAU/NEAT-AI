import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { evolveDir } from "../../src/creature/CreatureTraining.ts";
import {
  armEventLoopWatchdog,
  type EventLoopWatchdog,
  type EventLoopWatchdogOptions,
} from "@neat/EventLoopWatchdog.ts";
import { computeHardDeadlineTS } from "@neat/HardDeadline.ts";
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
import { initWasmForTests } from "../_initWasm.ts";

/**
 * Issue #4231, run level: an `evolveDir` run whose fine-tune is deliberately
 * slow must keep the main-loop heartbeat ticking, end within
 * `timeoutMinutes + grace`, and name `fine-tune` in any stall line.
 *
 * Every random draw the fine-tune work makes blocks the main thread for
 * {@link SLOW_DRAW_MS}. The block is `Atomics.wait` on a cell nobody notifies:
 * a synchronous sleep, like the issue's busy-wait, that reads no clock and
 * burns no CPU. Draws are recognised by `FineTunePopulation.ts` on the call
 * stack, not by the phase the run reports, so the stall-line assertion is not
 * fed by the same signal it checks.
 *
 * The test reads no clock. The heartbeat and its stall lines are the
 * production ones: `deps.armWatchdog` arms the real `armEventLoopWatchdog`,
 * only with a shorter interval and stall threshold. The run's bound is a
 * `setTimeout` armed for `timeoutMinutes + grace`.
 *
 * Uncapped, one generation of this fine-tune holds the thread for minutes, so
 * a fine-tune that does not yield breaches the heartbeat bound, and one that
 * ignores the run's end time runs past the hard cap.
 */

/** Smallest `timeoutMinutes` the config accepts; it must be an integer. */
const TIMEOUT_MINUTES = 1;

/** How long each random draw inside fine-tune blocks the main thread. */
const SLOW_DRAW_MS = 1_500;

/**
 * The largest main-loop heartbeat gap the run may show. A step can make more
 * than one draw (`make` picks a partner with two), so the bound allows three
 * slow draws between task turns: far below the minutes an uncapped generation
 * of this fine-tune holds the thread.
 */
const HEARTBEAT_GAP_BOUND_MS = 5_000;

/** The production heartbeat's interval for this run (default 1 s). */
const HEARTBEAT_INTERVAL_MS = 100;

/**
 * Lateness at which the production heartbeat logs a stall line: a gap of at
 * least 1.4 s. Below one slow draw, so every slow draw is reported and the
 * stall-line assertion is never vacuous; well above the tiny fixture's other
 * main-thread work.
 */
const STALL_REPORT_MS = 1_300;

const sleepCell = new Int32Array(new SharedArrayBuffer(4));

/** Block the thread for `ms`. Nothing ever notifies the cell, so it times out. */
function blockThread(ms: number): void {
  Atomics.wait(sleepCell, 0, 0, ms);
}

/**
 * True when the current call stack is inside the fine-tune population. The
 * tuning draws sit about ten frames below `FindTunePopulation.make`, V8's
 * default trace depth, so the limit is raised while the trace is taken.
 */
function calledFromFineTune(): boolean {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 100;
  try {
    return (new Error().stack ?? "").includes("FineTunePopulation.ts");
  } finally {
    Error.stackTraceLimit = limit;
  }
}

/** Wrap `inner` so every draw made from fine-tune blocks for SLOW_DRAW_MS. */
function slowFineTuneRandom(
  inner: RandomNumberGenerator,
  onSlowDraw: () => void,
): RandomNumberGenerator {
  const slow = <R>(draw: () => R): R => {
    if (calledFromFineTune()) {
      onSlowDraw();
      blockThread(SLOW_DRAW_MS);
    }
    return draw();
  };
  return {
    random: () => slow(() => inner.random()),
    randomInt: (min, max) => slow(() => inner.randomInt(min, max)),
    choice: <T>(array: readonly T[]): T => slow(() => inner.choice(array)),
    seeded: inner.seeded,
    seed: inner.seed,
  };
}

/**
 * 2-in / 1-out records where the same input carries both targets, so the error
 * never reaches `targetError` and the run lasts until its timeout.
 */
function contradictoryDataSet(): DataRecordInterface[] {
  return [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([0, 0]), output: new Float32Array([1]) },
    { input: new Float32Array([0, 1]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 0]), output: new Float32Array([1]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([0]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
  ];
}

/** The gap, in ms, a production stall line reports. */
function stalledForMS(line: string): number {
  const match = /main loop stalled for (\d+)ms/.exec(line);
  assert(match, `not a stall line: ${line}`);
  return Number(match[1]);
}

Deno.test({
  name:
    "evolveDir: a slow fine-tune keeps the heartbeat within its bound, ends within timeoutMinutes + grace, and stalls name fine-tune",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    await initWasmForTests();

    const warnings: string[] = [];
    const infos: string[] = [];
    const logger: Logger = {
      debug(): void {},
      info: (...args) => infos.push(args.map(String).join(" ")),
      warn: (...args) => warnings.push(args.map(String).join(" ")),
      error(): void {},
    };
    const armWatchdog = (
      options: EventLoopWatchdogOptions,
    ): EventLoopWatchdog =>
      armEventLoopWatchdog({
        ...options,
        heartbeatIntervalMS: HEARTBEAT_INTERVAL_MS,
        stallReportMS: STALL_REPORT_MS,
      });

    let slowDraws = 0;
    let inner: RandomNumberGenerator | undefined;
    // timeoutMinutes + the production hard-deadline grace (at least a minute).
    const boundMS = computeHardDeadlineTS(0, TIMEOUT_MINUTES)!;
    let pastBound = false;
    let boundTimer: ReturnType<typeof setTimeout> | undefined;
    let creatureStore: string | undefined;
    let dataSetDir: string | undefined;
    let outcome: "finished" | "past-bound";
    let generation = 0;
    try {
      const bound = new Promise<"past-bound">((resolve) => {
        boundTimer = setTimeout(() => {
          pastBound = true;
          resolve("past-bound");
        }, boundMS);
      });
      creatureStore = await Deno.makeTempDir({ prefix: "neat-4231-" });
      dataSetDir = makeDataDir(contradictoryDataSet(), 2000);
      const run = evolveDir(
        new Creature(2, 1, { layers: [{ count: 3 }] }),
        dataSetDir,
        {
          populationSize: 300,
          iterations: 1_000_000,
          timeoutMinutes: TIMEOUT_MINUTES,
          threads: 1,
          trainPerGen: 0,
          // A fixed, large fine-tune share, so one uncapped generation of slow
          // fine-tune would hold the thread well past the hard cap.
          fineTunePopulation: {
            minPopulationFraction: 0.4,
            basePopulationFraction: 0.4,
            maxPopulationFraction: 0.4,
          },
          creatureStore,
          logger,
        },
        {
          armWatchdog,
          // The Neat installs its RNG on construction, so wrap it after.
          onNeatReady: () => {
            inner = getRandomNumberGenerator();
            setRandomNumberGenerator(
              slowFineTuneRandom(inner, () => slowDraws++),
            );
          },
        },
      ).then((result) => {
        generation = result.generation;
        return "finished" as const;
      });
      outcome = await Promise.race([run, bound]);
    } finally {
      clearTimeout(boundTimer);
      if (inner) setRandomNumberGenerator(inner);
      for (const dir of [dataSetDir, creatureStore]) {
        // deno-lint-ignore no-await-in-loop
        if (dir) await Deno.remove(dir, { recursive: true }).catch(() => {});
      }
    }

    // (b) The run ends within timeoutMinutes + grace.
    assertEquals(
      outcome,
      "finished",
      `evolveDir did not finish within ${boundMS}ms (timeoutMinutes + grace)`,
    );
    assertEquals(
      pastBound,
      false,
      `evolveDir finished only after ${boundMS}ms (timeoutMinutes + grace)`,
    );
    assert(generation >= 1, "the run must complete a generation");

    const stalls = warnings.filter((line) =>
      line.includes("main loop stalled")
    );
    // (a) The main-loop heartbeat never gaps by more than the bound.
    const widest = Math.max(...stalls.map(stalledForMS));
    assert(
      widest <= HEARTBEAT_GAP_BOUND_MS,
      `the heartbeat gapped ${widest}ms, over the ${HEARTBEAT_GAP_BOUND_MS}ms bound`,
    );

    // (c) Any stall line names fine-tune, and the slow work does produce them.
    assert(
      stalls.length > 0,
      "every slow fine-tune draw outlasts the stall threshold, so the heartbeat must report at least one stall",
    );
    // A stall that ends as fine-tune hands over names it as the phase at the
    // last heartbeat rather than the phase now, so either position counts.
    for (const line of stalls) {
      assert(
        /phase (at last heartbeat|now): fine-tune\b/.test(line),
        `a stall line does not name fine-tune: ${line}`,
      );
    }

    // The fixture is meaningful: fine-tune was slow, and its work outlasted
    // the run's end time, so the end time is what stopped it.
    assert(slowDraws > 0, "the fixture must reach the slow fine-tune work");
    assert(
      infos.some((line) =>
        line.includes("fine-tune reached the run's end time")
      ),
      "the slow fine-tune must be stopped by the run's end time",
    );
  },
});
