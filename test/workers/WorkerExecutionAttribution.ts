import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { Neat } from "@neat/Neat.ts";
import type { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { WorkerHandlerBase } from "@workers/WorkerHandlerBase.ts";
import type {
  BaseRequestData,
  BaseResponseData,
  WorkerInterface,
} from "@workers/WorkerInterface.ts";
import {
  enterWorkerNativeCall,
  reportWorkerTaskPhase,
  runWorkerExecution,
} from "@workers/WorkerExecution.ts";
import { WorkerTaskCancelledError } from "@workers/WorkerTaskCancelledError.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";

type Request = BaseRequestData & { train?: boolean; discover?: boolean };
class ControlledWorker implements WorkerInterface<Request> {
  private listener?: EventListener;
  addEventListener(
    _type: string,
    listener: EventListenerOrEventListenerObject,
  ): void {
    this.listener = listener as EventListener;
  }
  postMessage(_data: Request): void {}
  emit(data: unknown): void {
    this.listener?.(new MessageEvent("message", { data }));
  }
  terminate(): void {}
  execute<T>(request: Request, body: () => T): T {
    return runWorkerExecution(request, (report) => this.emit(report), body);
  }
}
class Handler extends WorkerHandlerBase<Request, BaseResponseData> {
  constructor(worker: ControlledWorker) {
    super(worker, Promise.resolve({ taskID: 0, duration: 0 }));
  }
  send(kind: "train" | "discover", label: string) {
    const request = { taskID: this.taskID++, [kind]: true };
    return { request, response: this.makePromise(request, label) };
  }
}

function setup() {
  const previous = getLogger();
  const warnings: string[] = [];
  const worker = new ControlledWorker();
  const handler = new Handler(worker);
  const neat = new Neat(1, 1, {
    logger: {
      ...previous,
      warn: (...args) => {
        warnings.push(args.join(" "));
      },
      info: () => {},
    },
  }, [handler as unknown as WorkerHandler]);
  function training(
    phase: "queued" | "running" | "native-returned" | "finalised" | "unknown",
  ) {
    const task = handler.send("train", "training-finished");
    if (phase !== "unknown") {
      worker.execute(
        task.request,
        () =>
          reportWorkerTaskPhase(
            phase,
            phase === "finalised" ? -72_000 : undefined,
          ),
      );
    }
    neat.trainingTasks.set("training-finished", {
      worker: handler,
      taskID: task.request.taskID,
    });
    neat.trainingDeadlines.set("training-finished", 100_000);
    return task;
  }
  return {
    worker,
    handler,
    neat,
    warnings,
    training,
    cleanup: () => {
      handler.terminate();
      setLogger(previous);
    },
  };
}

Deno.test("watchdog attributes a blocked discovery symbol and preserves finalised training provenance", async () => {
  const fixture = setup();
  const { worker, handler, neat, training, warnings } = fixture;
  try {
    const discovery = handler.send("discover", "discovery-uuid");
    let leave!: () => void;
    worker.execute(discovery.request, () => {
      leave = enterWorkerNativeCall("read_discovery_records_ffi", true);
      // A later asynchronous operation exits first; it must not overwrite the blocker.
      enterWorkerNativeCall("discovery.analyseNeurons", false)();
    });
    const task = training("finalised");
    const queued = handler.send("train", "training-queued");
    worker.execute(queued.request, () => {});
    assertEquals(neat.abandonStuckTrainingTasks(100_001, 0), [
      "training-finished",
    ]);
    const error = await assertRejects(
      () => task.response,
      WorkerTaskCancelledError,
    );
    assertStringIncludes(error.reason, "discovery task discovery-uuid");
    assertStringIncludes(
      error.reason,
      "synchronous native symbol read_discovery_records_ffi",
    );
    assertStringIncludes(
      error.reason,
      "finalised inside its deadline but its response was not delivered",
    );
    assert(!error.reason.includes("passed its per-task deadline"));
    const collateral = await assertRejects(
      () => queued.response,
      WorkerTaskCancelledError,
    );
    assertStringIncludes(collateral.reason, "training-queued was queued");
    const discoveryError = await assertRejects(
      () => discovery.response,
      WorkerTaskCancelledError,
    );
    assertStringIncludes(discoveryError.reason, "discovery-uuid was running");
    assertEquals(handler.isHealthy(), false);
    assert(
      warnings.some((line) =>
        line.includes("quarantined") &&
        line.includes("read_discovery_records_ffi")
      ),
    );
    leave(); // A late exit must not revive cancelled state.
    assertEquals(
      handler.trainingTimeoutReason(task.request.taskID, "settled"),
      "settled",
    );
  } finally {
    fixture.cleanup();
  }
});

for (
  const phase of [
    "running",
    "queued",
    "native-returned",
    "finalised",
    "unknown",
  ] as const
) {
  Deno.test(`watchdog describes ${phase} training without inventing a discovery blocker`, async () => {
    const fixture = setup();
    try {
      const task = fixture.training(phase);
      assertEquals(fixture.neat.abandonStuckTrainingTasks(100_001, 0), [
        "training-finished",
      ]);
      const error = await assertRejects(
        () => task.response,
        WorkerTaskCancelledError,
      );
      const expected = {
        unknown:
          "has no confirmed execution state; its response deadline passed without delivery",
        running: "passed its per-task deadline without returning a result",
        queued: "was queued and had not started",
        "native-returned":
          "returned from native training but finalisation or delivery is incomplete",
        finalised:
          "finalised inside its deadline but its response was not delivered",
      }[phase];
      assertStringIncludes(error.reason, expected);
      assert(!error.reason.includes("discovery task"));
    } finally {
      fixture.cleanup();
    }
  });
}

Deno.test("completed discovery and late execution reports cannot blame a later training overrun", async () => {
  const fixture = setup();
  try {
    const discovery = fixture.handler.send("discover", "old-discovery");
    let leave!: () => void;
    fixture.worker.execute(discovery.request, () => {
      leave = enterWorkerNativeCall("merge_discovery_parquet", true);
    });
    fixture.worker.emit({ taskID: discovery.request.taskID, duration: 0 });
    assertEquals(await discovery.response, {
      taskID: discovery.request.taskID,
      duration: 0,
    });
    // A stale entry as well as a stale exit is ignored once the request settled.
    fixture.worker.execute(discovery.request, () => {
      enterWorkerNativeCall("check_gpu_available", true);
    });
    leave();
    const task = fixture.training("running");
    fixture.neat.abandonStuckTrainingTasks(100_001, 0);
    const error = await assertRejects(
      () => task.response,
      WorkerTaskCancelledError,
    );
    assertStringIncludes(error.reason, "passed its per-task deadline");
    assert(!error.reason.includes("old-discovery"));
    fixture.worker.emit({ taskID: task.request.taskID, duration: 1 });
    assertEquals(fixture.handler.couldNotBeStopped(), false);
  } finally {
    fixture.cleanup();
  }
});

Deno.test("overlapping asynchronous discovery contexts keep each request and symbol distinct", async () => {
  const fixture = setup();
  try {
    const first = fixture.handler.send("discover", "first-discovery");
    const second = fixture.handler.send("discover", "second-discovery");
    const gate = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const calls = fixture.worker.execute(first.request, async () => {
      const leave = enterWorkerNativeCall("discovery.analyseNeurons", false);
      ready.resolve();
      await gate.promise;
      leave();
      // After the await this call must still belong to first-discovery.
      return enterWorkerNativeCall("merge_discovery_parquet", true);
    });
    await ready.promise;
    fixture.worker.execute(
      second.request,
      () => enterWorkerNativeCall("read_discovery_records_ffi", true)(),
    );
    gate.resolve();
    const leave = await calls;
    const task = fixture.training("finalised");
    fixture.neat.abandonStuckTrainingTasks(100_001, 0);
    const error = await assertRejects(
      () => task.response,
      WorkerTaskCancelledError,
    );
    assertStringIncludes(error.reason, "first-discovery");
    assertStringIncludes(error.reason, "merge_discovery_parquet");
    assert(!error.reason.includes("second-discovery"));
    assert(!error.reason.includes("read_discovery_records_ffi"));
    leave();
    await assertRejects(() => first.response, WorkerTaskCancelledError);
    await assertRejects(() => second.response, WorkerTaskCancelledError);
  } finally {
    fixture.cleanup();
  }
});

Deno.test("cancelled unanswered discovery still names its blocking symbol in the training timeout", async () => {
  const fixture = setup();
  const { worker, handler, neat, training, warnings } = fixture;
  try {
    const discovery = handler.send("discover", "cancelled-discovery");
    let leave!: () => void;
    worker.execute(discovery.request, () => {
      leave = enterWorkerNativeCall("free_discovery_result", true);
    });
    const task = training("finalised");
    assert(
      handler.cancelTask(discovery.request.taskID, "shed at the run deadline"),
    );
    await assertRejects(() => discovery.response, WorkerTaskCancelledError);
    // The native call has not exited, so the placement reservation remains.
    assert(handler.hasDiscoveryInFlight());

    neat.abandonStuckTrainingTasks(100_001, 0);
    const error = await assertRejects(
      () => task.response,
      WorkerTaskCancelledError,
    );
    assertStringIncludes(error.reason, "cancelled-discovery");
    assertStringIncludes(
      error.reason,
      "synchronous native symbol free_discovery_result",
    );
    assertStringIncludes(
      error.reason,
      "finalised inside its deadline but its response was not delivered",
    );
    assert(
      warnings.some((line) =>
        line.includes("quarantined") &&
        line.includes("free_discovery_result")
      ),
    );
    leave();
  } finally {
    fixture.cleanup();
  }
});

for (const completion of ["exit", "response"] as const) {
  Deno.test(`cancelled discovery stops blaming training once its ${completion === "exit" ? "native call exits" : "response arrives"}`, async () => {
    const fixture = setup();
    try {
      const discovery = fixture.handler.send("discover", "cancelled-discovery");
      let leave!: () => void;
      fixture.worker.execute(discovery.request, () => {
        leave = enterWorkerNativeCall("free_discovery_result", true);
      });
      fixture.handler.cancelTask(discovery.request.taskID, "shed");
      await assertRejects(() => discovery.response, WorkerTaskCancelledError);
      // A late native entry from the cancelled request is retained too.
      fixture.worker.execute(discovery.request, () => {
        enterWorkerNativeCall("merge_discovery_parquet", true);
      });
      if (completion === "exit") {
        leave();
      } else {
        fixture.worker.emit({
          taskID: discovery.request.taskID,
          duration: 0,
        });
        assertEquals(fixture.handler.hasDiscoveryInFlight(), false);
      }
      const task = fixture.training("finalised");
      fixture.neat.abandonStuckTrainingTasks(100_001, 0);
      const error = await assertRejects(
        () => task.response,
        WorkerTaskCancelledError,
      );
      assert(!error.reason.includes("free_discovery_result"));
      assertEquals(
        error.reason.includes("merge_discovery_parquet"),
        completion === "exit",
      );
    } finally {
      fixture.cleanup();
    }
  });
}
