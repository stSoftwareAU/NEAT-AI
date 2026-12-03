/**
 * GRQ #5815 — a pool worker that posts its start heartbeat and then never
 * answers the init request, as a slow-initialising slot does on a swap-backed
 * host. The parent records the heartbeat, so its init timeout reads
 * `heartbeat=received`.
 */
import { buildWorkerHeartbeatMessage } from "@workers/WorkerHeartbeat.ts";

const scope = globalThis as unknown as {
  postMessage: (message: unknown) => void;
};
scope.postMessage(buildWorkerHeartbeatMessage());
