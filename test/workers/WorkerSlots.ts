import { assert, assertEquals, assertRejects } from "@std/assert";
import { WorkerInitFailedError } from "@errors/WorkerInitFailedError.ts";
import { startWorkerSlots } from "@workers/WorkerSlots.ts";

interface FakeWorker {
  id: number;
  terminated: number;
  waitUntilReady: () => Promise<void>;
  terminate: () => void;
}

/** Scripted factory: `fails(requestIndex)` decides whether the handshake rejects. */
function scripted(
  fails: (n: number) => Error | undefined,
  onDirect?: () => void,
) {
  const built: FakeWorker[] = [];
  const factory = (direct: boolean): FakeWorker => {
    if (direct) onDirect?.();
    const id = built.length;
    const failure = fails(id);
    const w: FakeWorker = {
      id,
      terminated: 0,
      waitUntilReady: () =>
        failure ? Promise.reject(failure) : Promise.resolve(),
      terminate: () => {
        w.terminated++;
      },
    };
    built.push(w);
    return w;
  };
  return { factory, built };
}

const base = { label: "[Test]", workerNoun: "test worker" };
const timeout = () => new Error("handshake timed out");

Deno.test("startWorkerSlots: a failed first handshake is retried on a worker thread", async () => {
  const { factory } = scripted((n) => n === 0 ? timeout() : undefined);
  const pool = await startWorkerSlots({
    ...base,
    slots: 2,
    preferDirect: false,
    createWorker: (direct) => {
      if (direct) throw new Error("direct worker built");
      return factory(direct);
    },
  });
  assertEquals(pool.length, 2);
});

Deno.test("startWorkerSlots: a slot that fails twice is dropped", async () => {
  const { factory } = scripted((n) => n <= 1 ? timeout() : undefined);
  const pool = await startWorkerSlots({
    ...base,
    slots: 2,
    preferDirect: false,
    createWorker: factory,
  });
  assertEquals(pool.length, 1);
  assertEquals(pool[0].id, 2);
});

Deno.test("startWorkerSlots: preferDirect rethrows the raw error and terminates started workers", async () => {
  const { factory, built } = scripted((n) =>
    n === 1 ? new Error("boom") : undefined
  );
  const err = await assertRejects(
    () =>
      startWorkerSlots({
        ...base,
        slots: 2,
        preferDirect: true,
        createWorker: factory,
      }),
    Error,
    "boom",
  );
  assert(!(err instanceof WorkerInitFailedError));
  assertEquals(built.length, 2);
  assertEquals(built[0].terminated, 1);
  assertEquals(built[1].terminated, 1);
});

Deno.test("startWorkerSlots: no started slot throws WorkerInitFailedError naming the cause", async () => {
  const { factory } = scripted(() => new Error("last cause"));
  const err = await assertRejects(
    () =>
      startWorkerSlots({
        ...base,
        slots: 2,
        preferDirect: false,
        consequence: "this work is skipped",
        createWorker: factory,
      }),
    WorkerInitFailedError,
  );
  assert(err.message.includes("[Test]"));
  assert(err.message.includes("no test worker could be initialised"));
  assert(err.message.includes("; this work is skipped. Last init error:"));
  assert(err.message.includes("last cause"));
  assertEquals(err.failedSlots, 2);
  assertEquals(err.threads, 2);
});

Deno.test("startWorkerSlots: the error has no consequence clause when none is given", async () => {
  const { factory } = scripted(() => new Error("last cause"));
  const err = await assertRejects(
    () =>
      startWorkerSlots({
        ...base,
        slots: 1,
        preferDirect: false,
        createWorker: factory,
      }),
    WorkerInitFailedError,
  );
  assert(!err.message.includes("; "));
  assert(err.message.includes("tried twice). Last init error: last cause"));
});

Deno.test("startWorkerSlots: a handle without waitUntilReady is accepted", async () => {
  const pool = await startWorkerSlots({
    ...base,
    slots: 3,
    preferDirect: false,
    createWorker: () => ({ terminate: () => {} }),
  });
  assertEquals(pool.length, 3);
});

Deno.test("startWorkerSlots: zero slots is a RangeError", async () => {
  await assertRejects(
    () =>
      startWorkerSlots({
        ...base,
        slots: 0,
        preferDirect: false,
        createWorker: () => ({ terminate: () => {} }),
      }),
    RangeError,
  );
});
