/** Request-scoped execution reports, independent of overlapping worker jobs. */
import { AsyncLocalStorage } from "node:async_hooks";
import type { BaseRequestData } from "@workers/WorkerInterface.ts";

export type WorkerTaskPhase =
  | "queued"
  | "running"
  | "native-returned"
  | "finalised";
export type WorkerExecutionEvent =
  & {
    taskID: number;
    kind: "train" | "discover";
  }
  & ({
    type: "task";
    phase: WorkerTaskPhase;
    msFromDeadline?: number;
  } | {
    type: "native";
    callID: number;
    symbol: string;
    blocking: boolean;
    phase: "entered" | "exited";
  });

export interface WorkerExecutionMessage {
  neatAiWorkerExecution: WorkerExecutionEvent;
}

type Report = (message: WorkerExecutionMessage) => void;
const context = new AsyncLocalStorage<{
  taskID: number;
  kind: "train" | "discover";
  report: Report;
}>();
let nextNativeCallID = 0;

/** Run a request with its own reporting scope, also for direct workers. */
export function runWorkerExecution<T>(
  data: BaseRequestData & { train?: unknown; discover?: unknown },
  report: Report,
  operation: () => T,
): T {
  const kind = data.train ? "train" : data.discover ? "discover" : undefined;
  if (kind === undefined) return operation();
  return context.run({ taskID: data.taskID, kind, report }, () => {
    reportWorkerTaskPhase(kind === "train" ? "queued" : "running");
    return operation();
  });
}

/** Reports actual training execution, rather than merely its dispatch. */
export function reportWorkerTaskPhase(
  phase: WorkerTaskPhase,
  msFromDeadline?: number,
): void {
  const scope = context.getStore();
  if (!scope) return;
  scope.report({
    neatAiWorkerExecution: {
      taskID: scope.taskID,
      kind: scope.kind,
      type: "task",
      phase,
      msFromDeadline,
    },
  });
}

/** Each call keeps its own exit token, including across asynchronous overlap. */
export function enterWorkerNativeCall(
  symbol: string,
  blocking: boolean,
): () => void {
  const scope = context.getStore();
  if (!scope) return () => {};
  const callID = ++nextNativeCallID;
  const event = {
    taskID: scope.taskID,
    kind: scope.kind,
    type: "native" as const,
    callID,
    symbol,
    blocking,
  };
  scope.report({ neatAiWorkerExecution: { ...event, phase: "entered" } });
  return () =>
    scope.report({ neatAiWorkerExecution: { ...event, phase: "exited" } });
}

/** Validate unsolicited reports before the task-response router sees them. */
export function isWorkerExecutionMessage(
  data: unknown,
): data is WorkerExecutionMessage {
  if (typeof data !== "object" || data === null) return false;
  const event = (data as Partial<WorkerExecutionMessage>).neatAiWorkerExecution;
  if (typeof event !== "object" || event === null) return false;
  if (
    !Number.isSafeInteger(event.taskID) ||
    (event.kind !== "train" && event.kind !== "discover")
  ) return false;
  if (event.type === "task") {
    return ["queued", "running", "native-returned", "finalised"].includes(
      event.phase,
    ) &&
      (event.msFromDeadline === undefined ||
        Number.isFinite(event.msFromDeadline));
  }
  return event.type === "native" && Number.isSafeInteger(event.callID) &&
    event.callID > 0 && typeof event.symbol === "string" &&
    event.symbol.length > 0 &&
    typeof event.blocking === "boolean" &&
    (event.phase === "entered" || event.phase === "exited");
}
