import { assertEquals, assertRejects } from "@std/assert";
import { Creature } from "@creature";
import { Neat } from "@neat/Neat.ts";
import { WorkerPool } from "@multithreading/WorkerPool.ts";
import type {
  ResponseData,
  WorkerHandler,
} from "@multithreading/workers/WorkerHandler.ts";
import { WorkerHandlerBase } from "@workers/WorkerHandlerBase.ts";
import type {
  BaseRequestData,
  WorkerInterface,
} from "@workers/WorkerInterface.ts";
import { WorkerTaskCancelledError } from "@workers/WorkerTaskCancelledError.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";

type Request = BaseRequestData & { train?: boolean; discover?: boolean };

class ControlledWorker implements WorkerInterface<Request> {
  private listener?: EventListener;
  readonly messages: Request[] = [];
  addEventListener(
    _type: string,
    listener: EventListenerOrEventListenerObject,
  ): void {
    this.listener = listener as EventListener;
  }
  postMessage(data: Request): void {
    this.messages.push(data);
  }
  respond(taskID: number): void {
    this.listener?.(
      new MessageEvent("message", {
        data: { taskID, duration: 0 },
      }),
    );
  }
  terminate(): void {}
}

class Handler extends WorkerHandlerBase<Request, ResponseData> {
  readonly dispatched: Creature[] = [];
  constructor(
    readonly controlled = new ControlledWorker(),
    ready = Promise.resolve({ taskID: 0, duration: 0 }),
  ) {
    super(controlled, ready);
  }
  send(kind: "train" | "discover", deferred = false) {
    const request = { taskID: this.taskID++, [kind]: true };
    const response = deferred
      ? this.makePromiseDeferred(request)
      : this.makePromise(request);
    return { taskID: request.taskID, response };
  }
  trainTracked(creature: Creature) {
    this.dispatched.push(creature);
    return this.send("train");
  }
}

function pool(handlers: Handler[]) {
  return new WorkerPool(handlers as unknown as WorkerHandler[]);
}

Deno.test("training avoids discovery before its first worker execution report", () => {
  const discoveryWorker = new Handler();
  const trainingWorker = new Handler();
  const original = getLogger();
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  try {
    const neat = new Neat(1, 1, { logger }, [
      discoveryWorker,
      trainingWorker,
    ] as unknown as WorkerHandler[]);
    discoveryWorker.send("discover");
    // The discovery worker has a smaller queue. Ordinary least-load selection
    // would put the new training there even before discovery can report entry.
    trainingWorker.send("train");
    trainingWorker.send("train");
    const creature = new Creature(1, 1);
    neat.scheduleTraining(creature, 5);
    assertEquals(discoveryWorker.dispatched, []);
    assertEquals(trainingWorker.dispatched, [creature]);
  } finally {
    discoveryWorker.terminate();
    trainingWorker.terminate();
    setLogger(original);
  }
});

Deno.test("training waits when every worker in a multiple-worker pool has discovery in flight", () => {
  const first = new Handler();
  const second = new Handler();
  try {
    first.send("discover");
    second.send("discover");
    assertEquals(pool([first, second]).selectWorker("train"), undefined);
  } finally {
    first.terminate();
    second.terminate();
  }
});

Deno.test("deferred training remains eligible after a discovery response frees a worker", async () => {
  const first = new Handler();
  const second = new Handler();
  const original = getLogger();
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  try {
    const neat = new Neat(1, 1, { logger }, [
      first,
      second,
    ] as unknown as WorkerHandler[]);
    const discovery = first.send("discover");
    second.send("discover");
    const creature = new Creature(1, 1);
    neat.scheduleTraining(creature, 5);
    assertEquals(neat.trainingInProgress.size, 0);
    first.controlled.respond(discovery.taskID);
    await discovery.response;
    neat.scheduleTraining(creature, 5);
    assertEquals(first.dispatched, [creature]);
    assertEquals(second.dispatched, []);
    assertEquals(neat.trainingInProgress.size, 1);
  } finally {
    first.terminate();
    second.terminate();
    setLogger(original);
  }
});

Deno.test("a single healthy worker can still share discovery and training", () => {
  const only = new Handler();
  const quarantined = new Handler();
  try {
    only.send("discover");
    quarantined.quarantine("fixture unavailable");
    assertEquals(
      pool([only, quarantined]).selectWorker("train"),
      only as unknown as WorkerHandler,
    );
  } finally {
    only.terminate();
    quarantined.terminate();
  }
});

for (const allowPoolBorrowing of [false, true]) {
  Deno.test(`partitioned training ${allowPoolBorrowing ? "borrows an idle fast worker" : "waits"} while the heavy worker has discovery`, () => {
    const fast = new Handler();
    const heavy = new Handler();
    const original = getLogger();
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    try {
      const neat = new Neat(1, 1, { logger, allowPoolBorrowing }, [
        fast,
        heavy,
      ] as unknown as WorkerHandler[], [fast] as unknown as WorkerHandler[]);
      heavy.send("discover");
      const creature = new Creature(1, 1);
      neat.scheduleTraining(creature, 5);
      assertEquals(heavy.dispatched, []);
      assertEquals(fast.dispatched, allowPoolBorrowing ? [creature] : []);
    } finally {
      fast.terminate();
      heavy.terminate();
      setLogger(original);
    }
  });
}

