import { buildWorkerErrorResponse } from "@multithreading/workers/WorkerErrorResponse.ts";
import { buildWorkerHeartbeatMessage } from "@workers/WorkerHeartbeat.ts";
import type { RequestData } from "@multithreading/workers/WorkerHandler.ts";

const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<RequestData>) => void;
  postMessage: (response: unknown) => void;
};
scope.onmessage = (event) => {
  scope.postMessage(
    buildWorkerErrorResponse(
      event.data,
      new Error("fixture worker init rejected"),
      0,
    ),
  );
};
// Match the real worker protocol: accept init only after announcing readiness.
// This fixture is also collected as a main-thread test module.
if (typeof scope.postMessage === "function") {
  scope.postMessage(buildWorkerHeartbeatMessage());
}
