/**
 * A training task in a real worker: `WorkerHandler`, `deno/worker.ts`,
 * `WorkerProcessor` and the Rust trainer.
 */
import {
  assert,
  assertEquals,
  assertMatch,
  assertNotEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { join } from "@std/path";
import { Creature } from "@creature";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { WorkerTaskCancelledError } from "@workers/WorkerTaskCancelledError.ts";
import { Neat } from "@neat/Neat.ts";
import { getLogger, type Logger, setLogger } from "@utils/Logger.ts";
import { distantCreature, distantData, ENDLESS } from "../_endlessTraining.ts";
import { initWasmForTests } from "../_initWasm.ts";

/** 2100-01-01T00:00:00Z: a deadline that no run here reaches. */
const FAR = 4_102_444_800_000;

interface Told {
  logger: Logger;
  /** The `[training-…]` lines that reached this thread, less the task's ID. */
  lines: string[];
  /** Resolves once a line holds `text`. */
  hears(text: string): Promise<void>;
}

async function withWorker(
  direct: boolean,
  body: (worker: WorkerHandler, dir: string, told: Told) => Promise<void>,
): Promise<void> {
  await initWasmForTests();
  const dir = distantData();
  const previous = getLogger();
  const lines: string[] = [];
  const waiting: { text: string; heard: () => void }[] = [];
  const logger = {
    ...previous,
    info: (...args: unknown[]) => {
      const line = args.join(" ");
      if (!line.startsWith("[training-")) return;
      lines.push(line.replace(/ task=\S+/, ""));
      for (const { text, heard } of waiting) if (line.includes(text)) heard();
    },
  };
  setLogger(logger);
  const worker = new WorkerHandler(dir, "MSE", direct);
  try {
    await worker.waitUntilReady();
    await body(worker, dir, {
      logger,
      lines,
      hears: (text) =>
        new Promise((heard) => {
          waiting.push({ text, heard });
          if (lines.some((line) => line.includes(text))) heard();
        }),
    });
  } finally {
    worker.terminate();
    setLogger(previous);
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("a worker trains a creature, and its lines reach the parent's logger (Issue #4146)", () =>
  withWorker(false, async (worker, _dir, { lines }) => {
    const response = await worker.train(distantCreature(), {
      ...ENDLESS,
      iterations: 5,
      hardDeadlineTS: FAR,
    });

    assertEquals(response.error, undefined);
    assert(response.train);
    assertEquals(response.train.timedOut, false);
    assertEquals(response.train.bestMeasure, "full");
    assert(response.train.error < 99_999 ** 2, "the error went down");
    const trained = Creature.fromJSON(response.train.creature).exportJSON();
    assertNotEquals(trained.neurons, distantCreature().exportJSON().neurons);
    assertEquals(
      lines.map((line) => line.replace(/-\d+$/, "-N")),
      [
        "[training-backend] backend=ffi deadlineSent=yes",
        "[training-phase] phase=native-returned timedOut=no msFromDeadline=-N",
        "[training-phase] phase=finalised timedOut=no msFromDeadline=-N",
      ],
    );
  }));

Deno.test("a worker answers a failed run with its reason", () =>
  withWorker(false, async (worker, dir) => {
    // Half a record.
    await Deno.writeFile(join(dir, "cut.bin"), new Uint8Array(4));
    const response = await worker.train(distantCreature(), {
      ...ENDLESS,
      iterations: 5,
    });

    assert(response.error);
    assertStringIncludes(response.error.message, "cut.bin");
    assertEquals(response.train, undefined);
  }));

Deno.test("a worker runs two training tasks one after the other (Issue #4126)", () =>
  withWorker(false, async (worker, _dir, { lines }) => {
    const now = Date.now();
    const responses = await Promise.all(
      // Both would still be running at 1,500 ms if they ran side by side.
      [now + 1500, now + 2500].map((hardDeadlineTS) =>
        worker.train(distantCreature(), { ...ENDLESS, hardDeadlineTS })
      ),
    );

    for (const { error, train } of responses) {
      assertEquals(error, undefined);
      assertEquals(train?.timedOut, true);
    }
    assertEquals(
      lines.map((line) => line.match(/backend=ffi|phase=\S+/)?.[0]),
      [
        "backend=ffi",
        "phase=native-returned",
        "phase=finalised",
        "backend=ffi",
        "phase=native-returned",
        "phase=finalised",
      ],
    );
  }));

Deno.test("a direct worker's overdue run is reported as running", () =>
  withWorker(true, async (worker, _dir, { logger, hears }) => {
    const neat = new Neat(1, 1, { logger }, [worker]);
    const hardDeadlineTS = Date.now() + 1500;
    const { response, taskID } = worker.trainTracked(
      distantCreature(),
      { ...ENDLESS, hardDeadlineTS },
      "overdue",
    );
    neat.trainingTasks.set("overdue", { worker, taskID });
    neat.trainingDeadlines.set("overdue", hardDeadlineTS);
    const refused = assertRejects(() => response, WorkerTaskCancelledError);
    await hears("[training-backend]");

    // The run goes on, since its own deadline is still to come.
    assertEquals(neat.abandonStuckTrainingTasks(hardDeadlineTS + 1, 0), [
      "overdue",
    ]);
    const { reason } = await refused;
    assertMatch(
      reason,
      /passed its per-task deadline without returning a result/,
    );
    assertEquals(reason.includes("no confirmed execution state"), false);
    assertEquals(worker.isHealthy(), false);
    await hears("phase=finalised");
  }));