Deno.test("training defers beside discovery when the healthy fast alternative is busy", () => {
  const fast = new Handler();
  const heavy = new Handler();
  const original = getLogger();
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  try {
    const neat = new Neat(1, 1, { logger, allowPoolBorrowing: true }, [
      fast,
      heavy,
    ] as unknown as WorkerHandler[], [fast] as unknown as WorkerHandler[]);
    fast.send("train");
    heavy.send("discover");
    neat.scheduleTraining(new Creature(1, 1), 5);
    assertEquals(heavy.dispatched, []);
    assertEquals(fast.dispatched, []);
  } finally {
    fast.terminate();
    heavy.terminate();
    setLogger(original);
  }
});

Deno.test("training does not borrow an idle fast worker with an unanswered cancelled discovery", async () => {
  const fast = new Handler();
  const heavy = new Handler();
  const original = getLogger();
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  try {
    const neat = new Neat(1, 1, { logger, allowPoolBorrowing: true }, [
      fast,
      heavy,
    ] as unknown as WorkerHandler[], [fast] as unknown as WorkerHandler[]);
    const discovery = fast.send("discover");
    fast.cancelTask(discovery.taskID, "fixture cancellation");
    await assertRejects(() => discovery.response, WorkerTaskCancelledError);
    heavy.send("discover");
    const creature = new Creature(1, 1);
    neat.scheduleTraining(creature, 5);
    assertEquals(fast.dispatched, []);
    assertEquals(heavy.dispatched, []);
    fast.controlled.respond(discovery.taskID);
    neat.scheduleTraining(creature, 5);
    assertEquals(fast.dispatched, [creature]);
  } finally {
    fast.terminate();
    heavy.terminate();
    setLogger(original);
  }
});

Deno.test("a deferred discovery reserves its worker until its response arrives", async () => {
  const ready = Promise.withResolvers<ResponseData>();
  const discoveryWorker = new Handler(new ControlledWorker(), ready.promise);
  const busyWorker = new Handler();
  try {
    const discovery = discoveryWorker.send("discover", true);
    busyWorker.send("train");
    busyWorker.send("train");
    const workers = pool([discoveryWorker, busyWorker]);
    assertEquals(
      workers.selectWorker("train"),
      busyWorker as unknown as WorkerHandler,
    );
    ready.resolve({ taskID: 0, duration: 0 });
    await ready.promise;
    assertEquals(discoveryWorker.controlled.messages.length, 1);
    discoveryWorker.controlled.respond(discovery.taskID);
    await discovery.response;
    assertEquals(
      workers.selectWorker("train"),
      discoveryWorker as unknown as WorkerHandler,
    );
  } finally {
    discoveryWorker.terminate();
    busyWorker.terminate();
  }
});

Deno.test("cancelling discovery does not make its unanswered native work safe for training", async () => {
  const discoveryWorker = new Handler();
  const busyWorker = new Handler();
  try {
    const discovery = discoveryWorker.send("discover");
    busyWorker.send("train");
    busyWorker.send("train");
    discoveryWorker.cancelTask(discovery.taskID, "fixture cancellation");
    await assertRejects(() => discovery.response, WorkerTaskCancelledError);
    const workers = pool([discoveryWorker, busyWorker]);
    assertEquals(
      workers.selectWorker("train"),
      busyWorker as unknown as WorkerHandler,
    );
    // A late answer proves that the cancelled discovery returned.
    discoveryWorker.controlled.respond(discovery.taskID);
    assertEquals(
      workers.selectWorker("train"),
      discoveryWorker as unknown as WorkerHandler,
    );
  } finally {
    discoveryWorker.terminate();
    busyWorker.terminate();
  }
});

Deno.test("a discovery that failed before dispatch releases its reservation", async () => {
  const ready = Promise.withResolvers<ResponseData>();
  const discoveryWorker = new Handler(new ControlledWorker(), ready.promise);
  const busyWorker = new Handler();
  try {
    const discovery = discoveryWorker.send("discover", true);
    busyWorker.send("train");
    busyWorker.send("train");
    const workers = pool([discoveryWorker, busyWorker]);
    assertEquals(
      workers.selectWorker("train"),
      busyWorker as unknown as WorkerHandler,
    );
    ready.reject(new Error("fixture init failure"));
    await assertRejects(
      () => discovery.response,
      Error,
      "fixture init failure",
    );
    assertEquals(discoveryWorker.controlled.messages, []);
    assertEquals(
      workers.selectWorker("train"),
      discoveryWorker as unknown as WorkerHandler,
    );
  } finally {
    discoveryWorker.terminate();
    busyWorker.terminate();
  }
});
