// Direct handlers keep execution telemetry off the MockWorker response channel.
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { Creature } from "@creature";
import { makeDataDir } from "@architecture/DataSet.ts";
import { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { WorkerTaskCancelledError } from "@workers/WorkerTaskCancelledError.ts";
import { Neat } from "@neat/Neat.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { initWasmForTests } from "../../../_initWasm.ts";

if (import.meta.main) {
  await initWasmForTests();
  const input = JSON.parse(
    await Deno.readTextFile(Deno.env.get("NEAT_TEST_RESPONSE")!),
  );
  const creature = Creature.fromJSON(JSON.parse(input.bestCreatureJson));
  const dir = makeDataDir([{
    input: new Float32Array([0.5]),
    output: new Float32Array([1]),
  }], 1);
  const worker = new WorkerHandler(dir, "MSE", true);
  const started = Promise.withResolvers<void>();
  const finalised = Promise.withResolvers<void>();
  const previous = getLogger();
  const logger = {
    ...previous,
    info: (...args: unknown[]) => {
      const line = args.join(" ");
      if (line.includes("[training-backend]")) started.resolve();
      if (line.includes("phase=finalised")) finalised.resolve();
    },
  };
  const neat = new Neat(1, 1, { logger }, [worker]);
  const release = async () => {
    using pipe = await Deno.open(Deno.env.get("NEAT_TEST_RELEASE")!, {
      read: true,
      write: true,
    });
    await pipe.write(new Uint8Array([1]));
  };
  try {
    await worker.waitUntilReady();
    const deadline = 4_102_444_800_000;
    const task = worker.trainTracked(creature, {
      iterations: 1,
      hardDeadlineTS: deadline,
    }, "direct-training");
    const result = task.response;
    neat.trainingTasks.set("direct-training", { worker, taskID: task.taskID });
    neat.trainingDeadlines.set("direct-training", deadline);
    await started.promise;
    assertEquals(neat.abandonStuckTrainingTasks(deadline + 1, 0), [
      "direct-training",
    ]);
    const error = await assertRejects(() => result, WorkerTaskCancelledError);
    assertStringIncludes(
      error.reason,
      "passed its per-task deadline without returning a result",
    );
    assert(!error.reason.includes("no confirmed execution state"));
    assertEquals(worker.isHealthy(), false);
    await release();
    await finalised.promise;
    console.log("DIRECT_EXECUTION_ATTRIBUTED");
  } finally {
    await release();
    worker.terminate();
    setLogger(previous);
    await Deno.remove(dir, { recursive: true });
  }
}
