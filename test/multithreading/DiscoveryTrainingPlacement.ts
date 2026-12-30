import { assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { Neat } from "@neat/Neat.ts";
import { WorkerPool } from "@multithreading/WorkerPool.ts";
import type { WorkerHandler } from "@multithreading/workers/WorkerHandler.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";

type Kind = "train" | "discover";

/** A worker as the pool sees one, whose tasks end when a test says so. */
class Handler {
  readonly dispatched: Creature[] = [];
  healthy = true;
  /** The tasks without an answer. */
  private readonly pending = new Map<number, Kind>();
  /** The discoveries that still run, those that were cancelled too. */
  private readonly searches = new Set<number>();
  private taskID = 1;

  send(kind: Kind) {
    const taskID = this.taskID++;
    this.pending.set(taskID, kind);
    if (kind === "discover") this.searches.add(taskID);
    return { taskID, response: new Promise<never>(() => {}) };
  }
  trainTracked(creature: Creature) {
    this.dispatched.push(creature);
    return this.send("train");
  }
  cancel(taskID: number): void {
    this.pending.delete(taskID);
  }
  /** The work of a task is over. */
  finish(taskID: number): void {
    this.pending.delete(taskID);
    this.searches.delete(taskID);
  }
  isBusy(): boolean {
    return this.pending.size > 0;
  }
  getPendingTaskCount(): number {
    return this.pending.size;
  }
  hasDiscoveryInFlight(): boolean {
    return this.searches.size > 0;
  }
  isHealthy(): boolean {
    return this.healthy;
  }
}

function pool(handlers: Handler[]) {
  return new WorkerPool(handlers as unknown as WorkerHandler[]);
}

Deno.test("training avoids discovery that has only just been given", () => {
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
    setLogger(original);
  }
});

Deno.test("training waits when every worker in a multiple-worker pool has discovery in flight", () => {
  const first = new Handler();
  const second = new Handler();
  first.send("discover");
  second.send("discover");
  assertEquals(pool([first, second]).selectWorker("train"), undefined);
});

Deno.test("deferred training remains eligible after a discovery response frees a worker", () => {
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
    first.finish(discovery.taskID);
    neat.scheduleTraining(creature, 5);
    assertEquals(first.dispatched, [creature]);
    assertEquals(second.dispatched, []);
    assertEquals(neat.trainingInProgress.size, 1);
  } finally {
    setLogger(original);
  }
});

Deno.test("a single healthy worker can still share discovery and training", () => {
  const only = new Handler();
  const quarantined = new Handler();
  only.send("discover");
  quarantined.healthy = false;
  assertEquals(
    pool([only, quarantined]).selectWorker("train"),
    only as unknown as WorkerHandler,
  );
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
    setLogger(original);
  }
});

Deno.test("training does not borrow an idle fast worker with an unanswered cancelled discovery", () => {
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
    fast.cancel(discovery.taskID);
    heavy.send("discover");
    const creature = new Creature(1, 1);
    neat.scheduleTraining(creature, 5);
    assertEquals(fast.dispatched, []);
    assertEquals(heavy.dispatched, []);
    fast.finish(discovery.taskID);
    neat.scheduleTraining(creature, 5);
    assertEquals(fast.dispatched, [creature]);
  } finally {
    setLogger(original);
  }
});

Deno.test("cancelling discovery does not make its unanswered native work safe for training", () => {
  const discoveryWorker = new Handler();
  const busyWorker = new Handler();
  const discovery = discoveryWorker.send("discover");
  busyWorker.send("train");
  busyWorker.send("train");
  discoveryWorker.cancel(discovery.taskID);
  const workers = pool([discoveryWorker, busyWorker]);
  assertEquals(
    workers.selectWorker("train"),
    busyWorker as unknown as WorkerHandler,
  );
  // Its end proves that the cancelled discovery returned.
  discoveryWorker.finish(discovery.taskID);
  assertEquals(
    workers.selectWorker("train"),
    discoveryWorker as unknown as WorkerHandler,
  );
});
