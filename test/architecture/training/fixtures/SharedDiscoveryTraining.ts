import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Creature } from "@creature";
import { makeDataDir } from "@architecture/DataSet.ts";
import { Neat } from "@neat/Neat.ts";
import { WorkerHandlerBase } from "@workers/WorkerHandlerBase.ts";
import type {
  RequestData,
  ResponseData,
  WorkerHandler,
} from "@multithreading/workers/WorkerHandler.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { initWasmForTests } from "../../../_initWasm.ts";

class Handler extends WorkerHandlerBase<RequestData, ResponseData> {
  constructor(worker: Worker) {
    super(worker, Promise.resolve({ taskID: 0, duration: 0 }));
  }
  initialise(dataSetDir: string) {
    return this.send({
      initialize: {
        dataSetDir,
        costName: "MSE",
        discoveryGpuLifecycleId: 1,
        discoveryTeardownLatch: this.discoveryTeardownLatch.buffer,
      },
    }).response;
  }
  send(data: Omit<RequestData, "taskID">, label?: string) {
    const taskID = this.taskID++;
    return { taskID, response: this.makePromise({ ...data, taskID }, label) };
  }
}

async function main(): Promise<void> {
  await initWasmForTests();
  const synchronous = Deno.env.get("NEAT_TEST_SYNC_DISCOVERY") === "1";
  const native = Deno.dlopen(
    Deno.env.get("NEAT_AI_DISCOVERY_LIB_PATH")!,
    {
      fixture_on_entry: { parameters: ["function"], result: "void" },
      fixture_release: { parameters: [], result: "void" },
      fixture_freed: { parameters: [], result: "u32" },
    } as const,
  );
  const entered = Promise.withResolvers<void>();
  const callback = Deno.UnsafeCallback.threadSafe({
    parameters: [],
    result: "void",
  }, () => entered.resolve());
  callback.ref();
  native.symbols.fixture_on_entry(callback.pointer);
  const input = JSON.parse(
    await Deno.readTextFile(Deno.env.get("NEAT_TEST_RESPONSE")!),
  );
  const creature = Creature.fromJSON(JSON.parse(input.bestCreatureJson));
  const dir = makeDataDir([{
    input: new Float32Array([0.5]),
    output: new Float32Array([1]),
  }], 1);
  const worker = new Worker(
    new URL("./SharedDiscoveryWorker.ts", import.meta.url).href,
    { type: "module" },
  );
  const loaded = Promise.withResolvers<void>();
  worker.addEventListener("message", (event) => {
    if (event.data.neatAiWorkerHeartbeat?.phase === "loaded") loaded.resolve();
  });
  const handler = new Handler(worker);
  const original = getLogger();
  const finalised = Promise.withResolvers<void>();
  const warnings: string[] = [];
  const infos: string[] = [];
  const logger = {
    ...original,
    info: (...args: unknown[]) => {
      const line = args.join(" ");
      infos.push(line);
      if (line.includes("phase=finalised")) {
        assertStringIncludes(line, "timedOut=no");
        assertStringIncludes(line, "msFromDeadline=-");
        finalised.resolve();
      }
    },
    warn: (...args: unknown[]) => {
      warnings.push(args.join(" "));
    },
  };
  setLogger(logger);
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  try {
    await loaded.promise;
    assertEquals((await handler.initialise(dir)).initialize?.status, "OK");
    const { logger: _logger, rng: _rng, ...config } = createNeatConfig({});
    const discovery = handler.send({
      discover: {
        creature: creature.exportJSON(),
        config: config as ReturnType<typeof createNeatConfig>,
      },
    }, "discovery-blocker");
    const deadline = 4_102_444_800_000;
    const training = handler.send({
      train: {
        creature: creature.exportJSON(),
        options: {
          iterations: 1,
          disableRandomSamples: true,
          sparseRatio: 1,
          hardDeadlineTS: deadline,
        },
      },
    }, "training-finished");
    const neat = new Neat(1, 1, { logger }, [
      handler as unknown as WorkerHandler,
    ]);
    neat.trainingTasks.set("training-finished", {
      worker: handler as unknown as WorkerHandler,
      taskID: training.taskID,
    });
    neat.trainingDeadlines.set("training-finished", deadline);
    const result = training.response.then(
      (response) => ({ response }),
      (error) => ({ error }),
    );
    const discovered = discovery.response.catch((error) => ({ error }));
    await Promise.all([entered.promise, finalised.promise]);
    // A bound on a missing response, not a performance assertion. The parent
    // explicitly runs the production watchdog while native work is parked.
    watchdog = setTimeout(
      () => neat.abandonStuckTrainingTasks(deadline + 60_000, 0),
      2_000,
    );
    const delivered = await result;
    clearTimeout(watchdog);
    if (synchronous) {
      assert("error" in delivered);
      assertStringIncludes(
        delivered.error.reason,
        "discovery task discovery-blocker",
      );
      assertStringIncludes(
        delivered.error.reason,
        "synchronous native symbol rank_focus_neurons",
      );
      assertStringIncludes(
        delivered.error.reason,
        "finalised inside its deadline but its response was not delivered",
      );
      assert(!delivered.error.reason.includes("passed its per-task deadline"));
      assertEquals(handler.isHealthy(), false);
      assert(
        warnings.some((line) =>
          line.includes("quarantined") && line.includes("rank_focus_neurons")
        ),
      );
      assert("error" in await discovered);
      console.log("SHARED_DISCOVERY_ATTRIBUTED");
      return;
    }
    assert("response" in delivered, JSON.stringify({ delivered, warnings }));
    assertEquals(delivered.response.train?.error, input.bestMse);
    assertEquals(delivered.response.error, undefined);
    assertEquals(handler.isHealthy(), true);
    assertEquals(
      (await handler.send({
        echo: { message: "close-discovery-library", ms: 0 },
      }).response).echo?.message,
      "close requested",
    );
    handler.beginTeardown(0);
    assertEquals(
      await handler.awaitNativeIdle(0),
      false,
      "the parked probe remains registered during teardown",
    );
    native.symbols.fixture_release();
    assertEquals((await discovered as ResponseData).discover?.ID, "false");
    assertEquals(native.symbols.fixture_freed(), 1);
    for (
      const symbol of [
        "check_gpu_available_in_lifecycle",
        "free_discovery_result",
      ]
    ) {
      const lines = infos.filter((line) => line.includes(`symbol=${symbol} `));
      assertEquals(
        lines.length,
        2,
        `${symbol} reports entry and exit: ${infos.join("\n")}`,
      );
      assertStringIncludes(lines[0], "discovery=discovery-blocker");
      assertStringIncludes(lines[0], "phase=entered");
      assertStringIncludes(lines[1], "phase=exited");
      const call = lines[0].split("call=")[1].split(" ")[0];
      assertStringIncludes(lines[1], `call=${call} `);
    }
    assertEquals(await handler.awaitNativeIdle(0), true);
    const refused = await handler.send({
      discover: {
        creature: creature.exportJSON(),
        config: config as ReturnType<typeof createNeatConfig>,
      },
    }, "discovery-after-teardown").response;
    assertEquals(refused.discover?.ID, "false");
    assertEquals(
      native.symbols.fixture_freed(),
      1,
      "teardown refuses another native probe",
    );
    assertEquals(warnings.some((line) => line.includes("quarantined")), false);
    console.log("SHARED_TRAINING_DELIVERED");
  } finally {
    clearTimeout(watchdog);
    native.symbols.fixture_release();
    handler.terminate();
    callback.close();
    native.close();
    setLogger(original);
    await Deno.remove(dir, { recursive: true });
  }
}

if (import.meta.main) await main();
