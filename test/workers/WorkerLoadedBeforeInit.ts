import { assertEquals, assertRejects } from "@std/assert";
import { WorkerHandlerBase } from "@workers/WorkerHandlerBase.ts";
import type {
  BaseRequestData,
  BaseResponseData,
} from "@workers/WorkerInterface.ts";

interface Request extends BaseRequestData {
  initialize: boolean;
}
interface Response extends BaseResponseData {
  received: number;
}

class Handler extends WorkerHandlerBase<Request, Response> {
  static spawn(url: string) {
    const error = Promise.withResolvers<never>();
    const worker = this.createWorkerOrMock<Request>(
      false,
      url,
      "delayed-module",
      () => {
        throw new Error("unexpected mock");
      },
      error.reject,
    );
    worker.addEventListener("error", (event) => event.preventDefault());
    const handler = new Handler(
      worker,
      Promise.resolve({ taskID: 0, duration: 0, received: 0 }),
    );
    return { handler, error: error.promise, worker };
  }
  query() {
    return this.makePromise({ taskID: 2, initialize: false });
  }
  initialize(error: Promise<never>, timeout: number) {
    return this.createInitSequence(
      { taskID: 1, initialize: true },
      error,
      timeout,
    );
  }
}

async function fixture(body: string, action: (url: string) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "worker-loaded-before-init-" });
  try {
    const path = `${dir}/worker.js`;
    await Deno.writeTextFile(path, body);
    await action(new URL(`file://${path}`).href);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}
const delayed = `await new Promise(resolve => setTimeout(resolve, 100));
let received = 0;
self.onmessage = ({data}) => self.postMessage({taskID:data.taskID,duration:0,received:++received});
self.postMessage({neatAiWorkerHeartbeat:{phase:"loaded"}});`;

Deno.test("real worker receives init exactly once after awaited module loading", async () => {
  await fixture(delayed, async (url) => {
    const { handler, error } = Handler.spawn(url);
    try {
      assertEquals((await handler.initialize(error, 2000)).received, 1);
    } finally {
      handler.terminate();
    }
  });
});

Deno.test("startup timeout prevents an init from being sent on a late heartbeat", async () => {
  await fixture(delayed, async (url) => {
    const { handler, error, worker } = Handler.spawn(url);
    const loaded = Promise.withResolvers<void>();
    const watchdog = setTimeout(
      () => loaded.reject(new Error("worker never loaded")),
      2000,
    );
    worker.addEventListener("message", (event) => {
      if (
        (event as MessageEvent).data.neatAiWorkerHeartbeat?.phase === "loaded"
      ) loaded.resolve();
    });
    try {
      await assertRejects(
        () => handler.initialize(error, 10),
        Error,
        "no response after",
      );
      await loaded.promise;
      // The probe follows any late init on the same FIFO channel. A count of
      // one proves the timed-out init was never dispatched, even on slow starts.
      assertEquals((await handler.query()).received, 1);
    } finally {
      clearTimeout(watchdog);
      handler.terminate();
    }
  });
});

Deno.test("startup errors reject before the loaded heartbeat", async () => {
  await fixture(
    'await new Promise(resolve => setTimeout(resolve, 25)); throw new Error("module startup failed");',
    async (url) => {
      const { handler, error } = Handler.spawn(url);
      try {
        await assertRejects(
          () => handler.initialize(error, 2000),
          Error,
          "module startup failed",
        );
      } finally {
        handler.terminate();
      }
    },
  );
});
