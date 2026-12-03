/**
 * GRQ #5815 — a pool worker that posts its start heartbeat and then never
 * answers the init request, as a slow-initialising slot does on a swap-backed
 * host. The parent records the heartbeat, so its init timeout reads
 * `heartbeat=received`.
 *
 * Every file under `test/` is also loaded by `deno test` as a test module, on
 * the main thread, where `postMessage` is not a function. Only a worker scope
 * has one, so the module is inert anywhere else.
 */
import { buildWorkerHeartbeatMessage } from "@workers/WorkerHeartbeat.ts";

const scope = globalThis as unknown as {
  postMessage?: (message: unknown) => void;
};
if (typeof scope.postMessage === "function") {
  scope.postMessage(buildWorkerHeartbeatMessage());
}
